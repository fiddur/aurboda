package net.aurboda

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import net.aurboda.api.models.AddMetricBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class PendingEntrySendTest {
  private lateinit var context: Context
  private val activities = mutableListOf<AddActivityBody>()
  private val comments = mutableListOf<Pair<String, String>>()
  private val metrics = mutableListOf<AddMetricBody>()

  private val created = DataResult.Success(
    AddActivityResponse(
      success = true,
      data = AddedActivity(id = "a1", activityType = "walk", startTime = "2026-11-01T08:00:00Z"),
    ),
  )

  @Before
  fun setUp() {
    context = ApplicationProvider.getApplicationContext()
  }

  private fun senders(
    activity: suspend () -> DataResult<AddActivityResponse> = { created },
    comment: DataResult<Unit> = DataResult.Success(Unit),
    metric: DataResult<Unit> = DataResult.Success(Unit),
  ) = PendingEntrySenders(
    account = alice.account,
    sendActivity = { body ->
      activities += body
      activity()
    },
    sendComment = { activityId, content ->
      comments += activityId to content
      comment
    },
    sendMetric = { body ->
      metrics += body
      metric
    },
  )

  private fun activityEntry(id: String, comment: String? = null) = PendingEntry(
    id = id,
    data = PendingPayload.Activity(
      PendingActivityPayload(activity_type = "walk", start_time = "2026-11-01T08:00:00Z", comment = comment),
    ),
    created_at = "2026-11-01T08:00:00Z",
    account = alice.account,
  )

  private fun metricEntry(id: String) = PendingEntry(
    id = id,
    data = PendingPayload.Metric(
      PendingMetricPayload(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z", unit = "kg"),
    ),
    created_at = "2026-11-01T08:00:00Z",
    account = alice.account,
  )

  private suspend fun send(
    id: String,
    senders: PendingEntrySenders = senders(),
    wanted: (PendingEntry) -> Boolean = { true },
    countsAsFailure: (DataResult.Error) -> Boolean = { true },
  ) = sendAndSettlePendingEntry(context, id, emptyList(), senders, wanted, countsAsFailure)

  @Test
  fun `a sent activity and a sent metric leave the queue`() = runTest {
    val activity = activityEntry("s1", comment = "Nice walk")
    val metric = metricEntry("s2")
    addPendingEntry(context, activity)
    addPendingEntry(context, metric)

    assertEquals(PendingEntryAttempt(activity.data, created = true, error = null), send("s1"))
    assertEquals(PendingEntryAttempt(metric.data, created = false, error = null), send("s2"))

    assertEquals(emptyList<PendingEntry>(), getPendingEntries(context))
    assertEquals(listOf("a1" to "Nice walk"), comments)
    assertEquals(
      listOf(AddMetricBody(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z", unit = "kg")),
      metrics,
    )
  }

  @Test
  fun `an entry another sender holds is skipped, unsent and unchanged`() = runTest {
    val entry = activityEntry("s3")
    addPendingEntry(context, entry)
    val answer = CompletableDeferred<DataResult<AddActivityResponse>>()
    val first = async { send("s3", senders(activity = { answer.await() })) }
    runCurrent()

    assertNull(send("s3"))
    assertEquals(1, activities.size)
    assertEquals(listOf(entry), getPendingEntries(context))

    answer.complete(created)
    assertEquals(true, first.await()?.created)
    assertEquals(1, activities.size)
    assertEquals(emptyList<PendingEntry>(), getPendingEntries(context))
  }

  @Test
  fun `the entry is sent as it is queued once claimed`() = runTest {
    addPendingEntry(context, activityEntry("s4", comment = "Nice walk"))
    recordCreatedActivity(context, "s4", "a9")

    send("s4")

    assertEquals(emptyList<AddActivityBody>(), activities)
    assertEquals(listOf("a9" to "Nice walk"), comments)
  }

  @Test
  fun `an entry that is gone, or not wanted as it is now, is not sent`() = runTest {
    assertNull(send("missing"))

    addPendingEntry(context, activityEntry("s5"))
    markPendingEntryFailed(context, "s5", "Unknown type", 400)
    assertNull(send("s5", wanted = { !it.refused }))
    assertEquals(emptyList<AddActivityBody>(), activities)

    assertEquals(null, send("s5")?.error)
    assertEquals(1, activities.size)
  }

  @Test
  fun `a failure is recorded on the entry, unless it says nothing about it`() = runTest {
    val offline = DataResult.Error("offline")
    val readOnly = DataResult.Error("The plan has ended", 402)
    addPendingEntry(context, metricEntry("s6"))

    assertEquals(offline, send("s6", senders(metric = offline))?.error)
    assertEquals(metricEntry("s6").copy(fail_count = 1, last_error = "offline"), getPendingEntries(context).single())

    assertEquals(readOnly, send("s6", senders(metric = readOnly), countsAsFailure = { it != readOnly })?.error)
    assertEquals(1, getPendingEntries(context).single().fail_count)
  }

  @Test
  fun `a failed comment keeps the entry with its activity`() = runTest {
    val failure = DataResult.Error("Server returned 500", 500)
    addPendingEntry(context, activityEntry("s7", comment = "Nice walk"))

    val attempt = send("s7", senders(comment = failure))

    assertEquals(true, attempt?.created)
    assertEquals(failure, attempt?.error)
    val kept = getPendingEntries(context).single()
    assertEquals("a1", (kept.data as PendingPayload.Activity).payload.created_activity_id)
    assertEquals(1, kept.fail_count)
  }

  @Test
  fun `what the list says of a skipped Retry or edit`() {
    val entry = activityEntry("s8", comment = "Nice walk")
    assertEquals(BEING_SENT_NOTICE, skippedRetryNotice(entry))
    assertNull(skippedRetryNotice(null))

    assertEquals(BEING_SENT_NOTICE, skippedEditNotice(entry))
    assertEquals(SENT_BEFORE_EDIT_NOTICE, skippedEditNotice(entry.withCreatedActivityId("a1")))
    assertEquals(SENT_BEFORE_EDIT_NOTICE, skippedEditNotice(null))
  }

  @Test
  fun `a notice goes away once the queue changes, that of a sent entry only for a new one`() {
    val first = metricEntry("first")
    val second = metricEntry("second")

    assertNull(noticeAfterQueueChange(BEING_SENT_NOTICE, listOf(first), listOf(first)))
    assertEquals(
      SENT_BEFORE_EDIT_NOTICE,
      noticeAfterQueueChange(SENT_BEFORE_EDIT_NOTICE, listOf(first, second), listOf(second)),
    )
    assertNull(noticeAfterQueueChange(SENT_BEFORE_EDIT_NOTICE, emptyList(), listOf(second)))
    assertNull(noticeAfterQueueChange(null, listOf(first), emptyList()))
  }
}
