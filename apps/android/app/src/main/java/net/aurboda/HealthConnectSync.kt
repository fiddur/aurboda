package net.aurboda

import android.content.Context
import android.health.connect.HealthConnectException
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.changes.DeletionChange
import androidx.health.connect.client.changes.UpsertionChange
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.FloorsClimbedRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.TotalCaloriesBurnedRecord
import androidx.health.connect.client.request.ChangesTokenRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import net.aurboda.api.models.DailyAggregate
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import kotlin.reflect.KClass

private const val TAG = "HealthConnectSync"
private const val HC_PREFS_NAME = "AurbodaAppPrefs"
private const val KEY_CHANGES_TOKEN = "healthConnectChangesToken"
private const val KEY_FULL_REFRESH_DATE = "hcLastFullRefreshDate"
private const val KEY_FULL_REFRESH_ZONE = "hcLastFullRefreshZone"
private const val KEY_RETRY_AT = "hcReadRetryAtMs"
private const val KEY_BACKOFF_STEP = "hcReadBackoffStep"
private const val KEY_REQUESTS_DATE = "hcRequestsDate"
private const val KEY_REQUESTS_FOREGROUND = "hcRequestsForeground"
private const val KEY_REQUESTS_BACKGROUND = "hcRequestsBackground"
private const val KEY_IMPORT_TOKEN = "hcImportToken"
private const val KEY_IMPORT_STARTED_AT = "hcImportStartedAt"
private const val KEY_IMPORT_TYPES = "hcImportTypes"
private const val KEY_IMPORT_REMAINING = "hcImportRemaining"
private const val KEY_IMPORT_PAGE_TOKEN = "hcImportPageToken"
private const val KEY_IMPORT_GENERATION = "hcImportGeneration"
private const val KEY_IMPORT_FAILED_ONCE = "hcImportFailedOnce"
private const val KEY_IMPORT_ADDED_TYPES = "hcImportAddedTypes"
private const val KEY_PENDING_CHANGES_TOKEN = "hcPendingChangesToken"
private const val KEY_GRANTED_TYPES = "grantedRecordTypeNames"
private const val MAX_CAUSE_DEPTH = 8

const val HEALTH_CONNECT_WINDOW_DAYS = 7

data class HealthConnectChangesPage(
  val upsertions: List<Record>,
  val deletionIds: List<String>,
  val nextToken: String,
  val hasMore: Boolean,
  val tokenExpired: Boolean = false,
)

/** One page of a type's records, newest first; [nextPageToken] is null after the last page. */
data class HealthConnectRecordsPage(
  val records: List<Record>,
  val nextPageToken: String?,
)

/** One day's totals from a single aggregate call, keyed by metric; [dataOrigins] is the call's union. */
data class DayTotals(
  val values: Map<DailyAggregate.Metric, Double>,
  val dataOrigins: List<String>,
)

/** Every call costs one request from Health Connect's read budget. */
interface HealthConnectReader {
  suspend fun getChanges(token: String): HealthConnectChangesPage

  suspend fun changesToken(types: Set<KClass<out Record>>): String

  suspend fun readPage(
    type: KClass<out Record>,
    before: Instant,
    pageToken: String?,
  ): HealthConnectRecordsPage

  suspend fun aggregateDay(
    date: LocalDate,
    zone: ZoneId,
    metrics: List<AggregatableMetric>,
  ): DayTotals
}

fun healthConnectReader(
  client: HealthConnectClient,
  onRequest: () -> Unit,
): HealthConnectReader =
  object : HealthConnectReader {
    override suspend fun getChanges(token: String): HealthConnectChangesPage {
      onRequest()
      val response = client.getChanges(token)
      return HealthConnectChangesPage(
        upsertions = response.changes.mapNotNull { (it as? UpsertionChange)?.record },
        deletionIds = response.changes.filterIsInstance<DeletionChange>().map { it.recordId },
        nextToken = response.nextChangesToken,
        hasMore = response.hasMore,
        tokenExpired = response.changesTokenExpired,
      )
    }

    override suspend fun changesToken(types: Set<KClass<out Record>>): String {
      onRequest()
      return client.getChangesToken(ChangesTokenRequest(types))
    }

    override suspend fun readPage(
      type: KClass<out Record>,
      before: Instant,
      pageToken: String?,
    ): HealthConnectRecordsPage {
      onRequest()
      @Suppress("UNCHECKED_CAST")
      val response =
        client.readRecords(
          ReadRecordsRequest(
            recordType = type as KClass<Record>,
            timeRangeFilter = TimeRangeFilter.before(before),
            ascendingOrder = false,
            pageToken = pageToken,
          ),
        )
      return HealthConnectRecordsPage(response.records, response.pageToken?.takeIf { it.isNotEmpty() })
    }

    override suspend fun aggregateDay(
      date: LocalDate,
      zone: ZoneId,
      metrics: List<AggregatableMetric>,
    ): DayTotals {
      onRequest()
      return fetchDayTotals(client, date, zone, metrics)
    }
  }

