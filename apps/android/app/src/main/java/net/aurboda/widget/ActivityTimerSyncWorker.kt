package net.aurboda.widget

import android.content.Context
import android.util.Log
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import io.ktor.client.HttpClient
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import net.aurboda.AccountName
import net.aurboda.AddActivityBody
import net.aurboda.CredentialsManager
import net.aurboda.DataResult
import net.aurboda.TimerActivity
import net.aurboda.TimerStartBody
import net.aurboda.TimerStopBody
import net.aurboda.deleteActivityById
import net.aurboda.fetchActivitiesInRange
import net.aurboda.fetchRunningActivities
import net.aurboda.forgetRefusedToken
import net.aurboda.getCachedActivityTypes
import net.aurboda.postActivity
import net.aurboda.refillActivityTypes
import net.aurboda.startTimerActivity
import net.aurboda.stopTimerActivity
import net.aurboda.syncHttpClient
import java.time.ZoneId
import java.util.concurrent.TimeUnit

private const val TAG = "ActivityTimerSync"

/**
 * Brings the timer records to the server ([syncTimers]), then compares with the server's running activities
 * and refreshes today's and yesterday's totals, and re-renders the widgets and notifications. Every request is
 * idempotent, so a new tap replaces a run that is waiting or backing off.
 */
class ActivityTimerSyncWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val retry = runActivityTimerSync(applicationContext, reconcile = true)
        renderActivityTimers(applicationContext)
        // An immediate run must not push back a held run already waiting.
        val policy =
            if (inputData.getBoolean(KEY_HELD, false)) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.KEEP
        nextHeldStart(ActivityTimerStore.records(applicationContext), System.currentTimeMillis())?.let {
            enqueueAt(applicationContext, it, policy)
        }
        return if (retry) Result.retry() else Result.success()
    }

    companion object {
        private const val WORK_NAME = "activity_timer_sync"
        private const val HELD_WORK_NAME = "activity_timer_sync_held"
        private const val HELD_MARGIN_MILLIS = 500L
        private const val KEY_HELD = "held"

        fun enqueue(context: Context) {
            WorkManager
                .getInstance(context)
                .enqueueUniqueWork(WORK_NAME, ExistingWorkPolicy.REPLACE, request(0, held = false))
        }

        /**
         * A sync once [atMillis] has passed: the start sound of a run held in its count-in. Its own unique work, so
         * an immediate [enqueue] does not replace it.
         */
        fun enqueueAt(
            context: Context,
            atMillis: Long,
            policy: ExistingWorkPolicy = ExistingWorkPolicy.REPLACE,
        ) {
            val delay = (atMillis - System.currentTimeMillis()).coerceAtLeast(0) + HELD_MARGIN_MILLIS
            WorkManager.getInstance(context).enqueueUniqueWork(HELD_WORK_NAME, policy, request(delay, held = true))
        }

        private fun request(delayMillis: Long, held: Boolean) =
            OneTimeWorkRequestBuilder<ActivityTimerSyncWorker>()
                .setInputData(workDataOf(KEY_HELD to held))
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
                .setInitialDelay(delayMillis, TimeUnit.MILLISECONDS)
                .build()
    }
}

/** Re-renders the timer widgets once a single-tap log can no longer be undone, so its Undo goes away. */
class ActivityTimerRenderWorker(
    context: Context,
    params: WorkerParameters,
) : Worker(context, params) {
    override fun doWork(): Result {
        renderActivityTimers(applicationContext)
        return Result.success()
    }

    companion object {
        fun scheduleUndoExpiry(context: Context, widgetId: Int) {
            val request =
                OneTimeWorkRequestBuilder<ActivityTimerRenderWorker>()
                    .setInitialDelay(TIMER_UNDO_MILLIS + 2_000, TimeUnit.MILLISECONDS)
                    .build()
            WorkManager.getInstance(context).enqueueUniqueWork("activity_timer_undo_$widgetId", ExistingWorkPolicy.REPLACE, request)
        }
    }
}

/**
 * One sync of the signed-in account's timer records, storing each step as it happens; with [reconcile], also the
 * running list and the totals, best-effort. True when a transient failure wants a retry. Without credentials it does nothing.
 */
