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
import kotlinx.coroutines.CancellationException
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
private const val MAX_CAUSE_DEPTH = 8

const val HEALTH_CONNECT_WINDOW_DAYS = 7

data class HealthConnectChangesPage(
  val upsertions: List<Record>,
  val deletionIds: List<String>,
  val nextToken: String,
  val hasMore: Boolean,
  val tokenExpired: Boolean = false,
)

/** One day's totals from a single aggregate call, keyed by metric; [dataOrigins] is the call's union. */
data class DayTotals(
  val values: Map<DailyAggregate.Metric, Double>,
  val dataOrigins: List<String>,
)

/** Every call costs one request from Health Connect's read budget. */
interface HealthConnectReader {
  suspend fun getChanges(token: String): HealthConnectChangesPage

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
}

fun healthConnectSyncStore(context: Context): HealthConnectSyncStore {
  val prefs = context.getSharedPreferences(HC_PREFS_NAME, Context.MODE_PRIVATE)
  fun parseDate(value: String?): LocalDate? = value?.let { runCatching { LocalDate.parse(it) }.getOrNull() }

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
  }
}

fun HealthConnectSyncStore.countRequest(
  today: LocalDate,
  background: Boolean,
) {
  saveRequestCount(requestCount().plusOne(today, background))
}

/** A new token starts from a clean slate, so the next run refreshes every day's totals. */
fun HealthConnectSyncStore.markTokenCreated(token: String) {
  saveToken(token)
  saveFullRefresh(null)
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

/**
 * One incremental Health Connect run: the changes since the stored token, page by page, then the
 * daily totals of the days those changes touched (all [windowDays] on the first run of a day, after
 * a time-zone change or a deletion, and when [manual]). An automatic run does no read at all while
 * a rate-limit pause lasts.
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

  fun reportPaused(
    retryAt: Instant,
    vararg stages: SyncStage,
  ): HealthConnectSyncResult {
    val message = pausedMessage(retryAt, zone)
    stages.forEach { stage ->
      reporter.updateStage(stage) { it.copy(status = SyncStageStatus.Skipped, message = message, errorMessage = null) }
    }
    return HealthConnectSyncResult.Paused(retryAt)
  }

  if (!manual) {
    store.activePause(clock.instant())?.let { retryAt ->
      return reportPaused(retryAt, SyncStage.HealthConnect, SyncStage.DailyAggregates)
    }
  }

  val storedToken = store.loadToken()
  if (storedToken == null) {
    reporter.updateStage(SyncStage.HealthConnect) {
      it.copy(status = SyncStageStatus.Skipped, message = "Initial fetch must run in foreground")
    }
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
    it.copy(status = SyncStageStatus.Active, message = "Fetching incremental changes…", sentRecords = 0, sentDeletions = 0)
  }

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
      forgetUnreadDays()
      reporter.updateStage(SyncStage.HealthConnect) {
        it.copy(status = SyncStageStatus.Skipped, message = "Changes token expired; the next sync in the app starts over")
      }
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
    store.saveToken(token)
  } while (page.hasMore)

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

private fun dailyAggregatesOf(
  totals: DayTotals,
  day: LocalDate,
  zone: ZoneId,
  metrics: List<AggregatableMetric>,
): List<DailyAggregate> =
  metrics.mapNotNull { metric ->
    totals.values[metric.dailyMetric]?.takeIf { it > 0 }?.let { value ->
      DailyAggregate(
        date = day.toString(),
        metric = metric.dailyMetric,
        value = value,
        dataOrigins = totals.dataOrigins,
        timezone = zone.id,
      )
    }
  }
