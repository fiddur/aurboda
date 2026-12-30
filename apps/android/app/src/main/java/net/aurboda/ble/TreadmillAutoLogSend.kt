package net.aurboda.ble

import android.content.Context
import io.ktor.client.HttpClient
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import net.aurboda.AccountName
import net.aurboda.CredentialsManager
import net.aurboda.DataResult
import net.aurboda.PendingActivityOutcome
import net.aurboda.PendingActivityPayload
import net.aurboda.PendingEntry
import net.aurboda.PendingPayload
import net.aurboda.addPendingEntry
import net.aurboda.getCachedActivityTypes
import net.aurboda.markPendingEntryFailed
import net.aurboda.postActivity
import net.aurboda.releasePendingEntry
import net.aurboda.removePendingEntry
import net.aurboda.sendPendingActivity
import java.time.Instant

/**
 * Queued with the claim held: the caller sends it with [sendQueuedTreadmillActivity], which releases it.
 * Without an [account] it is the last account's.
 */
fun queueTreadmillActivity(
  context: Context,
  payload: PendingActivityPayload,
  account: AccountName?,
): PendingEntry {
  val entry =
    PendingEntry(
      data = PendingPayload.Activity(payload),
      created_at = Instant.now().toString(),
      account = account ?: CredentialsManager.lastAccount(context),
    )
  addPendingEntry(context, entry, claim = true)
  return entry
}

suspend fun sendQueuedTreadmillActivity(
  context: Context,
  httpClient: HttpClient,
  entry: PendingEntry,
  credentials: (Context) -> CredentialsManager.Credentials? = CredentialsManager::getCredentials,
) {
  try {
    withContext(Dispatchers.IO) {
      credentials(context)?.takeIf { it.account == entry.account }?.let { sendClaimedActivity(context, httpClient, entry, it) }
    }
  } finally {
    releasePendingEntry(entry.id)
  }
}

private suspend fun sendClaimedActivity(
  context: Context,
  httpClient: HttpClient,
  entry: PendingEntry,
  credentials: CredentialsManager.Credentials,
) {
  val payload = (entry.data as? PendingPayload.Activity)?.payload ?: return
  val outcome =
    sendPendingActivity(
      id = entry.id,
      payload = payload,
      types = getCachedActivityTypes(context),
      sendActivity = { body -> postActivity(httpClient, credentials.apiUrl, credentials.authToken, body) },
      sendComment = { _, _ -> DataResult.Success(Unit) },
      saveActivityId = {},
    )
  when (outcome) {
    is PendingActivityOutcome.ActivityFailed -> {
      // postActivity returns a cancellation as an error too, and that says nothing about the entry.
      currentCoroutineContext().ensureActive()
      markPendingEntryFailed(context, entry.id, outcome.error.message, outcome.error.statusCode)
    }
    PendingActivityOutcome.Sent, is PendingActivityOutcome.CommentFailed -> removePendingEntry(context, entry.id)
  }
}
