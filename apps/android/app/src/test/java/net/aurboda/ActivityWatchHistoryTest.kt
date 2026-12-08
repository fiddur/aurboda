package net.aurboda

import java.time.Duration
import java.time.Instant
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ActivityWatchHistoryTest {
  private val fields = JsonObject(emptyMap())
  private val start = Instant.parse("2025-01-01T12:00:00Z")

  @Test fun manyEqualTimestampsAndClippedEdgesRetainEveryOriginal() = runTest {
    val originals = (1L..620L).associateWith { AwEvent(it, start.minusSeconds(2).toString(), 10.0, fields) }
    val page = readAwPage(awBisection(start, start.plusSeconds(1)), fetch = { from, end, limit ->
      originals.values.take(limit ?: originals.size).map {
        it.copy(timestamp = from.toString(), duration = Duration.between(from, end).toNanos() / 1e9)
      }
    }, original = { originals.getValue(it) })
    assertEquals(originals.values.toList(), page.events)
    assertEquals(start.plusSeconds(1), page.end)
    assertTrue(page.rest.done)
  }

  @Test fun checkpointsCoverTheWholeIntervalWithoutAdvancingOverALimitedResult() = runTest {
    val events = (1L..1250L).map { AwEvent(it, start.plusSeconds(it).toString(), 0.1, fields) }
    val end = start.plusSeconds(1500)
    for (resumedFromCheckpoint in listOf(false, true)) {
      var range = awBisection(start, end)
      val seen = mutableSetOf<Long?>()
      while (!range.done) {
        val page = readAwPage(range, fetch = { from, until, limit ->
          events.filter { it.startInstant() >= from && it.startInstant() <= until }.asReversed().take(limit ?: Int.MAX_VALUE)
        }, original = { events[(it - 1).toInt()] })
        seen.addAll(page.events.map { it.id })
        range = if (resumedFromCheckpoint) awBisection(page.end, end) else page.rest
      }
      assertEquals(events.map { it.id }.toSet(), seen)
    }
  }

  @Test fun theNextPageContinuesTheSplitInsteadOfHalvingTheRestAgain() = runTest {
    val events = (1L..1250L).map { AwEvent(it, start.plusSeconds(it).toString(), 0.1, fields) }
    val requests = mutableListOf<Pair<Long, Long>>()
    val fetch: suspend (Instant, Instant, Int?) -> List<AwEvent> = { from, until, limit ->
      requests += Duration.between(start, from).seconds to Duration.between(start, until).seconds
      events.filter { it.startInstant() >= from && it.startInstant() <= until }.asReversed().take(limit ?: Int.MAX_VALUE)
    }
    val first = readAwPage(awBisection(start, start.plusSeconds(4096)), fetch, original = { events[(it - 1).toInt()] })
    assertEquals(listOf(0L to 4096L, 0L to 2048L, 0L to 1024L, 0L to 512L, 0L to 256L), requests)
    requests.clear()
    val second = readAwPage(first.rest, fetch, original = { events[(it - 1).toInt()] })
    assertEquals(listOf(256L to 512L), requests)
    assertEquals(start.plusSeconds(512), second.end)
  }

  @Test fun aSplitRangeWorksThroughItsHalvesInOrder() {
    val split = checkNotNull(checkNotNull(awBisection(start, start.plusSeconds(8)).halved()).halved())
    assertEquals(start.plusSeconds(2), split.stop)
    val next = split.afterPage()
    assertEquals(start.plusSeconds(2), next.start)
    assertEquals(start.plusSeconds(4), next.stop)
    assertEquals(start.plusSeconds(8), next.afterPage().stop)
    assertTrue(next.afterPage().afterPage().done)
  }

  @Test fun aMillisecondIsNotSplitAndAnEmptyRangeIsDone() {
    assertNull(awBisection(start, start.plusMillis(1)).halved())
    assertTrue(awBisection(start, start).done)
    assertTrue(awBisection(start.plusSeconds(1), start).done)
  }

  @Test fun theNewestAcknowledgedEventIsSkippedUntilItGrows() {
    val newest = AwEvent(7, "2025-01-01T12:00:00.500Z", 30.0, fields)
    val saved = awEventIdentityOf(awNewestAcknowledged(null, listOf(newest))?.encoded())
    assertTrue(awAlreadyAcknowledged(newest, saved))
    assertTrue(awAlreadyAcknowledged(newest.copy(timestamp = "2025-01-01T12:00:00.5Z"), saved))
    assertFalse(awAlreadyAcknowledged(newest.copy(duration = 45.0), saved))
    assertFalse(awAlreadyAcknowledged(newest.copy(id = 8), saved))
    assertFalse(awAlreadyAcknowledged(newest.copy(id = null), saved))
    assertFalse(awAlreadyAcknowledged(newest, null))
  }

  @Test fun onlyANewerOrGrownEventReplacesTheRememberedOne() {
    val older = AwEvent(1, start.toString(), 60.0, fields)
    val newer = AwEvent(2, start.plusSeconds(60).toString(), 5.0, fields)
    val saved = awNewestAcknowledged(null, listOf(newer, older))
    assertTrue(awAlreadyAcknowledged(newer, saved))
    assertEquals(saved, awNewestAcknowledged(saved, listOf(older)))
    assertEquals(saved, awNewestAcknowledged(saved, emptyList()))
    val grown = newer.copy(duration = 9.0)
    assertTrue(awAlreadyAcknowledged(grown, awNewestAcknowledged(saved, listOf(grown))))
  }

  @Test fun anUnreadableSavedIdentityIsForgotten() {
    assertNull(awEventIdentityOf(null))
    assertNull(awEventIdentityOf("garbage"))
  }

  @Test fun theSavedCursorIsWhereARunStarts() {
    assertEquals(start, awStartCursor(start.toString()))
  }

  @Test fun aCursorWithAnOffsetOrMicrosecondsIsParsed() {
    assertEquals(start, awStartCursor("2025-01-01T12:00:00+00:00"))
    assertEquals(start.plusNanos(123_456_000), awStartCursor("2025-01-01T12:00:00.123456+00:00"))
    assertEquals(start.plusNanos(123_456_000), awStartCursor("2025-01-01T12:00:00.123456Z"))
  }

  @Test fun noOrUnparseableCursorStartsAtTheEpoch() {
    assertEquals(Instant.EPOCH, awStartCursor(null))
    assertEquals(Instant.EPOCH, awStartCursor("garbage"))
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

  @Test fun tabCaptureKeepsItsOwnCheckpoints() {
    assertEquals("aw_history_v2_", awHistoryPrefix(false))
    assertEquals("aw_history_browser_v1_", awHistoryPrefix(true))
  }
}
