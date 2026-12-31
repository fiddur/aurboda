package net.aurboda

import kotlinx.coroutines.test.runTest
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class PendingActivitySendTest {
  private val entryId = "0b7e2f0e-5d0c-4a55-9a53-1f6f3c1f7d11"

  private val payload = PendingActivityPayload(
    activity_type = "walk",
    start_time = "2026-11-01T08:00:00Z",
    people = listOf("p1"),
  )

  private val created = DataResult.Success(
    AddActivityResponse(
      success = true,
      data = AddedActivity(id = "a1", activityType = "walk", startTime = "2026-11-01T08:00:00Z"),
    ),
  )

  private class Calls {
    val activities = mutableListOf<AddActivityBody>()
    val comments = mutableListOf<Pair<String, String>>()
    val saved = mutableListOf<String>()
  }

  private suspend fun send(
    payload: PendingActivityPayload,
    calls: Calls,
    activityResult: DataResult<AddActivityResponse> = created,
    commentResult: DataResult<Unit> = DataResult.Success(Unit),
  ): PendingActivityOutcome =
    sendPendingActivity(
      id = entryId,
      payload = payload,
      types = emptyList(),
      sendActivity = { body ->
        calls.activities += body
        activityResult
      },
      sendComment = { activityId, content ->
        calls.comments += activityId to content
        commentResult
      },
      saveActivityId = { calls.saved += it },
    )

  @Test
  fun `an activity without a comment is posted once with its people`() = runTest {
    val calls = Calls()
    assertEquals(PendingActivityOutcome.Sent, send(payload, calls))
    assertEquals(listOf(listOf("p1")), calls.activities.map { it.people })
    assertEquals(emptyList<Pair<String, String>>(), calls.comments)
    assertEquals(emptyList<String>(), calls.saved)
  }

  @Test
  fun `an activity is created with its entry's id, the same one when it is sent again`() = runTest {
    val calls = Calls()
    send(payload, calls, activityResult = DataResult.Error("timeout"))
    send(payload, calls)
    assertEquals(listOf(entryId, entryId), calls.activities.map { it.id })
  }

  @Test
  fun `only an entry id the server takes is sent`() {
    assertEquals(entryId, payload.toAddActivityBody(emptyList(), entryId).id)
    assertNull(payload.toAddActivityBody(emptyList(), "e1").id)
    assertNull(clientActivityId(""))
    assertNull(clientActivityId("1-1-1-1-1"))
    assertNull(clientActivityId("not-a-uuid-but-thirty-six-characters"))
  }

  @Test
  fun `an activity with a comment posts the comment on the created activity`() = runTest {
    val calls = Calls()
    assertEquals(PendingActivityOutcome.Sent, send(payload.copy(comment = " Nice walk "), calls))
    assertEquals(1, calls.activities.size)
    assertEquals(listOf("a1" to "Nice walk"), calls.comments)
    assertEquals(listOf("a1"), calls.saved)
  }

  @Test
  fun `a failed comment is retried alone, never with a second activity`() = runTest {
    val calls = Calls()
    val failure = DataResult.Error("Server returned 500", 500)
    val first = send(payload.copy(comment = "Nice walk"), calls, commentResult = failure)
    assertEquals(PendingActivityOutcome.CommentFailed(failure), first)
    assertEquals(listOf("a1"), calls.saved)

    val retried = payload.copy(comment = "Nice walk", created_activity_id = calls.saved.single())
    assertEquals(PendingActivityOutcome.Sent, send(retried, calls))
    assertEquals(1, calls.activities.size)
    assertEquals(listOf("a1" to "Nice walk", "a1" to "Nice walk"), calls.comments)
    assertEquals(listOf("a1"), calls.saved)
  }

  @Test
  fun `a failed activity posts no comment`() = runTest {
    val calls = Calls()
    val failure = DataResult.Error("Server returned 400", 400)
    val outcome = send(payload.copy(comment = "Nice walk"), calls, activityResult = failure)
    assertEquals(PendingActivityOutcome.ActivityFailed(failure), outcome)
    assertEquals(emptyList<Pair<String, String>>(), calls.comments)
    assertEquals(emptyList<String>(), calls.saved)
  }

  @Test
  fun `a comment for an activity the server did not name is refused, not posted`() = runTest {
    val calls = Calls()
    val unnamed = DataResult.Success(AddActivityResponse(success = true))
    val outcome = send(payload.copy(comment = "Nice walk"), calls, activityResult = unnamed)
    assertEquals(PendingActivityOutcome.CommentFailed(DataResult.Error(ACTIVITY_ID_MISSING_MESSAGE, 422)), outcome)
    assertEquals(1, calls.activities.size)
    assertEquals(emptyList<Pair<String, String>>(), calls.comments)
    assertEquals(emptyList<String>(), calls.saved)
  }

  @Test
  fun `an activity the server did not name is sent when it has no comment`() = runTest {
    val calls = Calls()
    val unnamed = DataResult.Success(AddActivityResponse(success = true))
    assertEquals(PendingActivityOutcome.Sent, send(payload, calls, activityResult = unnamed))
    assertEquals(emptyList<String>(), calls.saved)
  }

  @Test
  fun `a stored entry gets the created activity's id`() {
    val entry = PendingEntry(id = "e1", data = PendingPayload.Activity(payload), created_at = "2026-11-01T08:00:00Z", account = null)
    val updated = entry.withCreatedActivityId("a1")
    assertEquals("a1", (updated.data as PendingPayload.Activity).payload.created_activity_id)
  }
}
