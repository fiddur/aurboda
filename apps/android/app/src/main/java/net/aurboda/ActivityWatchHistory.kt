package net.aurboda

import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.format.DateTimeParseException
import kotlin.math.roundToLong

internal data class AwPage(val end: Instant, val events: List<AwEvent>)

internal fun AwEvent.startInstant(): Instant = Instant.parse(timestamp)

internal fun AwEvent.endInstant(): Instant =
  startInstant().plusNanos((duration * 1_000_000_000).roundToLong())

/** aw-server clips events to the requested interval. Keep their original identity and duration. */
internal suspend fun readAwPage(
  start: Instant,
  end: Instant,
  fetch: suspend (Instant, Instant, Int?) -> List<AwEvent>,
  original: suspend (Long) -> AwEvent,
  limit: Int = 500,
): AwPage {
  require(end > start)
  var stop = end
  while (true) {
    var fetchedUntil = stop
    var rows = fetch(start, stop, limit + 1)
    if (rows.size > limit) {
      val width = Duration.between(start, stop)
      val allAtStart = rows.all { it.startInstant() <= start }
      if (!allAtStart && width > Duration.ofMillis(1)) {
        stop = start.plus(width.dividedBy(2))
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
    return AwPage(stop, rows.map { event ->
      if (event.startInstant() <= start || event.endInstant() >= fetchedUntil.minusMillis(1)) {
        val id = checkNotNull(event.id) { "Missing ActivityWatch event ID at a window boundary" }
        original(id).also { check(it.id == id) { "ActivityWatch returned a different event ID" } }
      } else {
        event
      }
    }.distinctBy { it.id ?: it })
  }
}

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
 * ActivityWatch for Android writes events late but always after its newest one, so a caught-up
 * cursor rests on the newest start seen rather than on the clock; never moves it backwards.
 */
internal fun awCursorAfterRun(cursor: Instant, recent: Instant, newestStart: Instant?, runStart: Instant): Instant =
  when {
    cursor < recent -> cursor
    newestStart == null -> runStart
    else -> maxOf(newestStart, runStart)
  }
