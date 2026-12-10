package net.aurboda

import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.Metadata
import kotlinx.coroutines.test.runTest
import net.aurboda.api.models.DailyAggregate
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.IOException
import java.time.Clock
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.ZoneId
import kotlin.reflect.KClass

private val testZone: ZoneId = ZoneId.of("Europe/Stockholm")
// The library refuses a record later than the real clock, so the fixed "now" is a date already past.
private val testNow: Instant = Instant.parse("2026-03-10T12:00:00Z")
private val testClock: Clock = Clock.fixed(testNow, testZone)
private val testToday: LocalDate = LocalDate.of(2026, 3, 10)
private val granted: Set<KClass<out Record>> = setOf(StepsRecord::class)

private fun rateLimitError() = IllegalStateException("API call quota exceeded, try again later")

private fun steps(
  start: LocalDateTime,
  end: LocalDateTime,
  clientRecordId: String = "watch-1",
): StepsRecord =
  StepsRecord(
    startTime = start.atZone(testZone).toInstant(),
    startZoneOffset = null,
    endTime = end.atZone(testZone).toInstant(),
    endZoneOffset = null,
    count = 120,
    metadata = Metadata.manualEntry(clientRecordId),
  )

private fun page(
  upsertions: List<Record> = emptyList(),
  deletionIds: List<String> = emptyList(),
  nextToken: String = "t1",
  hasMore: Boolean = false,
  tokenExpired: Boolean = false,
) = HealthConnectChangesPage(upsertions, deletionIds, nextToken, hasMore, tokenExpired)

private class FakeReader(
  private val pages: List<HealthConnectChangesPage> = listOf(page()),
  private val failAtCall: Int? = null,
) : HealthConnectReader {
  var calls = 0
  val tokensRead = mutableListOf<String>()
  val daysRead = mutableListOf<LocalDate>()

  override suspend fun getChanges(token: String): HealthConnectChangesPage {
    calls++
    if (calls == failAtCall) throw rateLimitError()
    tokensRead += token
    return pages[tokensRead.size - 1]
  }

  override suspend fun aggregateDay(
    date: LocalDate,
    zone: ZoneId,
    metrics: List<AggregatableMetric>,
  ): DayTotals {
    calls++
    if (calls == failAtCall) throw rateLimitError()
    daysRead += date
    return DayTotals(mapOf(DailyAggregate.Metric.steps to 1000.0), listOf("com.example.watch"))
  }
}

private class FakeStore(
  var token: String? = "t0",
  var stamp: FullRefreshStamp? = FullRefreshStamp(testToday, testZone.id),
  var currentPause: HealthConnectPause? = null,
  var count: HealthConnectRequestCount = HealthConnectRequestCount(),
) : HealthConnectSyncStore {
  override fun loadToken(): String? = token

  override fun saveToken(token: String) {
    this.token = token
  }

  override fun removeToken() {
    token = null
  }

  override fun lastFullRefresh(): FullRefreshStamp? = stamp

  override fun saveFullRefresh(stamp: FullRefreshStamp?) {
    this.stamp = stamp
  }

  override fun pause(): HealthConnectPause? = currentPause

  override fun savePause(pause: HealthConnectPause?) {
    currentPause = pause
  }

  override fun requestCount(): HealthConnectRequestCount = count

  override fun saveRequestCount(count: HealthConnectRequestCount) {
    this.count = count
  }
}

private class Uploads(
  private val pageResult: PostResult = PostResult.Success,
) {
  val records = mutableListOf<Record>()
  val deletionIds = mutableListOf<String>()
  val aggregates = mutableListOf<DailyAggregate>()
  var pagesSent = 0

  suspend fun page(
    records: List<Record>,
    deletionIds: List<String>,
  ): PostResult {
    pagesSent++
    this.records += records
    this.deletionIds += deletionIds
    return pageResult
  }

  suspend fun aggregates(aggregates: List<DailyAggregate>): PostResult {
    this.aggregates += aggregates
    return PostResult.Success
  }
}