data class FullRefreshStamp(
  val date: LocalDate,
  val zoneId: String,
)

/** [step] counts the pauses since the last read that succeeded. */
data class HealthConnectPause(
  val retryAt: Instant,
  val step: Int,
)

data class HealthConnectRequestCount(
  val date: LocalDate? = null,
  val foreground: Int = 0,
  val background: Int = 0,
) {
  val total: Int
    get() = foreground + background
}

fun HealthConnectRequestCount.on(today: LocalDate): HealthConnectRequestCount =
  if (date == today) this else HealthConnectRequestCount(date = today)

fun HealthConnectRequestCount.plusOne(
  today: LocalDate,
  background: Boolean,
): HealthConnectRequestCount {
  val current = on(today)
  return if (background) {
    current.copy(background = current.background + 1)
  } else {
    current.copy(foreground = current.foreground + 1)
  }
}

fun requestCountLine(count: HealthConnectRequestCount): String =
  "Health Connect requests today: ${count.total} (${count.background} in background)"

/**
 * The first sync in progress. Every read is of records before [startedAt], so a resumed [pageToken]
 * reads the same ordering. [types] are the record types' simple names, sorted; [remaining] those not
 * finished yet, the first of them being read at [pageToken] (null: its first page). [failedOnce] are
 * the types whose read failed in an earlier run, skipped if it fails again.
 */
data class HealthConnectImport(
  val token: String,
  val startedAt: Instant,
  val types: List<String>,
  val remaining: List<String>,
  val pageToken: String?,
  val failedOnce: List<String> = emptyList(),
)

interface HealthConnectSyncStore {
  fun loadToken(): String?

  fun saveToken(token: String)

  fun removeToken()

  fun lastFullRefresh(): FullRefreshStamp?

  /** Null forgets the stamp, so the next run refreshes the whole window. */
  fun saveFullRefresh(stamp: FullRefreshStamp?)

  fun pause(): HealthConnectPause?

  fun savePause(pause: HealthConnectPause?)

  fun requestCount(): HealthConnectRequestCount

  fun saveRequestCount(count: HealthConnectRequestCount)

  fun importState(): HealthConnectImport?

  fun saveImportState(state: HealthConnectImport?)

  /** Moved on by [restartImport]; a run that sees it change was overtaken and must not save over it. */
  fun importGeneration(): Int

  fun saveImportGeneration(generation: Int)

  /** The granted record types' simple names, sorted, as last seen; null before the first sync. */
  fun grantedTypeNames(): List<String>?

  fun saveGrantedTypeNames(names: List<String>)

  /** Types granted since the stored token was taken, not imported yet. */
  fun addedTypes(): List<String>

  fun saveAddedTypes(names: List<String>)

  /** The token a finished import of [addedTypes] took, stored once the current token is drained. */
  fun pendingToken(): String?

  fun savePendingToken(token: String?)
}

