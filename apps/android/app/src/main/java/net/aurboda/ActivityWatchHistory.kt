package net.aurboda

import java.time.Duration
import java.time.Instant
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
    var rows = fetch(start, stop, limit + 1)
    if (rows.size > limit) {
      val width = Duration.between(start, stop)
      if (width > Duration.ofMillis(1)) {
        stop = start.plus(width.dividedBy(2))
        continue
      }
      // Equal timestamps cannot be separated by a time cursor. AW supports an uncapped
      // read; restrict it to this one tiny interval and upload the result in chunks.
      rows = fetch(start, stop, null)
      check(rows.size > limit) { "Incomplete ActivityWatch page at $start" }
    }
    return AwPage(stop, rows.map { event ->
      if (event.startInstant() <= start || event.endInstant() >= stop.minusMillis(1)) {
        val id = checkNotNull(event.id) { "Missing ActivityWatch event ID at a window boundary" }
        original(id)
      } else {
        event
      }
    }.distinctBy { it.id ?: it })
  }
}