suspend fun runActivityTimerSync(
    context: Context,
    reconcile: Boolean,
    newClient: () -> HttpClient = { syncHttpClient(onTokenRefused = { forgetRefusedToken(context, it, notify = true) }) },
): Boolean {
    val credentials = CredentialsManager.getCredentials(context) ?: return false
    val account = credentials.account
    // Already so, unless the app was killed in the middle of a sign-in, so the sync does not depend on it.
    try {
        CredentialsManager.whileSignedInTo(context, credentials) { ActivityTimerStore.showAccount(context, account) }
    } catch (e: Exception) {
        Log.w(TAG, "Checking whose timers are shown failed", e)
    }
    val httpClient = newClient()
    try {
        refillActivityTypes(context, httpClient, credentials)
        val api = timerApiOf(context, httpClient, credentials)
        val result =
            syncTimers(ActivityTimerStore.recordsOf(context, account), api, System.currentTimeMillis()) {
                ActivityTimerStore.applySyncStep(context, account, it)
            }
        result.stop?.let {
            Log.w(TAG, "Timer sync stopped: ${it.message}")
            return false
        }
        if (result.retry) return true
        if (reconcile) {
            try {
                reconcileWithServer(context, account, api)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "Comparing timers with the server failed: ${e.message}")
            }
        }
        return false
    } finally {
        httpClient.close()
    }
}

private suspend fun reconcileWithServer(context: Context, account: AccountName, api: TimerApi) {
    val configs = timerWidgetIds(context).mapNotNull { ActivityTimerStore.configOf(context, account, it) }
    val startedBefore = startedTimerIds(ActivityTimerStore.recordsOf(context, account))
    when (val running = api.running()) {
        is DataResult.Success ->
            ActivityTimerStore.applyReconcile(context, account) { records, lasts ->
                reconcileTimers(records, lasts.values, configs, running.data, startedBefore)
            }
        is DataResult.Error -> Log.w(TAG, "Running activities: ${running.message}")
    }
    val types = configs.flatMap { it.activity_types }.distinct()
    if (types.isEmpty()) return
    val now = System.currentTimeMillis()
    val zone = ZoneId.systemDefault()
    when (val range = api.activitiesInRange(timerIso(timerTotalsWindowStart(zone, now)), timerIso(now), types)) {
        is DataResult.Success -> ActivityTimerStore.saveTotals(context, account, sumTimerTotals(timerSpans(range.data), zone, now))
        is DataResult.Error -> Log.w(TAG, "Timer totals: ${range.message}")
    }
}

private fun timerApiOf(context: Context, httpClient: HttpClient, credentials: CredentialsManager.Credentials): TimerApi {
    val apiUrl = credentials.apiUrl
    val token = credentials.authToken
    return TimerApi(
        start = { id, type, start, timerId -> startTimerActivity(httpClient, apiUrl, token, TimerStartBody(id, type, start, timerId)) },
        create = { id, type, start, end, timerId ->
            val data = timerCreateData(timerId, typeTimer(getCachedActivityTypes(context), type, timerId))
            val result = postActivity(httpClient, apiUrl, token, AddActivityBody(activityType = type, startTime = start, endTime = end, data = data, id = id))
            // postActivity turns a cancellation into an error result; a cancelled run must not count it as a failure.
            currentCoroutineContext().ensureActive()
            when (result) {
                is DataResult.Error -> result
                is DataResult.Success ->
                    result.data.data?.let { DataResult.Success(TimerActivity(it.id, it.activityType, it.startTime, it.endTime, it.title)) }
                        ?: DataResult.Error(result.data.error ?: "No activity in the answer")
            }
        },
        stop = { id, end -> stopTimerActivity(httpClient, apiUrl, token, id, TimerStopBody(end)) },
        delete = { id -> deleteActivityById(httpClient, apiUrl, token, id) },
        running = { fetchRunningActivities(httpClient, apiUrl, token) },
        activitiesInRange = { start, end, types -> fetchActivitiesInRange(httpClient, apiUrl, token, start, end, types) },
    )
}
