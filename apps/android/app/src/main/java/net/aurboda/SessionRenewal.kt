package net.aurboda

import android.content.Context
import android.util.Log
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.ktor.client.HttpClient
import io.ktor.client.call.body
import io.ktor.client.request.header
import io.ktor.client.request.post
import io.ktor.http.HttpHeaders
import io.ktor.http.isSuccess
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import net.aurboda.api.models.SessionTokenResponse
import java.util.concurrent.TimeUnit

private const val TAG = "SessionRenewal"

/** As often as the web app (`RENEW_AFTER_MS` in apps/web/src/state/session-renewal.ts); a renewed token lasts 30 days. */
const val RENEW_SESSION_AFTER_MILLIS = 24 * 60 * 60_000L

/** A time in the future is a clock that was set back since: due, or it could stay undue past the 30 days. */
fun isSessionRenewalDue(renewedAt: Long?, now: Long): Boolean =
  renewedAt == null || renewedAt > now || now - renewedAt >= RENEW_SESSION_AFTER_MILLIS

/** A renewed token for [authToken]; null when the server could not be asked, refused it or is too old to renew. */
suspend fun requestSessionRenewal(httpClient: HttpClient, apiUrl: String, authToken: String): String? =
  try {
    val response = httpClient.post("$apiUrl/auth/session/renew") {
      header(HttpHeaders.Authorization, "Bearer $authToken")
    }
    if (response.status.isSuccess()) {
      response.body<SessionTokenResponse>().token
    } else {
      Log.w(TAG, "Session renewal answered ${response.status}")
      null
    }
  } catch (e: CancellationException) {
    throw e
  } catch (e: Exception) {
    Log.w(TAG, "Session renewal failed: ${e.message}")
    null
  }

/**
 * Renews the stored session token once it is a day old; true when a new one was stored. The old one
 * keeps working, so requests under way with it are not refused and a failure leaves it in place.
 */
suspend fun renewSession(
  stored: () -> CredentialsManager.Credentials?,
  replace: (expected: CredentialsManager.Credentials, token: String, renewedAt: Long) -> Boolean,
  request: suspend (CredentialsManager.Credentials) -> String?,
  now: () -> Long = System::currentTimeMillis,
): Boolean {
  val credentials = stored() ?: return false
  val at = now()
  if (!isSessionRenewalDue(credentials.tokenRenewedAt, at)) return false
  val token = request(credentials) ?: return false
  return replace(credentials, token, at)
}

suspend fun renewStoredSession(context: Context, httpClient: HttpClient): Boolean =
  withContext(Dispatchers.IO) {
    renewSession(
      stored = { CredentialsManager.getCredentials(context) },
      replace = { expected, token, renewedAt -> CredentialsManager.replaceToken(context, expected, token, renewedAt) },
      request = { requestSessionRenewal(httpClient, it.apiUrl, it.authToken) },
    )
  }

/**
 * Keeps the session alive while the phone is on. Its own work rather than a step of [SyncWorker]:
 * background sync can be off while the widgets, the notifications or the phone sensors still use the token.
 */
class SessionRenewalWorker(
  context: Context,
  params: WorkerParameters,
) : CoroutineWorker(context, params) {
  override suspend fun doWork(): Result {
    val httpClient = syncHttpClient(onTokenRefused = { forgetRefusedToken(applicationContext, it, notify = true) })
    try {
      renewStoredSession(applicationContext, httpClient)
    } finally {
      httpClient.close()
    }
    return Result.success()
  }

  companion object {
    const val WORK_NAME = "session_renewal"

    /** From the signed-in main screen, which is where the first renewal happens. */
    fun schedule(context: Context) {
      val request = PeriodicWorkRequestBuilder<SessionRenewalWorker>(1, TimeUnit.DAYS)
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .build()
      WorkManager.getInstance(context)
        .enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.KEEP, request)
    }
  }
}
