package net.aurboda

import android.content.Context
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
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
import net.aurboda.widget.LastSleepWidgetProvider
import net.aurboda.widget.MetricWidgetProvider
import java.time.Instant
import java.time.LocalDate
import java.util.concurrent.TimeUnit

private const val TAG = "SyncWorker"
private const val WORK_NAME = "health_connect_sync"

class SyncWorker(
  context: Context,
  params: WorkerParameters,
) : CoroutineWorker(context, params) {
  private val healthConnectClient by lazy { HealthConnectClient.getOrCreate(applicationContext) }
  private val httpClient by lazy { syncHttpClient(onTokenRefused = { forgetRefusedToken(applicationContext, it, notify = true) }) }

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

    val store = healthConnectSyncStore(applicationContext)
    store.noteGrantedTypes(grantedTypes.map { it.simpleName.orEmpty() })

    reporter.begin()
    return try {
      // Step 0: Process pending local data entries (Add Data offline queue)
      processPendingData(credentials.apiUrl, credentials.authToken, reporter)?.let {
        return stopRun(attemptAt, reporter, it)
      }
      refreshCachedPeople(applicationContext, httpClient, credentials.apiUrl, credentials.authToken)

      // Health Connect reads fail with HealthConnectException without the background read
      // permission; the foreground app catches up on the next open. Outbound sync (Step 2) only
      // writes to HC, so it runs either way.
      var rateLimited = false
      if (hasBackgroundRead) {
        // Step 1: the import when there is no changes token or types were added since it was taken,
        // then the changes since the token and the daily totals of the days they touched.
        val hcResult =
          runBackgroundHealthConnectSync(
            reader = healthConnectReader(healthConnectClient) { store.countRequest(LocalDate.now(), background = true) },
            store = store,
            grantedTypes = grantedTypes.toSet(),
            uploadPage = { records, deletionIds ->
              sendPage(records, deletionIds, credentials.apiUrl, credentials.authToken, httpClient, reporter, TAG)
            },
            uploadAggregates = { aggregates ->
              sendDailyAggregates(aggregates, credentials.apiUrl, credentials.authToken, httpClient, reporter)
            },
            reporter = reporter,
          )
        when (hcResult) {
          is HealthConnectSyncResult.UploadFailed -> {
            hcResult.result.syncStop()?.let { return stopRun(attemptAt, reporter, it) }
            Log.w(TAG, "Health Connect upload failed, will retry")
            reporter.end("Health Connect sync failed")
            return finishAttempt(attemptAt, BackgroundSyncResult.Retry, error = "Health Connect sync failed")
          }
          is HealthConnectSyncResult.Paused -> {
            Log.w(TAG, "Health Connect reads paused until ${hcResult.retryAt}")
            rateLimited = true
          }
          is HealthConnectSyncResult.ReadFailed -> Log.w(TAG, "Couldn't read ${hcResult.type}; the next run tries again")
          HealthConnectSyncResult.Done,
          HealthConnectSyncResult.NoToken,
          HealthConnectSyncResult.TokenExpired,
          -> Unit
        }
      } else {
        reporter.updateStage(SyncStage.DailyAggregates) {
          it.copy(status = SyncStageStatus.Skipped, message = "Background read permission required")
        }
        reporter.updateStage(SyncStage.HealthConnect) {
          it.copy(status = SyncStageStatus.Skipped, message = "Background read permission required")
        }
      }

      // Step 2: Process outbound sync (backend -> Health Connect).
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

      // Step 3: ActivityWatch sync (if enabled).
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
      MetricWidgetProvider.triggerUpdate(applicationContext)
      LastSleepWidgetProvider.triggerUpdate(applicationContext)
      ActivityTimerSyncWorker.enqueue(applicationContext)
      reporter.end()
      NotificationWorker.checkSoon(applicationContext)
      finishAttempt(attemptAt, if (rateLimited) BackgroundSyncResult.RateLimited else BackgroundSyncResult.Success)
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
      BackgroundSyncResult.RateLimited,
      -> Result.success()
      BackgroundSyncResult.Retry -> Result.retry()
    }
  }

  /**
   * Process pending local data entries (activities and metrics queued offline).
   * Successfully sent entries are removed; failures are left for the next sync cycle, except that
   * an entry the server refused is not sent again until the user edits it. An entry another sender
   * holds is left to that sender.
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
    var skipped = 0

    for (queued in entries) {
      val attempt = sendingPendingEntry(applicationContext, queued.id) { entry ->
        if (entry.refused) null else sendQueuedEntry(entry, serverUrl, authToken, activityTypes)
      }
      if (attempt == null) {
        Log.d(TAG, "Pending entry ${queued.id} skipped: another sender holds or settled it")
        skipped++
        continue
      }
      if (attempt.error == null || attempt.created) sentPayloads.add(attempt.payload)
      if (attempt.error == null) {
        sent++
        reporter.updateStage(SyncStage.PendingData) { it.copy(sentRecords = sent) }
        continue
      }
      if (countsAsEntryFailure(attempt.stop)) failed++
      if (attempt.stop != null) {
        refreshInUseLists(applicationContext, httpClient, serverUrl, authToken, sentPayloads, activityTypes)
        reporter.updateStage(SyncStage.PendingData) {
          it.copy(
            status = SyncStageStatus.Failed,
            message = "$sent uploaded, ${entries.size - skipped - sent} kept",
            errorMessage = attempt.stop.message,
          )
        }
        return attempt.stop
      }
    }
    refreshInUseLists(applicationContext, httpClient, serverUrl, authToken, sentPayloads, activityTypes)
    reporter.updateStage(SyncStage.PendingData) {
      it.copy(
        status = if (failed == 0) SyncStageStatus.Done else SyncStageStatus.Failed,
        message = "$sent uploaded, $failed failed",
      )
    }
    return null
  }

  private data class EntryAttempt(
    val payload: PendingPayload,
    val created: Boolean,
    val error: DataResult.Error?,
    val stop: SyncStop?,
  )

  private suspend fun sendQueuedEntry(
    entry: PendingEntry,
    serverUrl: String,
    authToken: String,
    activityTypes: List<ActivityTypeDefinition>,
  ): EntryAttempt {
    var created = false
    val error: DataResult.Error? = when (val data = entry.data) {
      is PendingPayload.Activity -> {
        val outcome = sendPendingActivity(
          id = entry.id,
          payload = data.payload,
          types = activityTypes,
          sendActivity = { body -> postActivity(httpClient, serverUrl, authToken, body) },
          sendComment = { activityId, content ->
            postEntityComment(httpClient, serverUrl, authToken, "activity", activityId, content)
          },
          saveActivityId = { activityId -> recordCreatedActivity(applicationContext, entry.id, activityId) },
        )
        created = outcome.activityCreated()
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
    val stop = error?.let { syncStopOf(it.statusCode, it.message) }
    when {
      error == null -> {
        removePendingEntry(applicationContext, entry.id)
        Log.d(TAG, "Pending entry ${entry.id} synced successfully")
      }
      countsAsEntryFailure(stop) -> {
        markPendingEntryFailed(applicationContext, entry.id, error.message, error.statusCode)
        Log.w(TAG, "Pending entry ${entry.id} failed: ${error.message}")
      }
      else -> Log.i(TAG, "Pending entry ${entry.id} kept (read-only): ${error.message}")
    }
    return EntryAttempt(entry.data, created, error, stop)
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