fun healthConnectSyncStore(context: Context): HealthConnectSyncStore {
  val prefs = context.getSharedPreferences(HC_PREFS_NAME, Context.MODE_PRIVATE)
  fun parseDate(value: String?): LocalDate? = value?.let { runCatching { LocalDate.parse(it) }.getOrNull() }

  fun parseNames(value: String?): List<String> = value?.split(",")?.filter { it.isNotEmpty() }.orEmpty()

  return object : HealthConnectSyncStore {
    override fun loadToken(): String? = prefs.getString(KEY_CHANGES_TOKEN, null)

    override fun saveToken(token: String) {
      prefs.edit().putString(KEY_CHANGES_TOKEN, token).apply()
    }

    override fun removeToken() {
      prefs.edit().remove(KEY_CHANGES_TOKEN).apply()
    }

    override fun lastFullRefresh(): FullRefreshStamp? {
      val date = parseDate(prefs.getString(KEY_FULL_REFRESH_DATE, null)) ?: return null
      val zoneId = prefs.getString(KEY_FULL_REFRESH_ZONE, null) ?: return null
      return FullRefreshStamp(date, zoneId)
    }

    override fun saveFullRefresh(stamp: FullRefreshStamp?) {
      val edit = prefs.edit()
      if (stamp == null) {
        edit.remove(KEY_FULL_REFRESH_DATE).remove(KEY_FULL_REFRESH_ZONE)
      } else {
        edit.putString(KEY_FULL_REFRESH_DATE, stamp.date.toString()).putString(KEY_FULL_REFRESH_ZONE, stamp.zoneId)
      }
      edit.apply()
    }

    override fun pause(): HealthConnectPause? {
      val retryAtMs = prefs.getLong(KEY_RETRY_AT, 0L).takeIf { it > 0 } ?: return null
      return HealthConnectPause(Instant.ofEpochMilli(retryAtMs), prefs.getInt(KEY_BACKOFF_STEP, 0))
    }

    override fun savePause(pause: HealthConnectPause?) {
      val edit = prefs.edit()
      if (pause == null) {
        edit.remove(KEY_RETRY_AT).remove(KEY_BACKOFF_STEP)
      } else {
        edit.putLong(KEY_RETRY_AT, pause.retryAt.toEpochMilli()).putInt(KEY_BACKOFF_STEP, pause.step)
      }
      edit.apply()
    }

    override fun requestCount(): HealthConnectRequestCount =
      HealthConnectRequestCount(
        date = parseDate(prefs.getString(KEY_REQUESTS_DATE, null)),
        foreground = prefs.getInt(KEY_REQUESTS_FOREGROUND, 0),
        background = prefs.getInt(KEY_REQUESTS_BACKGROUND, 0),
      )

    override fun saveRequestCount(count: HealthConnectRequestCount) {
      prefs
        .edit()
        .putString(KEY_REQUESTS_DATE, count.date?.toString())
        .putInt(KEY_REQUESTS_FOREGROUND, count.foreground)
        .putInt(KEY_REQUESTS_BACKGROUND, count.background)
        .apply()
    }

    override fun importState(): HealthConnectImport? {
      val token = prefs.getString(KEY_IMPORT_TOKEN, null) ?: return null
      val startedAt =
        prefs.getString(KEY_IMPORT_STARTED_AT, null)?.let { runCatching { Instant.parse(it) }.getOrNull() } ?: return null
      return HealthConnectImport(
        token = token,
        startedAt = startedAt,
        types = parseNames(prefs.getString(KEY_IMPORT_TYPES, null)),
        remaining = parseNames(prefs.getString(KEY_IMPORT_REMAINING, null)),
        pageToken = prefs.getString(KEY_IMPORT_PAGE_TOKEN, null),
        failedOnce = parseNames(prefs.getString(KEY_IMPORT_FAILED_ONCE, null)),
      )
    }

    override fun saveImportState(state: HealthConnectImport?) {
      val edit = prefs.edit()
      if (state == null) {
        edit
          .remove(KEY_IMPORT_TOKEN)
          .remove(KEY_IMPORT_STARTED_AT)
          .remove(KEY_IMPORT_TYPES)
          .remove(KEY_IMPORT_REMAINING)
          .remove(KEY_IMPORT_PAGE_TOKEN)
          .remove(KEY_IMPORT_FAILED_ONCE)
      } else {
        edit
          .putString(KEY_IMPORT_TOKEN, state.token)
          .putString(KEY_IMPORT_STARTED_AT, state.startedAt.toString())
          .putString(KEY_IMPORT_TYPES, state.types.joinToString(","))
          .putString(KEY_IMPORT_REMAINING, state.remaining.joinToString(","))
          .putString(KEY_IMPORT_PAGE_TOKEN, state.pageToken)
          .putString(KEY_IMPORT_FAILED_ONCE, state.failedOnce.joinToString(","))
      }
      edit.apply()
    }

    override fun importGeneration(): Int = prefs.getInt(KEY_IMPORT_GENERATION, 0)

    override fun saveImportGeneration(generation: Int) {
      prefs.edit().putInt(KEY_IMPORT_GENERATION, generation).apply()
    }

    override fun grantedTypeNames(): List<String>? = prefs.getString(KEY_GRANTED_TYPES, null)?.let { parseNames(it) }

    override fun saveGrantedTypeNames(names: List<String>) {
      prefs.edit().putString(KEY_GRANTED_TYPES, names.joinToString(",")).apply()
    }

    override fun addedTypes(): List<String> = parseNames(prefs.getString(KEY_IMPORT_ADDED_TYPES, null))

    override fun saveAddedTypes(names: List<String>) {
      val edit = prefs.edit()
      if (names.isEmpty()) {
        edit.remove(KEY_IMPORT_ADDED_TYPES)
      } else {
        edit.putString(KEY_IMPORT_ADDED_TYPES, names.joinToString(","))
      }
      edit.apply()
    }

    override fun pendingToken(): String? = prefs.getString(KEY_PENDING_CHANGES_TOKEN, null)

    override fun savePendingToken(token: String?) {
      val edit = prefs.edit()
      if (token == null) {
        edit.remove(KEY_PENDING_CHANGES_TOKEN)
      } else {
        edit.putString(KEY_PENDING_CHANGES_TOKEN, token)
      }
      edit.apply()
    }
  }
}

// The background worker and the app count into the same prefs from different threads of one process.
private val requestCountLock = Any()

fun HealthConnectSyncStore.countRequest(
  today: LocalDate,
  background: Boolean,
) {
  synchronized(requestCountLock) { saveRequestCount(requestCount().plusOne(today, background)) }
}

/** A new token starts from a clean slate, so the next run refreshes every day's totals. */
fun HealthConnectSyncStore.markTokenCreated(token: String) {
  saveToken(token)
  saveFullRefresh(null)
}

// The worker and the app run on different threads: a check and its save must not straddle a restart.
private val generationLock = Any()

/**
 * Forgets the token and any import in progress, so the next run in the app imports everything again.
 * A run already going sees the generation move on and gives way rather than saving its own state.
 */
fun HealthConnectSyncStore.restartImport() {
  synchronized(generationLock) {
    saveImportGeneration(importGeneration() + 1)
    removeToken()
    saveImportState(null)
    saveAddedTypes(emptyList())
    savePendingToken(null)
  }
}