private suspend fun sync(
  reader: FakeReader,
  store: FakeStore,
  uploads: Uploads = Uploads(),
  manual: Boolean = false,
): HealthConnectSyncResult =
  runHealthConnectSync(
    reader = reader,
    store = store,
    grantedTypes = granted,
    manual = manual,
    uploadPage = uploads::page,
    uploadAggregates = uploads::aggregates,
    clock = testClock,
  )

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class HealthConnectSyncTest {
  @Test
  fun `an idle run costs one read`() =
    runTest {
      val reader = FakeReader()
      val store = FakeStore()
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, sync(reader, store, uploads))
      assertEquals(1, reader.calls)
      assertEquals("t1", store.token)
      assertEquals(0, uploads.pagesSent)
      assertTrue(uploads.aggregates.isEmpty())
    }

  @Test
  fun `a steps record today re-reads today's totals only`() =
    runTest {
      val record = steps(testToday.atTime(10, 0), testToday.atTime(10, 30))
      val reader = FakeReader(listOf(page(upsertions = listOf(record))))
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, sync(reader, FakeStore(), uploads))
      assertEquals(2, reader.calls)
      assertEquals(listOf(testToday), reader.daysRead)
      assertEquals(listOf(record), uploads.records)
      assertEquals(listOf(testToday.toString()), uploads.aggregates.map { it.date })
      assertEquals(listOf("com.example.watch"), uploads.aggregates.single().dataOrigins)
    }

  @Test
  fun `a record spanning midnight re-reads both days`() =
    runTest {
      val record = steps(testToday.minusDays(1).atTime(23, 50), testToday.atTime(0, 10))
      val reader = FakeReader(listOf(page(upsertions = listOf(record))))

      sync(reader, FakeStore())

      assertEquals(3, reader.calls)
      assertEquals(setOf(testToday, testToday.minusDays(1)), reader.daysRead.toSet())
    }

  @Test
  fun `a deletion refreshes the whole window`() =
    runTest {
      val reader = FakeReader(listOf(page(deletionIds = listOf("gone"))))
      val uploads = Uploads()

      sync(reader, FakeStore(), uploads)

      assertEquals(1 + 7, reader.calls)
      assertEquals(listOf("gone"), uploads.deletionIds)
    }

  @Test
  fun `the first run of the day refreshes the whole window and stamps it`() =
    runTest {
      val reader = FakeReader()
      val store = FakeStore(stamp = FullRefreshStamp(testToday.minusDays(1), testZone.id))

      sync(reader, store)

      assertEquals(1 + 7, reader.calls)
      assertEquals((0L until 7L).map { testToday.minusDays(it) }, reader.daysRead)
      assertEquals(FullRefreshStamp(testToday, testZone.id), store.stamp)
    }

  @Test
  fun `a time-zone change refreshes the whole window`() =
    runTest {
      val reader = FakeReader()

      sync(reader, FakeStore(stamp = FullRefreshStamp(testToday, "UTC")))

      assertEquals(1 + 7, reader.calls)
    }

  @Test
  fun `a fresh token, with no stamp, refreshes the whole window`() =
    runTest {
      val reader = FakeReader()

      sync(reader, FakeStore(stamp = null))

      assertEquals(1 + 7, reader.calls)
    }

  @Test
  fun `a manual run refreshes the whole window`() =
    runTest {
      val reader = FakeReader()

      sync(reader, FakeStore(), manual = true)

      assertEquals(1 + 7, reader.calls)
    }

  @Test
  fun `an own-origin record is not uploaded but its day is re-read`() =
    runTest {
      val own = steps(testToday.atTime(9, 0), testToday.atTime(9, 5), clientRecordId = "${OUTBOUND_SYNC_CLIENT_ID_PREFIX}abc")
      val reader = FakeReader(listOf(page(upsertions = listOf(own))))
      val uploads = Uploads()

      sync(reader, FakeStore(), uploads)

      assertTrue(uploads.records.isEmpty())
      assertEquals(listOf(testToday), reader.daysRead)
    }

  @Test
  fun `days older than the window are ignored`() =
    runTest {
      val old = steps(testToday.minusDays(10).atTime(9, 0), testToday.minusDays(10).atTime(9, 5))
      val reader = FakeReader(listOf(page(upsertions = listOf(old))))
      val uploads = Uploads()

      sync(reader, FakeStore(), uploads)

      assertEquals(1, reader.calls)
      assertEquals(listOf<Record>(old), uploads.records)
    }

  @Test
  fun `the rate limit on getChanges pauses without another read or a token change`() =
    runTest {
      val reader = FakeReader(failAtCall = 1)
      val store = FakeStore()

      val result = sync(reader, store)

      assertEquals(HealthConnectSyncResult.Paused(testNow.plus(Duration.ofMinutes(2))), result)
      assertEquals(1, reader.calls)
      assertEquals("t0", store.token)
      assertEquals(HealthConnectPause(testNow.plus(Duration.ofMinutes(2)), 1), store.currentPause)
    }

  @Test
  fun `a second pause waits twice as long`() =
    runTest {
      val store = FakeStore(currentPause = HealthConnectPause(testNow.minusSeconds(1), 1))

      val result = sync(FakeReader(failAtCall = 1), store)

      assertEquals(HealthConnectSyncResult.Paused(testNow.plus(Duration.ofMinutes(4))), result)
      assertEquals(2, store.currentPause?.step)
    }

  @Test
  fun `the rate limit on the third aggregate call still sends what was read`() =
    runTest {
      val reader = FakeReader(listOf(page(deletionIds = listOf("gone"))), failAtCall = 4)
      val store = FakeStore()
      val uploads = Uploads()

      val result = sync(reader, store, uploads)

      assertTrue(result is HealthConnectSyncResult.Paused)
      assertEquals(4, reader.calls)
      assertEquals(listOf(testToday, testToday.minusDays(1)), reader.daysRead)
      assertEquals(listOf(testToday.toString(), testToday.minusDays(1).toString()), uploads.aggregates.map { it.date })
      assertEquals("t1", store.token)
      assertNull("the unread days are refreshed on the next run", store.stamp)
    }

  @Test
  fun `an automatic run reads nothing while paused`() =
    runTest {
      val retryAt = testNow.plus(Duration.ofMinutes(5))
      val reader = FakeReader()
      val store = FakeStore(currentPause = HealthConnectPause(retryAt, 1))

      assertEquals(HealthConnectSyncResult.Paused(retryAt), sync(reader, store))
      assertEquals(0, reader.calls)
      assertEquals("t0", store.token)
    }

  @Test
  fun `a manual run reads while paused and a read that succeeds ends the pause`() =
    runTest {
      val reader = FakeReader()
      val store = FakeStore(currentPause = HealthConnectPause(testNow.plus(Duration.ofMinutes(5)), 2))

      assertEquals(HealthConnectSyncResult.Done, sync(reader, store, manual = true))
      assertTrue(reader.calls > 0)
      assertNull(store.currentPause)
    }

  @Test
  fun `an automatic run after the pause reads again`() =
    runTest {
      val reader = FakeReader()
      val store = FakeStore(currentPause = HealthConnectPause(testNow.minusSeconds(1), 1))

      assertEquals(HealthConnectSyncResult.Done, sync(reader, store))
      assertEquals(1, reader.calls)
      assertNull(store.currentPause)
    }

  @Test
  fun `an expired token is removed`() =
    runTest {
      val store = FakeStore()

      val result = sync(FakeReader(listOf(page(nextToken = "", tokenExpired = true))), store)

      assertEquals(HealthConnectSyncResult.TokenExpired, result)
      assertNull(store.token)
    }

  @Test
  fun `no token means no read`() =
    runTest {
      val reader = FakeReader()

      assertEquals(HealthConnectSyncResult.NoToken, sync(reader, FakeStore(token = null)))
      assertEquals(0, reader.calls)
    }

  @Test
  fun `a failed page upload keeps the token`() =
    runTest {
      val failure = PostResult.HttpError(500, "Internal Server Error")
      val record = steps(testToday.atTime(10, 0), testToday.atTime(10, 30))
      val reader = FakeReader(listOf(page(upsertions = listOf(record))))
      val store = FakeStore()

      val result = sync(reader, store, Uploads(pageResult = failure))

      assertEquals(HealthConnectSyncResult.UploadFailed(failure), result)
      assertEquals("t0", store.token)
      assertEquals(1, reader.calls)
    }

  @Test
  fun `pages are read until there are no more, saving each token`() =
    runTest {
      val reader =
        FakeReader(
          listOf(
            page(deletionIds = listOf("a"), nextToken = "t1", hasMore = true),
            page(deletionIds = listOf("b"), nextToken = "t2"),
          ),
        )
      val store = FakeStore()

      sync(reader, store)

      assertEquals(listOf("t0", "t1"), reader.tokensRead)
      assertEquals("t2", store.token)
    }

  @Test
  fun `nextRetryDelay doubles from two minutes and stops at thirty`() {
    assertEquals(listOf(2L, 4L, 8L, 16L, 30L, 30L, 30L), listOf(0, 1, 2, 3, 4, 5, 40).map { nextRetryDelay(it).toMinutes() })
  }

  @Test
  fun `isRateLimited finds the quota message, also on a nested cause`() {
    assertTrue(isRateLimited(rateLimitError()))
    assertTrue(isRateLimited(RuntimeException("wrapped", IOException("Quota exceeded for reads"))))
    assertFalse(isRateLimited(IOException("Remote process died")))
  }

  @Test
  fun `affectedDays ends a record's span at its exclusive end`() {
    val toMidnight = steps(testToday.minusDays(1).atTime(23, 0), testToday.atStartOfDay())
    assertEquals(setOf(testToday.minusDays(1)), affectedDays(listOf(toMidnight), testZone, testToday, 7))
  }

  @Test
  fun `the request count starts over on a new day`() {
    val yesterday = HealthConnectRequestCount(testToday.minusDays(1), foreground = 30, background = 12)

    val counted = yesterday.plusOne(testToday, background = true)

    assertEquals(HealthConnectRequestCount(testToday, foreground = 0, background = 1), counted)
    assertEquals(
      "Health Connect requests today: 14 (9 in background)",
      requestCountLine(HealthConnectRequestCount(testToday, foreground = 5, background = 9)),
    )
  }
}
