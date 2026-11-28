package net.aurboda

import java.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivityWatchHistoryTest {
  private val fields = JsonObject(emptyMap())
  private val start = Instant.parse("2025-01-01T12:00:00Z")

  @Test fun manyEqualTimestampsAndClippedEdgesRetainEveryOriginal() = runTest {
    val originals = (1L..620L).associateWith { AwEvent(it, start.minusSeconds(2).toString(), 10.0, fields) }
    val page = readAwPage(start, start.plusSeconds(1), fetch = { from, end, limit ->
      originals.values.take(limit ?: originals.size).map {
        it.copy(timestamp = from.toString(), duration = java.time.Duration.between(from, end).toNanos() / 1e9)
      }
    }, original = { originals.getValue(it) })
    assertEquals(originals.values.toList(), page.events)
    assertTrue(page.end > start)
  }

  @Test fun checkpointsCoverTheWholeIntervalWithoutAdvancingOverALimitedResult() = runTest {
    val events = (1L..1250L).map { AwEvent(it, start.plusSeconds(it).toString(), 0.1, fields) }
    val end = start.plusSeconds(1500)
    var cursor = start
    val seen = mutableSetOf<Long?>()
    while (cursor < end) {
      val page = readAwPage(cursor, end, fetch = { from, until, limit ->
        events.filter { it.startInstant() >= from && it.startInstant() <= until }.asReversed().take(limit ?: Int.MAX_VALUE)
      }, original = { events[(it - 1).toInt()] })
      seen.addAll(page.events.map { it.id })
      cursor = page.end
    }
    assertEquals(events.map { it.id }.toSet(), seen)
  }
}
