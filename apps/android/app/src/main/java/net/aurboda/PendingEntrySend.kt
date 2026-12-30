package net.aurboda

import android.content.Context
import android.util.Log
import io.ktor.client.HttpClient
import net.aurboda.api.models.AddMetricBody

private const val TAG = "PendingEntrySend"

const val BEING_SENT_NOTICE = "Being sent, try again in a moment"
const val SENT_BEFORE_EDIT_NOTICE = "Already sent, with its old time"

/** All of them send for [account], and only its entries. */
class PendingEntrySenders(
  val account: AccountName,
  val sendActivity: suspend (AddActivityBody) -> DataResult<AddActivityResponse>,
  val sendComment: suspend (activityId: String, content: String) -> DataResult<Unit>,
  val sendMetric: suspend (AddMetricBody) -> DataResult<*>,
)

fun pendingEntrySenders(httpClient: HttpClient, credentials: CredentialsManager.Credentials): PendingEntrySenders =
  PendingEntrySenders(
    account = credentials.account,
    sendActivity = { body -> postActivity(httpClient, credentials.apiUrl, credentials.authToken, body) },
    sendComment = { activityId, content ->
      postEntityComment(httpClient, credentials.apiUrl, credentials.authToken, "activity", activityId, content)
    },
    sendMetric = { body -> postMetric(httpClient, credentials.apiUrl, credentials.authToken, body) },
  )

/** [created]: the activity exists now, also when its comment is what failed. */
data class PendingEntryAttempt(
  val payload: PendingPayload,
  val created: Boolean,
  val error: DataResult.Error?,
)

/**
 * Sends a queued entry, then removes it or, when [countsAsFailure], marks it failed. Null, with
 * nothing sent, when another sender holds it, when it is gone, or when it is another account's or
 * [wanted] turns it down as it is once claimed.
 */
suspend fun sendAndSettlePendingEntry(
  context: Context,
  id: String,
  types: List<ActivityTypeDefinition>,
  senders: PendingEntrySenders,
  wanted: (PendingEntry) -> Boolean = { true },
  countsAsFailure: (DataResult.Error) -> Boolean = { true },
): PendingEntryAttempt? =
  sendingPendingEntry(context, id) { entry ->
    if (entry.account != senders.account || !wanted(entry)) return@sendingPendingEntry null
    val attempt = sendPendingEntry(context, entry, types, senders)
    when {
      attempt.error == null -> {
        removePendingEntry(context, id)
        Log.d(TAG, "Pending entry $id sent")
      }
      countsAsFailure(attempt.error) -> markPendingEntryFailed(context, id, attempt.error.message, attempt.error.statusCode)
      else -> Log.i(TAG, "Pending entry $id kept: ${attempt.error.message}")
    }
    attempt
  }

private suspend fun sendPendingEntry(
  context: Context,
  entry: PendingEntry,
  types: List<ActivityTypeDefinition>,
  senders: PendingEntrySenders,
): PendingEntryAttempt =
  when (val data = entry.data) {
    is PendingPayload.Activity -> {
      val outcome = sendPendingActivity(
        id = entry.id,
        payload = data.payload,
        types = types,
        sendActivity = senders.sendActivity,
        sendComment = senders.sendComment,
        saveActivityId = { activityId -> recordCreatedActivity(context, entry.id, activityId) },
      )
      val error = when (outcome) {
        PendingActivityOutcome.Sent -> null
        is PendingActivityOutcome.ActivityFailed -> outcome.error
        is PendingActivityOutcome.CommentFailed -> outcome.error
      }
      PendingEntryAttempt(data, created = outcome.activityCreated(), error = error)
    }
    is PendingPayload.Metric -> {
      val body = AddMetricBody(
        metric = data.payload.metric,
        value = data.payload.value,
        time = data.payload.time,
        unit = data.payload.unit,
      )
      PendingEntryAttempt(data, created = false, error = senders.sendMetric(body) as? DataResult.Error)
    }
  }

/** What the pending list says of a Retry that sent nothing, with the [entry] as it is queued now; null when it is gone. */
fun skippedRetryNotice(entry: PendingEntry?): String? = entry?.let { BEING_SENT_NOTICE }

/** What the pending list says of an edit that was not applied, with the [entry] as it is queued now. */
fun skippedEditNotice(entry: PendingEntry?): String =
  if (entry == null || entry.hasCreatedActivity()) SENT_BEFORE_EDIT_NOTICE else BEING_SENT_NOTICE

/** The [notice] still true once the queue went from [before] to [now]: a new entry must not look like the one it is about. */
fun noticeAfterQueueChange(notice: String?, before: List<PendingEntry>, now: List<PendingEntry>): String? {
  val known = before.map { it.id }.toSet()
  return notice.takeIf { it == SENT_BEFORE_EDIT_NOTICE && now.all { entry -> entry.id in known } }
}