/**
 * Notes the granted types' simple names. With a token, types only added are imported on their own
 * while the token keeps syncing; a removed type, or a change before any token, imports everything again.
 */
fun HealthConnectSyncStore.noteGrantedTypes(current: List<String>) {
  val names = current.sorted()
  synchronized(generationLock) {
    val saved = grantedTypeNames()
    if (saved != null && saved != names) {
      if (loadToken() != null && names.containsAll(saved)) {
        saveAddedTypes((addedTypes() + (names - saved.toSet())).distinct().sorted())
      } else {
        restartImport()
      }
    }
    saveGrantedTypeNames(names)
  }
}

/** No token yet, or types added since the token was taken and no import of them waiting to take over. */
fun HealthConnectSyncStore.needsImport(grantedNames: Collection<String>): Boolean =
  loadToken() == null || (pendingToken() == null && addedTypes().any { it in grantedNames })

/** Runs [save] and answers true only while no [restartImport] has moved the generation on from [generation]. */
private inline fun HealthConnectSyncStore.saveIfCurrent(
  generation: Int,
  save: HealthConnectSyncStore.() -> Unit,
): Boolean =
  synchronized(generationLock) {
    (importGeneration() == generation).also { if (it) save() }
  }

fun HealthConnectSyncStore.activePause(now: Instant): Instant? = pause()?.retryAt?.takeIf { now.isBefore(it) }

fun HealthConnectSyncStore.startPause(now: Instant): Instant {
  val step = pause()?.step ?: 0
  val retryAt = now.plus(nextRetryDelay(step))
  savePause(HealthConnectPause(retryAt, step + 1))
  return retryAt
}

fun HealthConnectSyncStore.clearPause() {
  if (pause() != null) savePause(null)
}

/** 2, 4, 8 and 16 minutes, then 30 minutes for every further step. */
fun nextRetryDelay(step: Int): Duration = Duration.ofMinutes(minOf(30L, 2L shl step.coerceIn(0, 4)))

fun pausedMessage(
  retryAt: Instant,
  zone: ZoneId,
): String = "Health Connect's request limit is reached. Next try at ${DateTimeFormatter.ofPattern("HH:mm").withZone(zone).format(retryAt)}."

/**
 * The platform throws [HealthConnectException] with [HealthConnectException.ERROR_RATE_LIMIT_EXCEEDED];
 * the Jetpack client rethrows it as a plain exception whose message says "quota exceeded".
 */
fun isRateLimited(e: Throwable): Boolean =
  generateSequence(e) { it.cause }
    .take(MAX_CAUSE_DEPTH)
    .any { isPlatformRateLimit(it) || it.message?.contains("quota exceeded", ignoreCase = true) == true }

private fun isPlatformRateLimit(e: Throwable): Boolean =
  e is HealthConnectException && e.errorCode == HealthConnectException.ERROR_RATE_LIMIT_EXCEEDED

/** The library keeps its interval-record interface internal, so each cumulative type is named. */
private fun Record.cumulativeSpan(): Pair<Instant, Instant>? =
  when (this) {
    is StepsRecord -> startTime to endTime
    is DistanceRecord -> startTime to endTime
    is ActiveCaloriesBurnedRecord -> startTime to endTime
    is TotalCaloriesBurnedRecord -> startTime to endTime
    is FloorsClimbedRecord -> startTime to endTime
    else -> null
  }

/**
 * The local days in the [windowDays] ending [today] that the cumulative [records] fall on. A record
 * that spans midnight touches both days; its end instant is exclusive.
 */
fun affectedDays(
  records: List<Record>,
  zone: ZoneId,
  today: LocalDate,
  windowDays: Int,
): Set<LocalDate> {
  val firstDay = today.minusDays((windowDays - 1).toLong())
  return records
    .mapNotNull { it.cumulativeSpan() }
    .flatMap { (start, endExclusive) ->
      val end = maxOf(start, endExclusive.minusNanos(1))
      val startDay = maxOf(start.atZone(zone).toLocalDate(), firstDay)
      val endDay = minOf(end.atZone(zone).toLocalDate(), today)
      generateSequence(startDay) { it.plusDays(1) }.takeWhile { !it.isAfter(endDay) }.toList()
    }.toSet()
}

sealed class HealthConnectSyncResult {
  data object Done : HealthConnectSyncResult()

  data class Paused(
    val retryAt: Instant,
  ) : HealthConnectSyncResult()

  data object NoToken : HealthConnectSyncResult()

  data object TokenExpired : HealthConnectSyncResult()

  data class UploadFailed(
    val result: PostResult,
  ) : HealthConnectSyncResult()

  /** The import could not read [type]; the next run tries it once more before skipping it. */
  data class ReadFailed(
    val type: String,
  ) : HealthConnectSyncResult()
}

private sealed class HealthConnectRead<out T> {
  data class Ok<T>(
    val value: T,
  ) : HealthConnectRead<T>()

  data class Limited(
    val retryAt: Instant,
  ) : HealthConnectRead<Nothing>()
}

