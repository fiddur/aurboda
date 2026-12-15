package net.aurboda

import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.metadata.Metadata
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.yield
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
import kotlin.concurrent.thread
import kotlin.reflect.KClass

private val testZone: ZoneId = ZoneId.of("Europe/Stockholm")
// The library refuses a record later than the real clock, so the fixed "now" is a date already past.
private val testNow: Instant = Instant.parse("2026-03-10T12:00:00Z")
private val testClock: Clock = Clock.fixed(testNow, testZone)
private val testToday: LocalDate = LocalDate.of(2026, 3, 10)
private val granted: Set<KClass<out Record>> = setOf(StepsRecord::class)
private val importTypes: Set<KClass<out Record>> = setOf(StepsRecord::class, RestingHeartRateRecord::class)
private const val IMPORT_TOKEN = "import-token"
private const val SECOND_IMPORT_TOKEN = "import-token-2"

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

private fun restingHeartRate(clientRecordId: String): RestingHeartRateRecord =
  RestingHeartRateRecord(
    time = testToday.atTime(7, 0).atZone(testZone).toInstant(),
    zoneOffset = null,
    beatsPerMinute = 52,
    metadata = Metadata.manualEntry(clientRecordId),
  )

private fun recordsPage(
  vararg records: Record,
  next: String? = null,
) = HealthConnectRecordsPage(records.toList(), next)

private val s1 = steps(testToday.atTime(9, 0), testToday.atTime(9, 5), clientRecordId = "s1")
private val s2 = steps(testToday.minusDays(40).atTime(9, 0), testToday.minusDays(40).atTime(9, 5), clientRecordId = "s2")
private val s3 = steps(testToday.minusDays(400).atTime(9, 0), testToday.minusDays(400).atTime(9, 5), clientRecordId = "s3")
private val hr1 = restingHeartRate("hr1")

/** Resting heart rate in one page, then steps in three. */
private val importPages: Map<KClass<out Record>, Map<String?, HealthConnectRecordsPage>> =
  mapOf(
    RestingHeartRateRecord::class to mapOf(null to recordsPage(hr1)),
    StepsRecord::class to
      mapOf(
        null to recordsPage(s1, next = "p2"),
        "p2" to recordsPage(s2, next = "p3"),
        "p3" to recordsPage(s3),
      ),
  )

private val allImportRequests =
  listOf("changesToken", "RestingHeartRateRecord first", "StepsRecord first", "StepsRecord p2", "StepsRecord p3")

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
  private val recordPages: Map<KClass<out Record>, Map<String?, HealthConnectRecordsPage>> = emptyMap(),
  private val failingTypes: Set<KClass<out Record>> = emptySet(),
  private val stalePageTokens: Set<String> = emptySet(),
  private val totals: Map<DailyAggregate.Metric, Double> = mapOf(DailyAggregate.Metric.steps to 1000.0),
  private val changesTokens: List<String> = listOf(IMPORT_TOKEN),
) : HealthConnectReader {
  var calls = 0
  val tokensRead = mutableListOf<String>()
  val daysRead = mutableListOf<LocalDate>()
  val importRequests = mutableListOf<String>()
  val readBefore = mutableListOf<Instant>()
  val tokenTypes = mutableListOf<Set<KClass<out Record>>>()

  override suspend fun getChanges(token: String): HealthConnectChangesPage {
    calls++
    if (calls == failAtCall) throw rateLimitError()
    tokensRead += token
    return pages[tokensRead.size - 1]
  }

  override suspend fun changesToken(types: Set<KClass<out Record>>): String {
    calls++
    if (calls == failAtCall) throw rateLimitError()
    val taken = importRequests.count { it == "changesToken" }
    importRequests += "changesToken"
    tokenTypes += types
    return changesTokens[minOf(taken, changesTokens.lastIndex)]
  }

  override suspend fun readPage(
    type: KClass<out Record>,
    before: Instant,
    pageToken: String?,
  ): HealthConnectRecordsPage {
    calls++
    if (calls == failAtCall) throw rateLimitError()
    check(importRequests.size < 50) { "the import keeps reading" }
    importRequests += "${type.simpleName} ${pageToken ?: "first"}"
    readBefore += before
    if (type in failingTypes) throw IOException("Remote process died")
    if (pageToken in stalePageTokens) throw IllegalArgumentException("Invalid page token")
    return recordPages[type]?.get(pageToken) ?: recordsPage()
  }

  override suspend fun aggregateDay(
    date: LocalDate,
    zone: ZoneId,
    metrics: List<AggregatableMetric>,
  ): DayTotals {
    calls++
    if (calls == failAtCall) throw rateLimitError()
    daysRead += date
    return DayTotals(totals, listOf("com.example.watch"))
  }
}

