package net.aurboda

import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeParseException
import kotlin.math.roundToLong
import kotlinx.serialization.Serializable

/**
 * What is left of one run's read: the next page spans [start] to the last of [stops], and each
 * earlier stop ends the range after it. A full page halves its range, and the pages that follow
 * work through those halves, as the desktop runners do, instead of halving the rest of the run's
 * range from scratch.
 */
internal data class AwBisection(val start: Instant, val stops: List<Instant>) {
  val done: Boolean get() = stops.isEmpty()
  val stop: Instant get() = stops.last()
}

internal fun awBisection(start: Instant, end: Instant): AwBisection =
  AwBisection(start, if (end > start) listOf(end) else emptyList())

/** Null when the next page's range is too narrow to split. */
internal fun AwBisection.halved(): AwBisection? {
  val width = Duration.between(start, stop)
  return if (width > Duration.ofMillis(1)) copy(stops = stops + start.plus(width.dividedBy(2))) else null
}

internal fun AwBisection.afterPage(): AwBisection = AwBisection(stop, stops.dropLast(1))

internal data class AwPage(val events: List<AwEvent>, val rest: AwBisection) {
  val end: Instant get() = rest.start
}

internal fun AwEvent.startInstant(): Instant = Instant.parse(timestamp)

internal fun AwEvent.endInstant(): Instant =
  startInstant().plusNanos((duration * 1_000_000_000).roundToLong())

/** aw-server clips events to the requested interval. Keep their original identity and duration. */
internal suspend fun readAwPage(
  range: AwBisection,
  fetch: suspend (Instant, Instant, Int?) -> List<AwEvent>,
  original: suspend (Long) -> AwEvent,
  limit: Int = 500,
): AwPage {
  require(!range.done)
  val start = range.start
  var pending = range
  while (true) {
    val stop = pending.stop
    var fetchedUntil = stop
    var rows = fetch(start, stop, limit + 1)
    if (rows.size > limit) {
      val halved = if (rows.all { it.startInstant() <= start }) null else pending.halved()
      if (halved != null) {
        pending = halved
        continue
      }
      // Equal timestamps cannot be separated by a time cursor. AW supports an uncapped
      // read; restrict it to this one tiny interval and upload the result in chunks.
      // AW returns newest starts first. If even the newest begins at the lower bound,
      // there are no later starts up to stop; avoid rescanning a long overlap every millisecond.
      fetchedUntil = minOf(start.plusMillis(1), stop)
      rows = fetch(start, fetchedUntil, null)
      check(rows.size > limit) { "Incomplete ActivityWatch page at $start" }
    }
    val events = rows.map { event ->
      if (event.startInstant() <= start || event.endInstant() >= fetchedUntil.minusMillis(1)) {
        val id = checkNotNull(event.id) { "Missing ActivityWatch event ID at a window boundary" }
        original(id).also { check(it.id == id) { "ActivityWatch returned a different event ID" } }
      } else {
        event
      }
    }.distinctBy { it.id ?: it }
    return AwPage(events, pending.afterPage())
  }
}

@Serializable
internal data class AwEventIdentity(val id: Long, val timestamp: String, val duration: Double)

private fun AwEvent.identity(): AwEventIdentity? = id?.let { AwEventIdentity(it, startInstant().toString(), duration) }

/**
 * A caught-up cursor rests on the newest event's start, so every run reads that event again.
 * Aurboda already has it unless a heartbeat has extended it since, which changes its duration.
 */
internal fun awAlreadyAcknowledged(event: AwEvent, newest: AwEventIdentity?): Boolean =
  newest != null && event.identity() == newest

internal fun awNewestAcknowledged(saved: AwEventIdentity?, sent: List<AwEvent>): AwEventIdentity? {
  val newest = sent.filter { it.id != null }.maxByOrNull { it.startInstant() } ?: return saved
  val savedStart = saved?.let { parseAwTimestamp(it.timestamp) }
  return if (savedStart == null || newest.startInstant() >= savedStart) newest.identity() else saved
}

internal fun awEventIdentityOf(saved: String?): AwEventIdentity? =
  saved?.let { runCatching { appJson.decodeFromString(AwEventIdentity.serializer(), it) }.getOrNull() }

internal fun AwEventIdentity.encoded(): String = appJson.encodeToString(AwEventIdentity.serializer(), this)

internal fun parseAwTimestamp(value: String): Instant? =
  try {
    OffsetDateTime.parse(value).toInstant()
  } catch (_: DateTimeParseException) {
    try {
      Instant.parse(value)
    } catch (_: DateTimeParseException) {
      null
    }
  }

/**
 * The pre-paging `aw_last_sync_<bucket>` checkpoint is ignored on purpose: that reader kept only the
 * newest 500 events of its first run, so starting from it would leave the older history out for good.
 * Cursors saved under `aw_history_v1_` were seeded from it too, hence the `v2` prefix.
 */
internal fun awStartCursor(saved: String?): Instant = saved?.let(::parseAwTimestamp) ?: Instant.EPOCH

/**
 * Tab capture keeps its own checkpoints, so turning it on reads the history once more to add tab
 * details, and turning it off resumes the checkpoints of a sync without them.
 */
internal fun awHistoryPrefix(browser: Boolean): String = if (browser) "aw_history_browser_v1_" else "aw_history_v2_"

/**
 * ActivityWatch for Android writes events late but always after its newest one, so a caught-up
 * cursor rests on the newest start seen rather than on the clock; never moves it backwards.
 */
internal fun awCursorAfterRun(cursor: Instant, recent: Instant, newestStart: Instant?, runStart: Instant): Instant =
  when {
    cursor < recent -> cursor
    newestStart == null -> runStart
    else -> maxOf(newestStart, runStart)
  }