/** A read that hits the rate limit starts (or lengthens) the pause; one that succeeds ends it. */
private suspend fun <T> readHealthConnect(
  store: HealthConnectSyncStore,
  clock: Clock,
  read: suspend () -> T,
): HealthConnectRead<T> =
  try {
    HealthConnectRead.Ok(read()).also { store.clearPause() }
  } catch (e: CancellationException) {
    throw e
  } catch (e: Exception) {
    if (!isRateLimited(e)) throw e
    Log.w(TAG, "Health Connect rate limit reached: ${e.message}")
    HealthConnectRead.Limited(store.startPause(clock.instant()))
  }

private val importLock = Mutex()

fun healthConnectImportRunning(): Boolean = importLock.isLocked

private sealed class ImportAttempt {
  data class Finished(
    val result: HealthConnectSyncResult,
  ) : ImportAttempt()

  /** [restartImport] ran meanwhile; nothing of this attempt was saved after it. */
  data object Restarted : ImportAttempt()
}

/**
 * The first sync: every record of [grantedTypes] that Health Connect lets Aurboda read, type by type,
 * newest page first. The changes token is taken before the first read, so records written meanwhile
 * come through the changes feed; it becomes the stored token once every type is done. The progress
 * is saved after each uploaded page, so a run that pauses for the rate limit or fails to upload
 * resumes at the same page. A saved import for other types than [grantedTypes] starts over.
 * With a stored token, only the [HealthConnectSyncStore.addedTypes] are imported, and the token taken
 * for all of [grantedTypes] becomes the pending token, stored once the current one is drained.
 * A type whose read fails at a saved page, which can go stale over a long pause, starts over from
 * its first page once per run; a type that fails otherwise ends the run with
 * [HealthConnectSyncResult.ReadFailed], and is skipped if it fails again on the next one. An import
 * overtaken by [restartImport] starts over in the same run instead of saving its progress.
 * One import runs at a time; a run that waited for another finds nothing left to import and reads nothing.
 */
suspend fun runHealthConnectImport(
  reader: HealthConnectReader,
  store: HealthConnectSyncStore,
  grantedTypes: Set<KClass<out Record>>,
  uploadPage: suspend (records: List<Record>, deletionIds: List<String>) -> PostResult,
  reporter: SyncProgressReporter = NoOpSyncProgressReporter,
  clock: Clock = Clock.systemDefaultZone(),
): HealthConnectSyncResult =
  importLock.withLock {
    if (store.needsImport(grantedTypes.map { it.simpleName.orEmpty() })) {
      importAll(reader, store, grantedTypes, uploadPage, reporter, clock)
    } else {
      HealthConnectSyncResult.Done
    }
  }

