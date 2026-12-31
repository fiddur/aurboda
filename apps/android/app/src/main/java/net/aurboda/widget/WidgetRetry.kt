package net.aurboda.widget

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.ktor.client.HttpClient
import io.ktor.client.request.get
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.JsonObject
import net.aurboda.CredentialsManager
import net.aurboda.appJson
import net.aurboda.syncHttpClient
import java.util.concurrent.TimeUnit

private const val TAG = "WidgetRetry"
private const val FIRST_DELAY_SECONDS = 30L

/** The last of these comes an hour after the first: 30 s, doubled seven times. */
private const val MAX_ATTEMPTS = 8

private const val KEY_REACHED_AT = "reached_at"
private const val JUST_NOW_MILLIS = 5L * 60 * 1000
private const val DELAY_AFTER_REACHED_SECONDS = 15L * 60

private fun retryPrefs(context: Context): SharedPreferences = context.getSharedPreferences("widget_retry", Context.MODE_PRIVATE)

/**
 * How long until the server is asked again. Longer when a retry has just reached it and a widget's load failed all
 * the same: one request that keeps failing on a server that answers would otherwise have every widget load each minute.
 */
internal fun retryDelaySeconds(reachedAt: Long, now: Long): Long =
    if (now - reachedAt in 0 until JUST_NOW_MILLIS) DELAY_AFTER_REACHED_SECONDS else FIRST_DELAY_SECONDS

private suspend fun isServerReachable(httpClient: HttpClient, apiUrl: String): Boolean =
    try {
        val response = httpClient.get("$apiUrl/status")
        // The sign-in page of a public Wi-Fi answers 200 too.
        response.status == HttpStatusCode.OK && appJson.parseToJsonElement(response.bodyAsText()) is JsonObject
    } catch (e: CancellationException) {
        throw e
    } catch (e: Exception) {
        Log.d(TAG, "The server is not reachable: ${e.message}")
        false
    }

/**
 * Has the data widgets load again once the server can be reached, after a load that could not reach it. Asks for the light
 * `/status`, since a network that is connected may still have no route to the server.
 */
class WidgetRetryWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = retry()

    internal suspend fun retry(newClient: () -> HttpClient = { syncHttpClient() }): Result {
        if (!hasDataWidgets(applicationContext)) return Result.success()
        val credentials = CredentialsManager.getCredentials(applicationContext) ?: return Result.success()
        val httpClient = newClient()
        val reachable =
            try {
                isServerReachable(httpClient, credentials.apiUrl)
            } finally {
                httpClient.close()
            }
        if (!reachable) return if (runAttemptCount + 1 < MAX_ATTEMPTS) Result.retry() else Result.failure()
        retryPrefs(applicationContext).edit().putLong(KEY_REACHED_AT, System.currentTimeMillis()).apply()
        refreshDataWidgets(applicationContext)
        return Result.success()
    }

    companion object {
        const val WORK_NAME = "widget_retry"

        /**
         * One that waits stays as it is. It ends by itself after [MAX_ATTEMPTS], so its backoff never outgrows the hourly
         * refresh, whose failure then starts a new one.
         */
        fun enqueue(context: Context) {
            val delay = retryDelaySeconds(retryPrefs(context).getLong(KEY_REACHED_AT, 0), System.currentTimeMillis())
            val request =
                OneTimeWorkRequestBuilder<WidgetRetryWorker>()
                    .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                    .setInitialDelay(delay, TimeUnit.SECONDS)
                    .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, FIRST_DELAY_SECONDS, TimeUnit.SECONDS)
                    .build()
            WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.KEEP, request)
        }
    }
}