private class FakeStore(
  var token: String? = "t0",
  var stamp: FullRefreshStamp? = FullRefreshStamp(testToday, testZone.id),
  var currentPause: HealthConnectPause? = null,
  var count: HealthConnectRequestCount = HealthConnectRequestCount(),
  var savedImport: HealthConnectImport? = null,
  var generation: Int = 0,
  var grantedNames: List<String>? = null,
  var added: List<String> = emptyList(),
  var pending: String? = null,
) : HealthConnectSyncStore {
  val savedTokens = mutableListOf<String>()

  override fun loadToken(): String? = token

  override fun saveToken(token: String) {
    this.token = token
    savedTokens += token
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

  override fun importState(): HealthConnectImport? = savedImport

  override fun saveImportState(state: HealthConnectImport?) {
    savedImport = state
  }

  override fun importGeneration(): Int = generation

  override fun saveImportGeneration(generation: Int) {
    this.generation = generation
  }

  override fun grantedTypeNames(): List<String>? = grantedNames

  override fun saveGrantedTypeNames(names: List<String>) {
    grantedNames = names
  }

  override fun addedTypes(): List<String> = added

  override fun saveAddedTypes(names: List<String>) {
    added = names
  }

  override fun pendingToken(): String? = pending

  override fun savePendingToken(token: String?) {
    pending = token
  }
}

/**
 * Pages before [failFromPage] succeed; that one and every later one get [pageResult]. [during] runs
 * while each page is being sent, with the page's number.
 */
private class Uploads(
  private val pageResult: PostResult = PostResult.Success,
  private val failFromPage: Int = 1,
  private val during: (page: Int) -> Unit = {},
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
    during(pagesSent)
    if (pagesSent >= failFromPage && !pageResult.isSuccess) return pageResult
    this.records += records
    this.deletionIds += deletionIds
    return PostResult.Success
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
  grantedTypes: Set<KClass<out Record>> = granted,
  reporter: SyncProgressReporter = NoOpSyncProgressReporter,
): HealthConnectSyncResult =
  runHealthConnectSync(
    reader = reader,
    store = store,
    grantedTypes = grantedTypes,
    manual = manual,
    uploadPage = uploads::page,
    uploadAggregates = uploads::aggregates,
    reporter = reporter,
    clock = testClock,
  )

private suspend fun backgroundSync(
  reader: FakeReader,
  store: FakeStore,
  uploads: Uploads = Uploads(),
  reporter: SyncProgressReporter = NoOpSyncProgressReporter,
): HealthConnectSyncResult =
  runBackgroundHealthConnectSync(
    reader = reader,
    store = store,
    grantedTypes = importTypes,
    uploadPage = uploads::page,
    uploadAggregates = uploads::aggregates,
    reporter = reporter,
    clock = testClock,
  )

private fun SyncProgressReporter.stage(stage: SyncStage): SyncStageInfo? = state.value.stages[stage]

/** Starts an import of [importPages] whose uploads wait for [release], and returns once it is uploading. */
private suspend fun CoroutineScope.importHeldUntil(
  release: CompletableDeferred<Unit>,
  store: FakeStore,
): Deferred<HealthConnectSyncResult> {
  val uploading = CompletableDeferred<Unit>()
  val result =
    async {
      runHealthConnectImport(
        reader = FakeReader(recordPages = importPages),
        store = store,
        grantedTypes = importTypes,
        uploadPage = { _, _ ->
          uploading.complete(Unit)
          release.await()
          PostResult.Success
        },
        clock = testClock,
      )
    }
  uploading.await()
  return result
}

private suspend fun runImport(
  reader: FakeReader,
  store: FakeStore,
  uploads: Uploads = Uploads(),
  clock: Clock = testClock,
): HealthConnectSyncResult =
  runHealthConnectImport(
    reader = reader,
    store = store,
    grantedTypes = importTypes,
    uploadPage = uploads::page,
    clock = clock,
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
  fun `a metric whose day has no total, or 0, is sent as 0`() =
    runTest {
      val record = steps(testToday.atTime(10, 0), testToday.atTime(10, 30))
      val reader = FakeReader(listOf(page(upsertions = listOf(record))), totals = mapOf(DailyAggregate.Metric.steps to 0.0))
      val uploads = Uploads()

      sync(reader, FakeStore(), uploads, grantedTypes = setOf(StepsRecord::class, DistanceRecord::class))

      assertEquals(listOf(testToday), reader.daysRead)
      assertEquals(
        listOf(DailyAggregate.Metric.steps to 0.0, DailyAggregate.Metric.distance to 0.0),
        uploads.aggregates.map { it.metric to it.value },
      )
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
  fun `an expired token is removed, and the daily totals are skipped`() =
    runTest {
      val store = FakeStore()
      val reporter = DefaultSyncProgressReporter()

      val result = sync(FakeReader(listOf(page(nextToken = "", tokenExpired = true))), store, reporter = reporter)

      assertEquals(HealthConnectSyncResult.TokenExpired, result)
      assertNull(store.token)
      assertEquals(SyncStageStatus.Skipped, reporter.stage(SyncStage.DailyAggregates)?.status)
      assertEquals("Changes token expired; the next sync imports again", reporter.stage(SyncStage.DailyAggregates)?.message)
    }

  @Test
  fun `no token means no read`() =
    runTest {
      val reader = FakeReader()
      val reporter = DefaultSyncProgressReporter()

      assertEquals(HealthConnectSyncResult.NoToken, sync(reader, FakeStore(token = null), reporter = reporter))
      assertEquals(0, reader.calls)
      assertEquals(SyncStageStatus.Skipped, reporter.stage(SyncStage.DailyAggregates)?.status)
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
  fun `the import takes the token first, then uploads every page of every type`() =
    runTest {
      val reader = FakeReader(recordPages = importPages)
      val store = FakeStore(token = null)
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, uploads))
      assertEquals(allImportRequests, reader.importRequests)
      assertEquals(listOf<Record>(hr1, s1, s2, s3), uploads.records)
      assertTrue(uploads.deletionIds.isEmpty())
      assertEquals(IMPORT_TOKEN, store.token)
      assertNull("the next run refreshes the whole window", store.stamp)
      assertNull(store.savedImport)
    }

  @Test
  fun `a rate limit pauses the import, and the next run resumes at the same page`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, failAtCall = 4)
      val store = FakeStore(token = null)
      val firstUploads = Uploads()

      val paused = runImport(reader, store, firstUploads)

      assertEquals(HealthConnectSyncResult.Paused(testNow.plus(Duration.ofMinutes(2))), paused)
      assertEquals(listOf<Record>(hr1, s1), firstUploads.records)
      assertNull(store.token)
      assertEquals(listOf("StepsRecord"), store.savedImport?.remaining)
      assertEquals("p2", store.savedImport?.pageToken)

      val later = Clock.fixed(testNow.plus(Duration.ofMinutes(10)), testZone)
      val secondUploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, secondUploads, clock = later))
      assertEquals(allImportRequests, reader.importRequests)
      assertEquals(listOf<Record>(s2, s3), secondUploads.records)
      assertEquals("every read stops at the import's start", setOf(testNow), reader.readBefore.toSet())
      assertEquals(IMPORT_TOKEN, store.token)
      assertNull(store.savedImport)
      assertNull(store.currentPause)
    }

  @Test
  fun `a rate limit on the token pauses before any read`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, failAtCall = 1)
      val store = FakeStore(token = null)

      assertTrue(runImport(reader, store) is HealthConnectSyncResult.Paused)
      assertTrue(reader.importRequests.isEmpty())
      assertNull(store.savedImport)
      assertNull(store.token)
    }

  @Test
  fun `a failed upload keeps the page, and the next run reads it again`() =
    runTest {
      val failure = PostResult.HttpError(500, "Internal Server Error")
      val reader = FakeReader(recordPages = importPages)
      val store = FakeStore(token = null)

      val result = runImport(reader, store, Uploads(pageResult = failure, failFromPage = 3))

      assertEquals(HealthConnectSyncResult.UploadFailed(failure), result)
      assertEquals(listOf("StepsRecord"), store.savedImport?.remaining)
      assertEquals("p2", store.savedImport?.pageToken)
      assertNull(store.token)

      val uploads = Uploads()
      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, uploads))
      assertEquals(allImportRequests.dropLast(1) + listOf("StepsRecord p2", "StepsRecord p3"), reader.importRequests)
      assertEquals(listOf<Record>(s2, s3), uploads.records)
      assertEquals(IMPORT_TOKEN, store.token)
    }

  @Test
  fun `an import saved for other types starts over with a new token`() =
    runTest {
      val stale =
        HealthConnectImport(
          token = "old-token",
          startedAt = testNow.minus(Duration.ofDays(1)),
          types = listOf("StepsRecord"),
          remaining = listOf("StepsRecord"),
          pageToken = "p3",
        )
      val reader = FakeReader(recordPages = importPages)
      val store = FakeStore(token = null, savedImport = stale)
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, uploads))
      assertEquals(allImportRequests, reader.importRequests)
      assertEquals(setOf(testNow), reader.readBefore.toSet())
      assertEquals(listOf<Record>(hr1, s1, s2, s3), uploads.records)
      assertEquals(IMPORT_TOKEN, store.token)
    }

  @Test
  fun `a type that fails to read ends the run, and is tried once more on the next`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, failingTypes = setOf(RestingHeartRateRecord::class))
      val store = FakeStore(token = null)
      val firstUploads = Uploads()
      val reporter = DefaultSyncProgressReporter()

      val failed =
        runHealthConnectImport(
          reader = reader,
          store = store,
          grantedTypes = importTypes,
          uploadPage = firstUploads::page,
          reporter = reporter,
          clock = testClock,
        )

      assertEquals(HealthConnectSyncResult.ReadFailed("RestingHeartRateRecord"), failed)
      assertEquals(listOf("changesToken", "RestingHeartRateRecord first"), reader.importRequests)
      assertTrue(firstUploads.records.isEmpty())
      assertNull(store.token)
      assertEquals(listOf("RestingHeartRateRecord", "StepsRecord"), store.savedImport?.remaining)
      assertNull(store.savedImport?.pageToken)
      assertEquals(listOf("RestingHeartRateRecord"), store.savedImport?.failedOnce)
      assertEquals(SyncStageStatus.Failed, reporter.stage(SyncStage.HealthConnect)?.status)
      assertEquals("Couldn't read RestingHeartRateRecord; the next sync tries again", reporter.stage(SyncStage.HealthConnect)?.errorMessage)

      val secondUploads = Uploads()
      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, secondUploads))
      assertEquals(
        listOf("changesToken", "RestingHeartRateRecord first", "RestingHeartRateRecord first", "StepsRecord first", "StepsRecord p2", "StepsRecord p3"),
        reader.importRequests,
      )
      assertEquals(listOf<Record>(s1, s2, s3), secondUploads.records)
      assertEquals(IMPORT_TOKEN, store.token)
      assertNull(store.savedImport)
    }

  @Test
  fun `a type read again after failing once is imported and loses its mark`() =
    runTest {
      val store = FakeStore(token = null)
      val failing = FakeReader(recordPages = importPages, failingTypes = setOf(StepsRecord::class))

      assertEquals(HealthConnectSyncResult.ReadFailed("StepsRecord"), runImport(failing, store))
      assertEquals(listOf("StepsRecord"), store.savedImport?.failedOnce)

      val reader = FakeReader(recordPages = importPages, failAtCall = 2)
      val uploads = Uploads()

      assertTrue(runImport(reader, store, uploads) is HealthConnectSyncResult.Paused)
      assertEquals(listOf("StepsRecord first"), reader.importRequests)
      assertEquals(listOf<Record>(s1), uploads.records)
      assertEquals("p2", store.savedImport?.pageToken)
      assertEquals(emptyList<String>(), store.savedImport?.failedOnce)
    }

  @Test
  fun `a stale saved page token starts that type over from its first page`() =
    runTest {
      val startedAt = testNow.minus(Duration.ofHours(6))
      val saved =
        HealthConnectImport(
          token = "saved-token",
          startedAt = startedAt,
          types = listOf("RestingHeartRateRecord", "StepsRecord"),
          remaining = listOf("StepsRecord"),
          pageToken = "stale",
        )
      val reader = FakeReader(recordPages = importPages, stalePageTokens = setOf("stale"))
      val store = FakeStore(token = null, savedImport = saved)
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, uploads))
      assertEquals(listOf("StepsRecord stale", "StepsRecord first", "StepsRecord p2", "StepsRecord p3"), reader.importRequests)
      assertEquals(setOf(startedAt), reader.readBefore.toSet())
      assertEquals(listOf<Record>(s1, s2, s3), uploads.records)
      assertEquals("saved-token", store.token)
      assertNull(store.savedImport)
    }

  @Test
  fun `a type that fails again after starting over gets one more run, then is skipped`() =
    runTest {
      val saved =
        HealthConnectImport(
          token = "saved-token",
          startedAt = testNow,
          types = listOf("RestingHeartRateRecord", "StepsRecord"),
          remaining = listOf("StepsRecord"),
          pageToken = "stale",
        )
      val reader = FakeReader(recordPages = importPages, failingTypes = setOf(StepsRecord::class))
      val store = FakeStore(token = null, savedImport = saved)
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.ReadFailed("StepsRecord"), runImport(reader, store, uploads))
      assertEquals(listOf("StepsRecord stale", "StepsRecord first"), reader.importRequests)
      assertNull(store.token)
      assertEquals(listOf("StepsRecord"), store.savedImport?.remaining)
      assertNull(store.savedImport?.pageToken)
      assertEquals(listOf("StepsRecord"), store.savedImport?.failedOnce)

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, uploads))
      assertEquals(listOf("StepsRecord stale", "StepsRecord first", "StepsRecord first"), reader.importRequests)
      assertTrue(uploads.records.isEmpty())
      assertEquals("saved-token", store.token)
      assertNull(store.savedImport)
    }

  @Test
  fun `a type that starts over is not started over again in the same run`() =
    runTest {
      val saved =
        HealthConnectImport(
          token = "saved-token",
          startedAt = testNow,
          types = listOf("RestingHeartRateRecord", "StepsRecord"),
          remaining = listOf("StepsRecord"),
          pageToken = "stale",
        )
      val reader = FakeReader(recordPages = importPages, stalePageTokens = setOf("stale", "p2"))
      val store = FakeStore(token = null, savedImport = saved)
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.ReadFailed("StepsRecord"), runImport(reader, store, uploads))
      assertEquals(listOf("StepsRecord stale", "StepsRecord first", "StepsRecord p2"), reader.importRequests)
      assertEquals(listOf<Record>(s1), uploads.records)
      assertNull(store.token)
      assertEquals("p2", store.savedImport?.pageToken)
      assertEquals(listOf("StepsRecord"), store.savedImport?.failedOnce)
    }

  @Test
  fun `a type that failed once and fails again at its saved page and after starting over is skipped`() =
    runTest {
      val saved =
        HealthConnectImport(
          token = "saved-token",
          startedAt = testNow,
          types = listOf("RestingHeartRateRecord", "StepsRecord"),
          remaining = listOf("StepsRecord"),
          pageToken = "p2",
          failedOnce = listOf("StepsRecord"),
        )
      val reader = FakeReader(recordPages = importPages, stalePageTokens = setOf("p2"))
      val store = FakeStore(token = null, savedImport = saved)
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, uploads))
      assertEquals(listOf("StepsRecord p2", "StepsRecord first", "StepsRecord p2"), reader.importRequests)
      assertEquals(listOf<Record>(s1), uploads.records)
      assertEquals("saved-token", store.token)
      assertNull(store.savedImport)
    }

  @Test
  fun `the import does not upload own-origin records but reads on past them`() =
    runTest {
      val own = steps(testToday.atTime(9, 0), testToday.atTime(9, 5), clientRecordId = "${OUTBOUND_SYNC_CLIENT_ID_PREFIX}abc")
      val pages =
        mapOf<KClass<out Record>, Map<String?, HealthConnectRecordsPage>>(
          StepsRecord::class to mapOf(null to recordsPage(own, next = "p2"), "p2" to recordsPage(s2)),
        )
      val reader = FakeReader(recordPages = pages)
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, FakeStore(token = null), uploads))
      assertEquals(listOf("changesToken", "RestingHeartRateRecord first", "StepsRecord first", "StepsRecord p2"), reader.importRequests)
      assertEquals(1, uploads.pagesSent)
      assertEquals(listOf<Record>(s2), uploads.records)
    }

  @Test
  fun `the background run imports when there is no token, then reads the changes and the window's totals`() =
    runTest {
      val reader = FakeReader(recordPages = importPages)
      val store = FakeStore(token = null)
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, backgroundSync(reader, store, uploads))
      assertEquals(allImportRequests, reader.importRequests)
      assertEquals(listOf<Record>(hr1, s1, s2, s3), uploads.records)
      assertEquals(listOf(IMPORT_TOKEN), reader.tokensRead)
      assertEquals("t1", store.token)
      assertEquals((0L until 7L).map { testToday.minusDays(it).toString() }, uploads.aggregates.map { it.date })
      assertEquals(FullRefreshStamp(testToday, testZone.id), store.stamp)
    }

  @Test
  fun `the background run with a token does not import`() =
    runTest {
      val reader = FakeReader(recordPages = importPages)

      assertEquals(HealthConnectSyncResult.Done, backgroundSync(reader, FakeStore()))
      assertTrue(reader.importRequests.isEmpty())
      assertEquals(listOf("t0"), reader.tokensRead)
    }

  @Test
  fun `the background run does not import while paused`() =
    runTest {
      val retryAt = testNow.plus(Duration.ofMinutes(5))
      val reader = FakeReader(recordPages = importPages)
      val store = FakeStore(token = null, currentPause = HealthConnectPause(retryAt, 1))
      val reporter = DefaultSyncProgressReporter()

      assertEquals(HealthConnectSyncResult.Paused(retryAt), backgroundSync(reader, store, reporter = reporter))
      assertEquals(0, reader.calls)
      assertNull(store.savedImport)
      assertEquals(SyncStageStatus.Skipped, reporter.stage(SyncStage.DailyAggregates)?.status)
    }

  @Test
  fun `a background import that pauses skips the daily totals`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, failAtCall = 3)
      val store = FakeStore(token = null)
      val reporter = DefaultSyncProgressReporter()
      val retryAt = testNow.plus(Duration.ofMinutes(2))

      assertEquals(HealthConnectSyncResult.Paused(retryAt), backgroundSync(reader, store, reporter = reporter))
      assertTrue(reader.tokensRead.isEmpty())
      assertNull(store.token)
      assertEquals(listOf("StepsRecord"), store.savedImport?.remaining)
      assertEquals(SyncStageStatus.Skipped, reporter.stage(SyncStage.DailyAggregates)?.status)
      assertEquals(pausedMessage(retryAt, testZone), reporter.stage(SyncStage.DailyAggregates)?.message)
    }

  @Test
  fun `while an import runs, the background run reads nothing`() =
    runTest {
      val release = CompletableDeferred<Unit>()
      val store = FakeStore(token = null)
      val running = importHeldUntil(release, store)
      val reader = FakeReader(recordPages = importPages)
      val reporter = DefaultSyncProgressReporter()

      assertEquals(HealthConnectSyncResult.NoToken, backgroundSync(reader, store, reporter = reporter))
      assertEquals(0, reader.calls)
      assertEquals(SyncStageStatus.Skipped, reporter.stage(SyncStage.HealthConnect)?.status)
      assertEquals(SyncStageStatus.Skipped, reporter.stage(SyncStage.DailyAggregates)?.status)
      assertEquals("The import is already running", reporter.stage(SyncStage.DailyAggregates)?.message)

      release.complete(Unit)
      assertEquals(HealthConnectSyncResult.Done, running.await())
      assertFalse(healthConnectImportRunning())
    }

  @Test
  fun `an import started while another runs waits for it, then reads nothing`() =
    runTest {
      val release = CompletableDeferred<Unit>()
      val store = FakeStore(token = null)
      val first = importHeldUntil(release, store)
      val reader = FakeReader(recordPages = importPages)

      val second = async { runImport(reader, store) }
      yield()
      assertFalse(second.isCompleted)

      release.complete(Unit)
      assertEquals(HealthConnectSyncResult.Done, first.await())
      assertEquals(HealthConnectSyncResult.Done, second.await())
      assertEquals(0, reader.calls)
      assertEquals(IMPORT_TOKEN, store.token)
    }

  @Test
  fun `a background import whose upload fails reads no changes`() =
    runTest {
      val failure = PostResult.HttpError(500, "Internal Server Error")
      val reader = FakeReader(recordPages = importPages)
      val store = FakeStore(token = null)

      assertEquals(HealthConnectSyncResult.UploadFailed(failure), backgroundSync(reader, store, Uploads(pageResult = failure)))
      assertTrue(reader.tokensRead.isEmpty())
      assertNull(store.token)
    }

  @Test
  fun `an import overtaken by a restart starts over in the same run`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, changesTokens = listOf(IMPORT_TOKEN, SECOND_IMPORT_TOKEN))
      val store = FakeStore(token = null)
      val uploads = Uploads(during = { if (it == 1) store.restartImport() })

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, uploads))
      assertEquals(listOf("changesToken", "RestingHeartRateRecord first") + allImportRequests, reader.importRequests)
      assertEquals(listOf<Record>(hr1, hr1, s1, s2, s3), uploads.records)
      assertEquals(SECOND_IMPORT_TOKEN, store.token)
      assertEquals(listOf(SECOND_IMPORT_TOKEN), store.savedTokens)
      assertNull(store.savedImport)
      assertEquals(1, store.generation)
    }

  @Test
  fun `an import overtaken on its last page does not store its token`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, changesTokens = listOf(IMPORT_TOKEN, SECOND_IMPORT_TOKEN))
      val store = FakeStore(token = null)
      val uploads = Uploads(during = { if (it == 4) store.restartImport() })

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, uploads))
      assertEquals(allImportRequests + allImportRequests, reader.importRequests)
      assertEquals(listOf(SECOND_IMPORT_TOKEN), store.savedTokens)
      assertEquals(SECOND_IMPORT_TOKEN, store.token)
      assertNull(store.savedImport)
    }

  @Test
  fun `an incremental sync overtaken by a restart keeps no token`() =
    runTest {
      val record = steps(testToday.atTime(10, 0), testToday.atTime(10, 30))
      val reader = FakeReader(listOf(page(upsertions = listOf(record))))
      val store = FakeStore()
      val uploads = Uploads(during = { store.restartImport() })
      val reporter = DefaultSyncProgressReporter()

      assertEquals(HealthConnectSyncResult.NoToken, sync(reader, store, uploads, reporter = reporter))
      assertEquals(listOf<Record>(record), uploads.records)
      assertNull(store.loadToken())
      assertTrue(store.savedTokens.isEmpty())
      val stage = reporter.state.value.stages.getValue(SyncStage.HealthConnect)
      assertEquals(SyncStageStatus.Skipped, stage.status)
      assertEquals("History access changed; the next sync imports everything again", stage.message)
      assertEquals(SyncStageStatus.Skipped, reporter.stage(SyncStage.DailyAggregates)?.status)
    }

  @Test
  fun `restartImport moves the generation on and forgets the token and the import`() {
    val saved = HealthConnectImport(IMPORT_TOKEN, testNow, listOf("StepsRecord"), listOf("StepsRecord"), pageToken = "p2")
    val store = FakeStore(token = "t0", savedImport = saved, added = listOf("StepsRecord"), pending = "pending-token")

    store.restartImport()

    assertEquals(1, store.generation)
    assertNull(store.token)
    assertNull(store.savedImport)
    assertTrue(store.added.isEmpty())
    assertNull(store.pending)
  }

  @Test
  fun `noteGrantedTypes saves the first set it sees, sorted, and nothing else`() {
    val store = FakeStore()

    store.noteGrantedTypes(listOf("StepsRecord", "RestingHeartRateRecord"))

    assertEquals(listOf("RestingHeartRateRecord", "StepsRecord"), store.grantedNames)
    assertEquals("t0", store.token)
    assertEquals(0, store.generation)
    assertTrue(store.added.isEmpty())
  }

  @Test
  fun `noteGrantedTypes with the same set changes nothing`() {
    val store = FakeStore(grantedNames = listOf("RestingHeartRateRecord", "StepsRecord"))

    store.noteGrantedTypes(listOf("RestingHeartRateRecord", "StepsRecord"))

    assertEquals("t0", store.token)
    assertEquals(0, store.generation)
    assertTrue(store.added.isEmpty())
  }

  @Test
  fun `noteGrantedTypes keeps the token when types are only added, and notes them`() {
    val store = FakeStore(grantedNames = listOf("StepsRecord"), added = listOf("DistanceRecord"))

    store.noteGrantedTypes(listOf("RestingHeartRateRecord", "StepsRecord"))

    assertEquals("t0", store.token)
    assertEquals(0, store.generation)
    assertEquals(listOf("DistanceRecord", "RestingHeartRateRecord"), store.added)
    assertEquals(listOf("RestingHeartRateRecord", "StepsRecord"), store.grantedNames)
  }

  @Test
  fun `noteGrantedTypes restarts the import when a type is removed`() {
    val store = FakeStore(grantedNames = listOf("RestingHeartRateRecord", "StepsRecord"), added = listOf("RestingHeartRateRecord"))

    store.noteGrantedTypes(listOf("DistanceRecord", "StepsRecord"))

    assertNull(store.token)
    assertEquals(1, store.generation)
    assertTrue(store.added.isEmpty())
    assertEquals(listOf("DistanceRecord", "StepsRecord"), store.grantedNames)
  }

  @Test
  fun `noteGrantedTypes restarts the import when types are added before there is a token`() {
    val store = FakeStore(token = null, grantedNames = listOf("StepsRecord"))

    store.noteGrantedTypes(listOf("RestingHeartRateRecord", "StepsRecord"))

    assertEquals(1, store.generation)
    assertTrue(store.added.isEmpty())
  }

  @Test
  fun `with a token, the import reads only the added types and leaves its token pending`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, changesTokens = listOf(SECOND_IMPORT_TOKEN))
      val store = FakeStore(token = "t0", added = listOf("StepsRecord"))
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store, uploads))
      assertEquals(listOf("changesToken", "StepsRecord first", "StepsRecord p2", "StepsRecord p3"), reader.importRequests)
      assertEquals(listOf(importTypes), reader.tokenTypes)
      assertEquals(listOf<Record>(s1, s2, s3), uploads.records)
      assertEquals("t0", store.token)
      assertTrue(store.savedTokens.isEmpty())
      assertEquals(SECOND_IMPORT_TOKEN, store.pending)
      assertTrue(store.added.isEmpty())
      assertNull(store.savedImport)
      assertEquals(FullRefreshStamp(testToday, testZone.id), store.stamp)
    }

  @Test
  fun `with a pending token, the import of added types waits for it to take over`() =
    runTest {
      val reader = FakeReader(recordPages = importPages)
      val store = FakeStore(token = "t0", added = listOf("RestingHeartRateRecord"), pending = SECOND_IMPORT_TOKEN)

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store))
      assertEquals(0, reader.calls)
      assertEquals(listOf("RestingHeartRateRecord"), store.added)
    }

  @Test
  fun `a full import's finish clears the added types and the pending token`() =
    runTest {
      val reader = FakeReader(recordPages = importPages)
      val store = FakeStore(token = null, added = listOf("StepsRecord"), pending = "stale-pending")

      assertEquals(HealthConnectSyncResult.Done, runImport(reader, store))
      assertEquals(allImportRequests, reader.importRequests)
      assertEquals(IMPORT_TOKEN, store.token)
      assertTrue(store.added.isEmpty())
      assertNull(store.pending)
    }

  @Test
  fun `a sync drains the stored token, then the pending token takes over`() =
    runTest {
      val reader =
        FakeReader(
          listOf(
            page(nextToken = "t1", hasMore = true),
            page(nextToken = "t2"),
          ),
        )
      val store = FakeStore(pending = SECOND_IMPORT_TOKEN)

      assertEquals(HealthConnectSyncResult.Done, sync(reader, store))
      assertEquals(listOf("t0", "t1"), reader.tokensRead)
      assertEquals(listOf("t1", "t2", SECOND_IMPORT_TOKEN), store.savedTokens)
      assertEquals(SECOND_IMPORT_TOKEN, store.token)
      assertNull(store.pending)
      assertEquals("the new token refreshes the whole window", FullRefreshStamp(testToday, testZone.id), store.stamp)
      assertEquals(7, reader.daysRead.size)
    }

  @Test
  fun `an expired token forgets the pending token, the added types and the import of them`() =
    runTest {
      val saved = HealthConnectImport(IMPORT_TOKEN, testNow, listOf("RestingHeartRateRecord", "StepsRecord"), listOf("StepsRecord"), pageToken = "p2")
      val store = FakeStore(added = listOf("StepsRecord"), pending = SECOND_IMPORT_TOKEN, savedImport = saved)

      assertEquals(HealthConnectSyncResult.TokenExpired, sync(FakeReader(listOf(page(nextToken = "", tokenExpired = true))), store))
      assertNull(store.token)
      assertNull(store.pending)
      assertTrue(store.added.isEmpty())
      assertNull(store.savedImport)
    }

  @Test
  fun `the background run with added types imports them, then syncs and hands over to the new token`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, changesTokens = listOf(SECOND_IMPORT_TOKEN))
      val store = FakeStore(token = "t0", added = listOf("StepsRecord"))
      val uploads = Uploads()

      assertEquals(HealthConnectSyncResult.Done, backgroundSync(reader, store, uploads))
      assertEquals(listOf("changesToken", "StepsRecord first", "StepsRecord p2", "StepsRecord p3"), reader.importRequests)
      assertEquals(listOf<Record>(s1, s2, s3), uploads.records)
      assertEquals(listOf("t0"), reader.tokensRead)
      assertEquals(SECOND_IMPORT_TOKEN, store.token)
      assertNull(store.pending)
      assertTrue(store.added.isEmpty())
    }

  @Test
  fun `the background run syncs the stored token when the import of added types fails to read`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, failingTypes = setOf(StepsRecord::class))
      val store = FakeStore(token = "t0", added = listOf("StepsRecord"))

      assertEquals(HealthConnectSyncResult.Done, backgroundSync(reader, store))
      assertEquals(listOf("changesToken", "StepsRecord first"), reader.importRequests)
      assertEquals(listOf("t0"), reader.tokensRead)
      assertEquals("t1", store.token)
      assertNull(store.pending)
      assertEquals(listOf("StepsRecord"), store.added)
      assertEquals(listOf("StepsRecord"), store.savedImport?.failedOnce)
    }

  @Test
  fun `a sync after an added type fails to import ends Done without the import's error`() =
    runTest {
      val reader = FakeReader(recordPages = importPages, failingTypes = setOf(StepsRecord::class))
      val store = FakeStore(token = "t0", added = listOf("StepsRecord"))
      val reporter = DefaultSyncProgressReporter()

      assertEquals(HealthConnectSyncResult.Done, backgroundSync(reader, store, reporter = reporter))
      assertEquals(listOf("StepsRecord"), store.savedImport?.failedOnce)
      val stage = reporter.stage(SyncStage.HealthConnect)
      assertEquals(SyncStageStatus.Done, stage?.status)
      assertNull(stage?.errorMessage)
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

  @Test
  fun `requests counted from several threads at once are all counted`() {
    val store = FakeStore()

    (1..8)
      .map { i -> thread { repeat(500) { store.countRequest(testToday, background = i % 2 == 0) } } }
      .forEach { it.join() }

    assertEquals(HealthConnectRequestCount(testToday, foreground = 2000, background = 2000), store.count)
  }
}