private suspend fun importAll(
  reader: HealthConnectReader,
  store: HealthConnectSyncStore,
  grantedTypes: Set<KClass<out Record>>,
  uploadPage: suspend (records: List<Record>, deletionIds: List<String>) -> PostResult,
  reporter: SyncProgressReporter,
  clock: Clock,
): HealthConnectSyncResult {
  val typesByName = grantedTypes.associateBy { it.simpleName.orEmpty() }
  val names = typesByName.keys.sorted()
  var sent = 0

  fun reportPaused(retryAt: Instant): ImportAttempt {
    reporter.updateStage(SyncStage.HealthConnect) {
      it.copy(status = SyncStageStatus.Skipped, message = pausedMessage(retryAt, clock.zone), errorMessage = null)
    }
    return ImportAttempt.Finished(HealthConnectSyncResult.Paused(retryAt))
  }

  suspend fun importOnce(): ImportAttempt {
    val generation = store.importGeneration()
    val partial = store.loadToken() != null
    val toImport = if (partial) store.addedTypes().filter(typesByName::containsKey).sorted() else names
    if (partial && toImport.isEmpty()) return ImportAttempt.Finished(HealthConnectSyncResult.Done)

    var state =
      store.importState()?.takeIf { it.types == names && it.remaining.all(typesByName::containsKey) }
        ?: run {
          val token =
            when (val read = readHealthConnect(store, clock) { reader.changesToken(grantedTypes) }) {
              is HealthConnectRead.Ok -> read.value
              is HealthConnectRead.Limited -> return reportPaused(read.retryAt)
            }
          val fresh = HealthConnectImport(token, clock.instant(), names, toImport, pageToken = null)
          if (!store.saveIfCurrent(generation) { saveImportState(fresh) }) return ImportAttempt.Restarted
          fresh
        }

    var currentType: String? = null
    var pageNum = 0
    val restarted = mutableSetOf<String>()
    while (state.remaining.isNotEmpty()) {
      val name = state.remaining.first()
      val type = typesByName.getValue(name)
      if (name != currentType) {
        currentType = name
        pageNum = 0
      }
      pageNum++
      reporter.updateStage(SyncStage.HealthConnect) {
        it.copy(message = "Importing $name, page $pageNum…")
      }

      val page =
        try {
          when (val read = readHealthConnect(store, clock) { reader.readPage(type, state.startedAt, state.pageToken) }) {
            is HealthConnectRead.Ok -> read.value
            is HealthConnectRead.Limited -> return reportPaused(read.retryAt)
          }
        } catch (e: CancellationException) {
          throw e
        } catch (e: Exception) {
          if (state.pageToken != null && restarted.add(name)) {
            Log.w(TAG, "Failed to read $name at its saved page, starting it over: ${e.message}", e)
            currentType = null
            state = state.copy(pageToken = null)
          } else if (name !in state.failedOnce) {
            Log.w(TAG, "Failed to import $name, the next sync tries again: ${e.message}", e)
            val failed = state.copy(failedOnce = state.failedOnce + name)
            if (!store.saveIfCurrent(generation) { saveImportState(failed) }) return ImportAttempt.Restarted
            reporter.updateStage(SyncStage.HealthConnect) {
              it.copy(status = SyncStageStatus.Failed, errorMessage = "Couldn't read $name; the next sync tries again")
            }
            return ImportAttempt.Finished(HealthConnectSyncResult.ReadFailed(name))
          } else {
            Log.w(TAG, "Failed to import $name again, skipping it: ${e.message}", e)
            state = state.copy(remaining = state.remaining.drop(1), pageToken = null, failedOnce = state.failedOnce - name)
          }
          if (!store.saveIfCurrent(generation) { saveImportState(state) }) return ImportAttempt.Restarted
          continue
        }

      val records = page.records.filterNotOwnOrigin()
      if (records.isNotEmpty()) {
        records.oldestModifiedTime()?.let(reporter::reportDataInstant)
        val result = uploadPage(records, emptyList())
        if (!result.isSuccess) {
          Log.w(TAG, "Import page $pageNum of $name failed: ${result.errorMessage()}, will retry from saved page")
          reporter.updateStage(SyncStage.HealthConnect) {
            it.copy(status = SyncStageStatus.Failed, errorMessage = result.errorMessage())
          }
          return ImportAttempt.Finished(HealthConnectSyncResult.UploadFailed(result))
        }
        sent += records.size
        reporter.updateStage(SyncStage.HealthConnect) { it.copy(sentRecords = sent) }
      }

      // A page read after the type started over is not the page that failed, so the mark stays.
      val failedOnce = if (name in restarted) state.failedOnce else state.failedOnce - name
      state =
        page.nextPageToken?.let { state.copy(pageToken = it, failedOnce = failedOnce) }
          ?: state.copy(remaining = state.remaining.drop(1), pageToken = null, failedOnce = failedOnce)
      if (!store.saveIfCurrent(generation) { saveImportState(state) }) return ImportAttempt.Restarted
    }

    val finished =
      store.saveIfCurrent(generation) {
        if (partial) {
          savePendingToken(state.token)
          saveAddedTypes(addedTypes().filterNot(typesByName::containsKey))
        } else {
          markTokenCreated(state.token)
          saveAddedTypes(emptyList())
          savePendingToken(null)
        }
        saveImportState(null)
      }
    if (!finished) return ImportAttempt.Restarted
    Log.d(TAG, "Import complete: $sent records sent this run")
    reporter.updateStage(SyncStage.HealthConnect) {
      it.copy(status = SyncStageStatus.Done, message = if (sent > 0) "Import: $sent records" else "No records found")
    }
    return ImportAttempt.Finished(HealthConnectSyncResult.Done)
  }

  reporter.updateStage(SyncStage.HealthConnect) {
    it.copy(
      status = SyncStageStatus.Active,
      message = "Importing from Health Connect…",
      sentRecords = 0,
      sentDeletions = 0,
      errorMessage = null,
    )
  }

  while (true) {
    when (val attempt = importOnce()) {
      is ImportAttempt.Finished -> return attempt.result
      ImportAttempt.Restarted -> Log.d(TAG, "History access changed during the import, starting it over")
    }
  }
}

/**
 * One incremental Health Connect run: the changes since the stored token, page by page, then the
 * daily totals of the days those changes touched (all [windowDays] on the first run of a day, after
 * a time-zone change or a deletion, and when [manual]). An automatic run does no read at all while
 * a rate-limit pause lasts. A run overtaken by [restartImport] keeps no token, so the next one imports.
 */
