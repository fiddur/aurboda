package net.aurboda

import java.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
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
    assertEquals(start.plusSeconds(1), page.end)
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

  @Test fun theAccountCursorWinsOverTheLegacyCheckpoint() {
    assertEquals(start, awStartCursor(start.toString(), "2024-01-01T00:00:00+00:00"))
  }

  @Test fun aLegacyCheckpointWithAnOffsetOrMicrosecondsIsParsed() {
    assertEquals(start, awStartCursor(null, "2025-01-01T12:00:00+00:00"))
    assertEquals(start.plusNanos(123_456_000), awStartCursor(null, "2025-01-01T12:00:00.123456+00:00"))
    assertEquals(start.plusNanos(123_456_000), awStartCursor(null, "2025-01-01T12:00:00.123456Z"))
  }

  @Test fun noOrUnparseableCheckpointStartsAtTheEpoch() {
    assertEquals(Instant.EPOCH, awStartCursor(null, null))
    assertEquals(Instant.EPOCH, awStartCursor(null, "garbage"))
    assertEquals(Instant.EPOCH, awStartCursor("garbage", "also garbage"))
  }

  @Test fun anUnfinishedHistoryPassKeepsTheLastPageEnd() {
    val recent = start.plusSeconds(3600)
    assertEquals(start.plusSeconds(60), awCursorAfterRun(start.plusSeconds(60), recent, recent.plusSeconds(10), start))
  }

  @Test fun aFinishedPassRestsOnTheNewestEventStart() {
    val recent = start.plusSeconds(3600)
    assertEquals(recent.plusSeconds(10), awCursorAfterRun(recent, recent, recent.plusSeconds(10), start))
  }

  @Test fun aFinishedPassWithoutEventsKeepsTheRunStart() {
    val recent = start.plusSeconds(3600)
    assertEquals(start, awCursorAfterRun(recent, recent, null, start))
  }
}
