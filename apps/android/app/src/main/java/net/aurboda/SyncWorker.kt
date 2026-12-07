package net.aurboda

import android.content.Context
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.changes.DeletionChange
import androidx.health.connect.client.changes.UpsertionChange
import androidx.health.connect.client.records.*
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import net.aurboda.widget.ActivityTimerSyncWorker
import net.aurboda.widget.ChallengeWidgetProvider
import net.aurboda.widget.HrZoneWidgetProvider
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlin.reflect.KClass

private const val TAG = "SyncWorker"
private const val PREFS_NAME = "AurbodaAppPrefs"
private const val CHANGES_TOKEN_KEY = "healthConnectChangesToken"
private const val GRANTED_TYPES_KEY = "grantedRecordTypeNames"
private const val WORK_NAME = "health_connect_sync"

class SyncWorker(
  context: Context,
  params: WorkerParameters,
) : CoroutineWorker(context, params) {
  private val healthConnectClient by lazy { HealthConnectClient.getOrCreate(applicationContext) }
  private val httpClient by lazy { syncHttpClient(onTokenRefused = { forgetRefusedToken(applicationContext, it) }) }

  override suspend fun doWork(): Result {
    Log.d(TAG, "Starting background sync")
    val attemptAt = Instant.now()
    recordBackgroundSyncAttempt(applicationContext, attemptAt)
    val reporter = applicationContext.syncProgressReporter()

    val credentials = CredentialsManager.getCredentials(applicationContext)
    if (credentials == null) {
      Log.w(TAG, "No credentials found, skipping sync")
      return finishAttempt(attemptAt, BackgroundSyncResult.Skipped, error = "No credentials")
    }

    // Check permissions -- proceed with whatever is granted (partial permissions support)
    val grantedPermissions = healthConnectClient.permissionController.getGrantedPermissions()
    val availableTypes = healthConnectClient.availableRecordTypes()
    val grantedTypes = getGrantedRecordTypes(grantedPermissions, availableTypes)
    if (grantedTypes.isEmpty()) {
      Log.w(TAG, "No permissions granted, skipping sync")
      return finishAttempt(attemptAt, BackgroundSyncResult.Skipped, error = "No HC permissions granted")
    }
    Log.d(TAG, "Granted ${grantedTypes.size}/${availableTypes.size} record types")

    // Without the background read permission, every Health Connect read here
    // throws SecurityException/HealthConnectException. Skip HC reads cleanly
    // (the foreground app will sync when it next opens). Outbound sync, the
    // pending-data flush and ActivityWatch don't need HC reads, so still run.
    val hasBackgroundRead = HC_BACKGROUND_READ_PERMISSION in grantedPermissions
    if (!hasBackgroundRead) {
      Log.w(TAG, "Background HC read permission not granted; skipping HC fetch")
    }

    invalidateTokenIfGrantedTypesChanged(grantedTypes)

    reporter.begin()
    return try {
      // Step 0: Process pending local data entries (Add Data offline queue)
      processPendingData(credentials.apiUrl, credentials.authToken, reporter)?.let {
        return stopRun(attemptAt, reporter, it)
      }

      // Steps 1 & 2 both read from Health Connect (aggregate / getChanges) and
      // both fail with HealthConnectException without the background read
      // permission. Skip both as a unit; the foreground app will catch up on
      // the next open. Outbound sync (Step 3) only writes to HC, so it runs
      // either way.
      if (hasBackgroundRead) {
        // Step 1: Fetch and send daily aggregates for cumulative metrics (deduplicated)
        val aggregates = fetchDailyAggregates(healthConnectClient, grantedTypes.toSet(), days = 7)
        if (aggregates.isNotEmpty()) {
          val aggregateResult =
            sendDailyAggregates(aggregates, credentials.apiUrl, credentials.authToken, httpClient, reporter)
          if (!aggregateResult.isSuccess) {
            aggregateResult.syncStop()?.let { return stopRun(attemptAt, reporter, it) }
            Log.w(TAG, "Failed to send daily aggregates, will retry")
            reporter.end("Daily aggregates failed")
            return finishAttempt(attemptAt, BackgroundSyncResult.Retry, error = "Daily aggregates failed")
          }
          Log.d(TAG, "Sent ${aggregates.size} daily aggregates")
        } else {
          reporter.updateStage(SyncStage.DailyAggregates) {
            it.copy(status = SyncStageStatus.Done, message = "Nothing to send")
          }
        }

        // Step 2: Fetch and send raw records incrementally (page by page).
        val syncResult = fetchAndSyncHealthData(credentials.apiUrl, credentials.authToken, reporter)
        if (!syncResult.isSuccess) {
          syncResult.syncStop()?.let { return stopRun(attemptAt, reporter, it) }
          Log.w(TAG, "Incremental sync failed, will retry")
          reporter.end("Health Connect sync failed")
          return finishAttempt(attemptAt, BackgroundSyncResult.Retry, error = "Health Connect sync failed")
        }
      } else {
        reporter.updateStage(SyncStage.DailyAggregates) {
          it.copy(status = SyncStageStatus.Skipped, message = "Background read permission required")
        }
        reporter.updateStage(SyncStage.HealthConnect) {
          it.copy(status = SyncStageStatus.Skipped, message = "Background read permission required")
        }
      }

      // Step 3: Process outbound sync (backend -> Health Connect).
      // Reuses grantedPermissions from step 0 above -- permissions don't change mid-sync.
      val outboundStop =
        try {
          processOutboundSync(
            apiUrl = credentials.apiUrl,
            authToken = credentials.authToken,
            httpClient = httpClient,
            healthConnectClient = healthConnectClient,
            grantedPermissions = grantedPermissions,
            reporter = reporter,
          ).stop
        } catch (e: Exception) {
          Log.w(TAG, "Outbound sync failed: ${e.message}")
          reporter.updateStage(SyncStage.Outbound) {
            it.copy(status = SyncStageStatus.Failed, errorMessage = e.message)
          }
          null
        }
      if (outboundStop != null) return stopRun(attemptAt, reporter, outboundStop)

      // Step 4: ActivityWatch sync (if enabled).
      // Best-effort: failures don't affect overall sync result.
      if (isActivityWatchSyncEnabled(applicationContext)) {
        val activityWatchStop =
          try {
            val aw = processActivityWatchSync(
              apiUrl = credentials.apiUrl,
              authToken = credentials.authToken,
              httpClient = httpClient,
              context = applicationContext,
            )
            reporter.updateStage(SyncStage.ActivityWatch) {
              when {
                aw.error != null -> it.copy(status = SyncStageStatus.Failed, errorMessage = aw.error)
                !aw.available -> it.copy(status = SyncStageStatus.Skipped, message = "Not detected")
                else -> it.copy(status = SyncStageStatus.Done, message = aw.progressMessage(), sentRecords = aw.eventsPushed)
              }
            }
            aw.stop
          } catch (e: Exception) {
            Log.w(TAG, "ActivityWatch sync failed: ${e.message}")
            null
          }
        if (activityWatchStop != null) return stopRun(attemptAt, reporter, activityWatchStop)
      }

      HrZoneWidgetProvider.triggerUpdate(applicationContext)
      ChallengeWidgetProvider.triggerUpdate(applicationContext)
      ActivityTimerSyncWorker.enqueue(applicationContext)
      reporter.end()
      NotificationWorker.checkSoon(applicationContext)
      finishAttempt(attemptAt, BackgroundSyncResult.Success)
    } catch (e: Exception) {
      Log.e(TAG, "Background sync failed", e)
      reporter.end(e.message)
      finishAttempt(attemptAt, BackgroundSyncResult.Retry, error = e.message)
    }
  }

  /**
   * End the run without a retry: a refused token (whose credentials [forgetRefusedToken] has
   * cleared) or a read-only account would refuse the retry too. Queued data stays where it is.
   */
  private fun stopRun(
    attemptAt: Instant,
    reporter: SyncProgressReporter,
    stop: SyncStop,
  ): Result {
    Log.w(TAG, "Sync stopped: ${stop.message}")
    reporter.end(stop.message)
    val outcome =
      if (stop.outcome == HttpOutcome.Unauthorized) BackgroundSyncResult.LoggedOut else BackgroundSyncResult.ReadOnly
    return finishAttempt(attemptAt, outcome, error = stop.message)
  }

  private fun finishAttempt(
    attemptAt: Instant,
    outcome: BackgroundSyncResult,
    error: String? = null,
  ): Result {
    val finishedAt = Instant.now()
    recordBackgroundSyncResult(
      applicationContext,
      outcome,
      finishedAt,
      finishedAt.toEpochMilli() - attemptAt.toEpochMilli(),
      error,
    )
    return when (outcome) {
      BackgroundSyncResult.Success,
      BackgroundSyncResult.Skipped,
      BackgroundSyncResult.ReadOnly,
      BackgroundSyncResult.LoggedOut,
      -> Result.success()
      BackgroundSyncResult.Retry -> Result.retry()
    }
  }

  /**
   * Process pending local data entries (activities and metrics queued offline).
   * Successfully sent entries are removed; failures are left for the next sync cycle, except that
   * an entry the server refused is not sent again until the user edits it.
   *
   * @return non-null when the server's answer ends the whole run, with the rest of the queue kept.
   */
  private suspend fun processPendingData(serverUrl: String, authToken: String, reporter: SyncProgressReporter): SyncStop? {
    val queue = pendingQueueOf(getPendingEntries(applicationContext))
    val entries = queue.toSend
    if (entries.isEmpty()) {
      reporter.updateStage(SyncStage.PendingData) {
        it.copy(status = SyncStageStatus.Done, message = idlePendingDataMessage(queue.refused))
      }
      return null
    }
    Log.d(TAG, "Processing ${entries.size} pending data entries")
    reporter.updateStage(SyncStage.PendingData) {
      it.copy(
        status = SyncStageStatus.Active,
        message = "Uploading ${entries.size} queued ${if (entries.size == 1) "entry" else "entries"}",
        sentRecords = 0,
      )
    }
    val activityTypes = getCachedActivityTypes(applicationContext)
    val sentPayloads = mutableListOf<PendingPayload>()
    var sent = 0
    var failed = 0

    for (entry in entries) {
      val result: DataResult.Error? = when (val data = entry.data) {
        is PendingPayload.Activity -> {
          val outcome = sendPendingActivity(
            payload = data.payload,
            types = activityTypes,
            sendActivity = { body -> postActivity(httpClient, serverUrl, authToken, body) },
            sendComment = { activityId, content ->
              postEntityComment(httpClient, serverUrl, authToken, "activity", activityId, content)
            },
            saveActivityId = { activityId -> recordCreatedActivity(applicationContext, entry.id, activityId) },
          )
          when (outcome) {
            PendingActivityOutcome.Sent -> null
            is PendingActivityOutcome.ActivityFailed -> outcome.error
            is PendingActivityOutcome.CommentFailed -> outcome.error
          }
        }
        is PendingPayload.Metric -> {
          val body = net.aurboda.api.models.AddMetricBody(
            metric = data.payload.metric,
            value = data.payload.value,
            time = data.payload.time,
            unit = data.payload.unit,
          )
          when (val posted = postMetric(httpClient, serverUrl, authToken, body)) {
            is DataResult.Success -> null
            is DataResult.Error -> posted
          }
        }
      }
      when (result) {
        null -> {
          removePendingEntry(applicationContext, entry.id)
          Log.d(TAG, "Pending entry ${entry.id} synced successfully")
          sentPayloads.add(entry.data)
          sent++
          reporter.updateStage(SyncStage.PendingData) { it.copy(sentRecords = sent) }
        }
        is DataResult.Error -> {
          val stop = syncStopOf(result.statusCode, result.message)
          if (countsAsEntryFailure(stop)) {
            markPendingEntryFailed(applicationContext, entry.id, result.message, result.statusCode)
            failed++
            Log.w(TAG, "Pending entry ${entry.id} failed: ${result.message}")
          } else {
            Log.i(TAG, "Pending entry ${entry.id} kept (read-only): ${result.message}")
          }
          if (stop != null) {
            refreshInUseLists(serverUrl, authToken, sentPayloads, activityTypes)
            reporter.updateStage(SyncStage.PendingData) {
              it.copy(
                status = SyncStageStatus.Failed,
                message = "$sent uploaded, ${entries.size - sent} kept",
                errorMessage = stop.message,
              )
            }
            return stop
          }
        }
      }
    }
    refreshInUseLists(serverUrl, authToken, sentPayloads, activityTypes)
    reporter.updateStage(SyncStage.PendingData) {
      it.copy(
        status = if (failed == 0) SyncStageStatus.Done else SyncStageStatus.Failed,
        message = "$sent uploaded, $failed failed",
      )
    }
    return null
  }

  /**
   * Refetch the Add tab's cached "in use" lists after a flush that adopted a catalogue entry, as
   * the Add tab does after sending one online, so the entry no longer shows under the catalogue.
   * A failed fetch keeps the cache as it is.
   */
  private suspend fun refreshInUseLists(
    serverUrl: String,
    authToken: String,
    sent: List<PendingPayload>,
    activityTypes: List<ActivityTypeDefinition>,
  ) {
    if (sent.isEmpty()) return
    val adoptions = catalogAdoptions(
      sent,
      activityTypes,
      getCachedActivityTypeCatalog(applicationContext),
      getCachedMetricCatalog(applicationContext),
    )
    if (adoptions.activityTypes) {
      val types = fetchActivityTypes(httpClient, serverUrl, authToken)
      if (types is DataResult.Success) cacheActivityTypes(applicationContext, types.data)
      val typeCatalog = fetchActivityTypeCatalog(httpClient, serverUrl, authToken)
      if (typeCatalog is DataResult.Success) cacheActivityTypeCatalog(applicationContext, typeCatalog.data)
    }
    if (adoptions.metrics) {
      val metrics = fetchCustomMetrics(httpClient, serverUrl, authToken)
      if (metrics is DataResult.Success) cacheCustomMetrics(applicationContext, metrics.data)
      val metricCatalog = fetchMetricCatalog(httpClient, serverUrl, authToken)
      if (metricCatalog is DataResult.Success) cacheMetricCatalog(applicationContext, metricCatalog.data)
    }
  }

  /**
   * Fetch Health Connect changes page by page and send each page immediately.
   * After each successful send, the intermediate changes token is saved so that
   * already-sent pages are never re-fetched on retry.
   *
   * Background worker skips initial fetch (no token) -- that must be done in foreground.
   */
  private suspend fun fetchAndSyncHealthData(
    serverUrl: String,
    authToken: String,
    reporter: SyncProgressReporter,
  ): PostResult {
    val lastToken = loadChangesToken()
    if (lastToken == null) {
      Log.d(TAG, "No token found, skipping background fetch (initial fetch should be done in foreground)")
      reporter.updateStage(SyncStage.HealthConnect) {
        it.copy(status = SyncStageStatus.Skipped, message = "Initial fetch must run in foreground")
      }
      return PostResult.Success
    }

    reporter.updateStage(SyncStage.HealthConnect) {
      it.copy(status = SyncStageStatus.Active, message = "Fetching incremental changes…", sentRecords = 0, sentDeletions = 0)
    }

    var currentToken: String = lastToken
    var hasMore = true
    var pageNum = 0
    var totalRecords = 0
    var totalDeletions = 0

    while (hasMore) {
      pageNum++
      val changesResponse = healthConnectClient.getChanges(currentToken)

      val upsertions =
        changesResponse.changes
          .mapNotNull { if (it is UpsertionChange) it.record else null }
          .filterNotOwnOrigin()

      val deletionIds =
        changesResponse.changes
          .filterIsInstance<DeletionChange>()
          .map { it.recordId }

      if (upsertions.isNotEmpty() || deletionIds.isNotEmpty()) {
        Log.d(TAG, "Page $pageNum: ${upsertions.size} records, ${deletionIds.size} deletions")
        upsertions.oldestModifiedTime()?.let(reporter::reportDataInstant)
        reporter.updateStage(SyncStage.HealthConnect) {
          it.copy(
            currentPage = pageNum,
            message = "Page $pageNum (${upsertions.size} records, ${deletionIds.size} deletions)",
          )
        }
        val result = sendPage(upsertions, deletionIds, serverUrl, authToken, httpClient, reporter, TAG)
        if (!result.isSuccess) {
          Log.w(TAG, "Page $pageNum failed: ${result.errorMessage()}, will retry from saved token")
          reporter.updateStage(SyncStage.HealthConnect) {
            it.copy(status = SyncStageStatus.Failed, errorMessage = result.errorMessage())
          }
          return result
        }
        totalRecords += upsertions.size
        totalDeletions += deletionIds.size
        reporter.updateStage(SyncStage.HealthConnect) {
          it.copy(sentRecords = totalRecords, sentDeletions = totalDeletions)
        }
      }

      // Save intermediate token -- this page is permanently done
      currentToken = changesResponse.nextChangesToken
      saveChangesToken(currentToken)
      hasMore = changesResponse.hasMore
    }

    if (totalRecords > 0 || totalDeletions > 0) {
      Log.d(TAG, "Incremental sync complete: $totalRecords records, $totalDeletions deletions across $pageNum pages")
      reporter.updateStage(SyncStage.HealthConnect) {
        it.copy(
          status = SyncStageStatus.Done,
          totalPages = pageNum,
          message = "$totalRecords records, $totalDeletions deletions ($pageNum pages)",
        )
      }
    } else {
      Log.d(TAG, "No new inbound data to sync")
      reporter.updateStage(SyncStage.HealthConnect) {
        it.copy(status = SyncStageStatus.Done, message = "Up to date")
      }
    }
    return PostResult.Success
  }

  private fun saveChangesToken(token: String?) {
    val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    Log.d(TAG, "Saving token: ${token?.take(10)}...")
    prefs.edit().putString(CHANGES_TOKEN_KEY, token).apply()
  }

  private fun loadChangesToken(): String? {
    val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    return prefs.getString(CHANGES_TOKEN_KEY, null)
  }

  private fun invalidateTokenIfGrantedTypesChanged(currentGrantedTypes: List<KClass<out Record>>) {
    val prefs = applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
    val currentNames = currentGrantedTypes.map { it.simpleName ?: "" }.sorted().joinToString(",")
    val savedNames = prefs.getString(GRANTED_TYPES_KEY, null)

    if (savedNames != null && savedNames != currentNames) {
      Log.d(TAG, "Granted types changed, invalidating changes token")
      prefs
        .edit()
        .remove(CHANGES_TOKEN_KEY)
        .putString(GRANTED_TYPES_KEY, currentNames)
        .apply()
    } else {
      prefs.edit().putString(GRANTED_TYPES_KEY, currentNames).apply()
    }
  }

  companion object {
    /**
     * Sync runs every 15 minutes (minimum interval for periodic work).
     */
    fun schedule(context: Context) {
      val constraints =
        Constraints
          .Builder()
          .setRequiredNetworkType(NetworkType.CONNECTED)
          .build()

      val workRequest =
        PeriodicWorkRequestBuilder<SyncWorker>(
          15,
          TimeUnit.MINUTES,
        ).setConstraints(constraints)
          .build()

      WorkManager.getInstance(context).enqueueUniquePeriodicWork(
        WORK_NAME,
        ExistingPeriodicWorkPolicy.UPDATE,
        workRequest,
      )
      Log.d(TAG, "Background sync scheduled with network constraint")
    }

    fun cancel(context: Context) {
      WorkManager.getInstance(context).cancelUniqueWork(WORK_NAME)
      Log.d(TAG, "Background sync cancelled")
    }
  }
}