suspend fun runHealthConnectSync(
  reader: HealthConnectReader,
  store: HealthConnectSyncStore,
  grantedTypes: Set<KClass<out Record>>,
  manual: Boolean,
  uploadPage: suspend (records: List<Record>, deletionIds: List<String>) -> PostResult,
  uploadAggregates: suspend (aggregates: List<DailyAggregate>) -> PostResult,
  reporter: SyncProgressReporter = NoOpSyncProgressReporter,
  clock: Clock = Clock.systemDefaultZone(),
  windowDays: Int = HEALTH_CONNECT_WINDOW_DAYS,
): HealthConnectSyncResult {
  val zone = clock.zone
  val generation = store.importGeneration()

  fun skip(
    message: String,
    vararg stages: SyncStage,
  ) {
    stages.forEach { stage ->
      reporter.updateStage(stage) { it.copy(status = SyncStageStatus.Skipped, message = message, errorMessage = null) }
    }
  }

  fun reportPaused(
    retryAt: Instant,
    vararg stages: SyncStage,
  ): HealthConnectSyncResult {
    skip(pausedMessage(retryAt, zone), *stages)
    return HealthConnectSyncResult.Paused(retryAt)
  }

  if (!manual) {
    store.activePause(clock.instant())?.let { retryAt ->
      return reportPaused(retryAt, SyncStage.HealthConnect, SyncStage.DailyAggregates)
    }
  }

  val storedToken = store.loadToken()
  if (storedToken == null) {
    skip("No changes token yet; the next sync imports first", SyncStage.HealthConnect, SyncStage.DailyAggregates)
    return HealthConnectSyncResult.NoToken
  }

  val metrics = allAggregatableMetrics.filter { it.recordClass in grantedTypes }
  val cumulativeClasses = metrics.map { it.recordClass }.toSet()
  val today = LocalDate.now(clock)
  val affected = mutableSetOf<LocalDate>()
  var sawDeletion = false

  // Pages already sent have moved the token on, so the days they touched would never be read
  // again: forget the stamp and let the next run refresh the whole window instead.
  fun forgetUnreadDays() {
    if (affected.isNotEmpty() || sawDeletion) store.saveFullRefresh(null)
  }

  reporter.updateStage(SyncStage.HealthConnect) {
    it.copy(
      status = SyncStageStatus.Active,
      message = "Fetching incremental changes…",
      sentRecords = 0,
      sentDeletions = 0,
      errorMessage = null,
    )
  }

  val pending = store.pendingToken()
  var token: String = storedToken
  var pageNum = 0
  var totalRecords = 0
  var totalDeletions = 0
  do {
    pageNum++
    val page =
      when (val read = readHealthConnect(store, clock) { reader.getChanges(token) }) {
        is HealthConnectRead.Ok -> read.value
        is HealthConnectRead.Limited -> {
          forgetUnreadDays()
          return reportPaused(read.retryAt, SyncStage.HealthConnect, SyncStage.DailyAggregates)
        }
      }

    if (page.tokenExpired) {
      store.removeToken()
      store.savePendingToken(null)
      store.saveAddedTypes(emptyList())
      store.saveImportState(null)
      forgetUnreadDays()
      skip("Changes token expired; the next sync imports again", SyncStage.HealthConnect, SyncStage.DailyAggregates)
      return HealthConnectSyncResult.TokenExpired
    }

    affected += affectedDays(page.upsertions.filter { it::class in cumulativeClasses }, zone, today, windowDays)
    if (page.deletionIds.isNotEmpty()) sawDeletion = true

    val records = page.upsertions.filterNotOwnOrigin()
    if (records.isNotEmpty() || page.deletionIds.isNotEmpty()) {
      records.oldestModifiedTime()?.let(reporter::reportDataInstant)
      reporter.updateStage(SyncStage.HealthConnect) {
        it.copy(
          currentPage = pageNum,
          message = "Page $pageNum (${records.size} records, ${page.deletionIds.size} deletions)",
        )
      }
      val sent = uploadPage(records, page.deletionIds)
      if (!sent.isSuccess) {
        Log.w(TAG, "Page $pageNum failed: ${sent.errorMessage()}, will retry from saved token")
        reporter.updateStage(SyncStage.HealthConnect) {
          it.copy(status = SyncStageStatus.Failed, errorMessage = sent.errorMessage())
        }
        forgetUnreadDays()
        return HealthConnectSyncResult.UploadFailed(sent)
      }
      totalRecords += records.size
      totalDeletions += page.deletionIds.size
      reporter.updateStage(SyncStage.HealthConnect) {
        it.copy(sentRecords = totalRecords, sentDeletions = totalDeletions)
      }
    }

    token = page.nextToken
    if (!store.saveIfCurrent(generation) { saveToken(token) }) {
      Log.d(TAG, "History access changed during the sync, keeping no token")
      skip("History access changed; the next sync imports everything again", SyncStage.HealthConnect, SyncStage.DailyAggregates)
      return HealthConnectSyncResult.NoToken
    }
  } while (page.hasMore)

  // Read before the drain: the pending token was taken before it, so nothing falls between the two.
  if (pending != null) {
    store.saveIfCurrent(generation) {
      if (pendingToken() == pending) {
        markTokenCreated(pending)
        savePendingToken(null)
      }
    }
  }

  reporter.updateStage(SyncStage.HealthConnect) {
    if (totalRecords > 0 || totalDeletions > 0) {
      it.copy(
        status = SyncStageStatus.Done,
        totalPages = pageNum,
        message = "$totalRecords records, $totalDeletions deletions ($pageNum pages)",
      )
    } else {
      it.copy(status = SyncStageStatus.Done, message = "Up to date")
    }
  }

  if (metrics.isEmpty()) {
    reporter.updateStage(SyncStage.DailyAggregates) {
      it.copy(status = SyncStageStatus.Done, message = "Nothing to send")
    }
    return HealthConnectSyncResult.Done
  }

  val stamp = store.lastFullRefresh()
  val fullRefresh = manual || sawDeletion || stamp == null || stamp.date != today || stamp.zoneId != zone.id
  val days =
    if (fullRefresh) {
      (0 until windowDays).map { today.minusDays(it.toLong()) }
    } else {
      affected.sortedDescending()
    }
  if (days.isEmpty()) {
    reporter.updateStage(SyncStage.DailyAggregates) {
      it.copy(status = SyncStageStatus.Done, message = "Up to date")
    }
    return HealthConnectSyncResult.Done
  }

  reporter.updateStage(SyncStage.DailyAggregates) {
    it.copy(
      status = SyncStageStatus.Active,
      message = "Reading totals for ${days.size} ${if (days.size == 1) "day" else "days"}",
      sentRecords = 0,
      errorMessage = null,
    )
  }
  val aggregates = mutableListOf<DailyAggregate>()
  var complete = true
  var pausedUntil: Instant? = null
  for (day in days) {
    val totals =
      try {
        when (val read = readHealthConnect(store, clock) { reader.aggregateDay(day, zone, metrics) }) {
          is HealthConnectRead.Ok -> read.value
          is HealthConnectRead.Limited -> {
            pausedUntil = read.retryAt
            break
          }
        }
      } catch (e: CancellationException) {
        throw e
      } catch (e: Exception) {
        Log.w(TAG, "Failed to read the totals for $day: ${e.message}", e)
        complete = false
        continue
      }
    aggregates += dailyAggregatesOf(totals, day, zone, metrics)
  }

  if (aggregates.isNotEmpty()) {
    val sent = uploadAggregates(aggregates)
    if (!sent.isSuccess) {
      store.saveFullRefresh(null)
      return HealthConnectSyncResult.UploadFailed(sent)
    }
  } else {
    reporter.updateStage(SyncStage.DailyAggregates) {
      it.copy(status = SyncStageStatus.Done, message = "Nothing to send")
    }
  }

  pausedUntil?.let { retryAt ->
    store.saveFullRefresh(null)
    return reportPaused(retryAt, SyncStage.DailyAggregates)
  }
  if (!complete) {
    store.saveFullRefresh(null)
  } else if (fullRefresh) {
    store.saveFullRefresh(FullRefreshStamp(today, zone.id))
  }
  return HealthConnectSyncResult.Done
}

/**
 * The background job's run: with no changes token, or types added since it was taken,
 * [runHealthConnectImport] first (not while a rate-limit pause lasts, nor while the app is importing),
 * then [runHealthConnectSync]. After an import of only the added types the stored token syncs whatever
 * that import returned, unless it paused.
 */
suspend fun runBackgroundHealthConnectSync(
  reader: HealthConnectReader,
  store: HealthConnectSyncStore,
  grantedTypes: Set<KClass<out Record>>,
  uploadPage: suspend (records: List<Record>, deletionIds: List<String>) -> PostResult,
  uploadAggregates: suspend (aggregates: List<DailyAggregate>) -> PostResult,
  reporter: SyncProgressReporter = NoOpSyncProgressReporter,
  clock: Clock = Clock.systemDefaultZone(),
): HealthConnectSyncResult {
  if (store.needsImport(grantedTypes.map { it.simpleName.orEmpty() }) && store.activePause(clock.instant()) == null) {
    if (healthConnectImportRunning()) {
      listOf(SyncStage.HealthConnect, SyncStage.DailyAggregates).forEach { stage ->
        reporter.updateStage(stage) {
          it.copy(status = SyncStageStatus.Skipped, message = "The import is already running", errorMessage = null)
        }
      }
      return HealthConnectSyncResult.NoToken
    }
    val imported = runHealthConnectImport(reader, store, grantedTypes, uploadPage, reporter, clock)
    if (imported is HealthConnectSyncResult.Paused) {
      reporter.updateStage(SyncStage.DailyAggregates) {
        it.copy(status = SyncStageStatus.Skipped, message = pausedMessage(imported.retryAt, clock.zone), errorMessage = null)
      }
      return imported
    }
    if (store.loadToken() == null && imported != HealthConnectSyncResult.Done) return imported
  }
  return runHealthConnectSync(
    reader = reader,
    store = store,
    grantedTypes = grantedTypes,
    manual = false,
    uploadPage = uploadPage,
    uploadAggregates = uploadAggregates,
    reporter = reporter,
    clock = clock,
  )
}

/** A metric without a total is sent as 0, so a day whose records were deleted replaces its stored total. */
private fun dailyAggregatesOf(
  totals: DayTotals,
  day: LocalDate,
  zone: ZoneId,
  metrics: List<AggregatableMetric>,
): List<DailyAggregate> =
  metrics.map { metric ->
    DailyAggregate(
      date = day.toString(),
      metric = metric.dailyMetric,
      value = totals.values[metric.dailyMetric] ?: 0.0,
      dataOrigins = totals.dataOrigins,
      timezone = zone.id,
    )
  }
