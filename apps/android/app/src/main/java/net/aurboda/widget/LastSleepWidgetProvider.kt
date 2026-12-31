package net.aurboda.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.ktor.client.HttpClient
import kotlinx.coroutines.CancellationException
import net.aurboda.CredentialsManager
import net.aurboda.DataResult
import net.aurboda.R
import net.aurboda.api.models.LatestSleep
import net.aurboda.api.models.LatestSleepResponse
import net.aurboda.forgetRefusedToken
import net.aurboda.isUnreachable
import net.aurboda.syncHttpClient
import java.time.ZoneId

private const val TAG = "LastSleepWidget"

/** The More-tab page a tap opens. */
private const val SLEEP_PAGE_PATH = "/sleep"

private val KEPT_SLEEP = KeptName("last_sleep", LastSleepWidgetProvider::class.java)

/**
 * Home-screen widget showing the most recent night — score, length, bed and
 * wake time, the stage strip, minutes per stage and the overnight vitals — the
 * twin of the dashboard's Last night card. A tap opens the Sleep page. Rendering,
 * including the network fetch, happens in [LastSleepWidgetWorker].
 */
class LastSleepWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        Log.d(TAG, "onUpdate for ${appWidgetIds.size} widgets")
        LastSleepWidgetWorker.enqueue(context)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        LastSleepWidgetWorker.enqueue(context)
    }

    override fun onDisabled(context: Context) = forgetWidgetData(context, KEPT_SLEEP)

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_UPDATE_WIDGETS) LastSleepWidgetWorker.enqueue(context, intent.refreshPolicy())
    }

    companion object {
        const val ACTION_UPDATE_WIDGETS = "net.aurboda.ACTION_UPDATE_LAST_SLEEP_WIDGETS"

        /** Refresh every Last night widget — called after a sync, which may bring a new night. */
        fun triggerUpdate(context: Context, atOnce: Boolean = false) {
            val intent = Intent(context, LastSleepWidgetProvider::class.java).apply { action = ACTION_UPDATE_WIDGETS }
            context.sendBroadcast(intent.atOnce(atOnce))
        }
    }
}

/**
 * Renders all Last night widgets: the latest sleep is the same for each, so it
 * is fetched once per refresh. Enqueued (unique, appended) from the provider and
 * after background sync.
 */
class LastSleepWidgetWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = refresh()

    internal suspend fun refresh(
        newClient: () -> HttpClient = { syncHttpClient(onTokenRefused = { forgetRefusedToken(applicationContext, it, notify = true) }) },
    ): Result {
        val manager = AppWidgetManager.getInstance(applicationContext)
        val ids = manager.getAppWidgetIds(ComponentName(applicationContext, LastSleepWidgetProvider::class.java))
        if (ids.isEmpty()) return Result.success()
        val credentials = CredentialsManager.getCredentials(applicationContext)
        if (credentials == null) {
            for (id in ids) {
                manager.updateAppWidget(id, lastSleepStatusViews(applicationContext, id, "Sign in to Aurboda to see your sleep"))
            }
            return Result.success()
        }
        val httpClient = newClient()
        val result =
            try {
                fetchLatestSleep(httpClient, credentials.apiUrl, credentials.authToken)
            } finally {
                httpClient.close()
            }
        for (id in ids) {
            try {
                val views =
                    when (result) {
                        is DataResult.Error -> {
                            Log.w(TAG, "Widget $id: ${result.message}")
                            keptSleepViews(applicationContext, manager, id, credentials)
                                ?: lastSleepStatusViews(applicationContext, id, "Couldn't load your sleep")
                        }
                        is DataResult.Success -> {
                            val sleep = result.data.data
                            if (sleep == null) {
                                lastSleepStatusViews(applicationContext, id, "No sleep in the last 36 hours")
                            } else {
                                lastSleepViews(applicationContext, manager, id, sleep)
                            }
                        }
                    }
                CredentialsManager.whileSignedInTo(applicationContext, credentials) {
                    if (result is DataResult.Success) {
                        keepForWidget(applicationContext, credentials, KEPT_SLEEP, LatestSleepResponse.serializer(), result.data)
                    }
                    manager.updateAppWidget(id, views)
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                // One broken widget must not stop the others from refreshing.
                Log.e(TAG, "Rendering widget $id failed", e)
            }
        }
        if (result is DataResult.Error && result.isUnreachable) WidgetRetryWorker.enqueue(applicationContext)
        return Result.success()
    }

    companion object {
        private const val WORK_NAME = "last_sleep_widget_refresh"

        fun enqueue(context: Context, policy: ExistingWorkPolicy = ExistingWorkPolicy.APPEND_OR_REPLACE) {
            val request = OneTimeWorkRequestBuilder<LastSleepWidgetWorker>().build()
            WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, policy, request)
        }
    }
}

private fun lastSleepStatusViews(context: Context, appWidgetId: Int, message: String): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_last_sleep).apply {
        setTextViewText(R.id.sleep_title, LAST_SLEEP_TITLE)
        setViewVisibility(R.id.sleep_range, View.GONE)
        setViewVisibility(R.id.sleep_body, View.GONE)
        setViewVisibility(R.id.sleep_status, View.VISIBLE)
        setTextViewText(R.id.sleep_status, message)
        setOnClickPendingIntent(R.id.widget_root, openMorePathIntent(context, appWidgetId, SLEEP_PAGE_PATH))
    }

/** "● Deep 1h 12m  ● Light 3h 40m …", each dot in its stage colour as in the strip. */
private fun stageBreakdownText(items: List<StageBreakdownItem>): CharSequence {
    val text = SpannableStringBuilder()
    for ((i, item) in items.withIndex()) {
        if (i > 0) text.append("  ")
        text.append("●", ForegroundColorSpan(item.color), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        text.append(" ${item.label} ${formatMinutesAsHM(item.minutes)}")
    }
    return text
}

/** The night of the last good load, marked with its time; null when none was kept or the server would not give it any more. */
private fun keptSleepViews(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    credentials: CredentialsManager.Credentials,
): RemoteViews? {
    val kept = keptForWidget(context, credentials, KEPT_SLEEP, LatestSleepResponse.serializer()) ?: return null
    val now = System.currentTimeMillis()
    val sleep = kept.value.data?.takeIf { isStillLatestSleep(it, now) } ?: return null
    val zone = ZoneId.systemDefault()
    return lastSleepViews(
        context,
        appWidgetManager,
        appWidgetId,
        sleep,
        title = keptSleepTitle(sleep, now, zone),
        updated = updatedText(kept.fetchedAt, now, zone),
    )
}

/** One RemoteViews per launcher size (the launcher picks the closest), all sharing the same click. */
private fun lastSleepViews(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    sleep: LatestSleep,
    title: String = LAST_SLEEP_TITLE,
    updated: String? = null,
): RemoteViews {
    val click = openMorePathIntent(context, appWidgetId, SLEEP_PAGE_PATH)
    val density = context.resources.displayMetrics.density
    val headline = sleepHeadline(sleep)
    val range = formatSleepRange(sleep.startTime, sleep.endTime, ZoneId.systemDefault())
    val segments = stageStripSegments(sleep)
    val breakdown = stageBreakdown(sleep.stageMinutes)
    val stagesText = if (breakdown.isEmpty()) null else stageBreakdownText(breakdown)
    val vitals = sleepVitalsText(sleep)
    val perSize =
        widgetSizes(appWidgetManager, appWidgetId).associateWith { size ->
            val layout = planLastSleepLayout(size.width, size.height)
            RemoteViews(context.packageName, R.layout.widget_last_sleep).apply {
                setTextViewText(R.id.sleep_title, title)
                setTextViewText(R.id.sleep_range, range)
                setViewVisibility(R.id.sleep_range, View.VISIBLE)
                setViewVisibility(R.id.sleep_status, View.GONE)
                setViewVisibility(R.id.sleep_body, View.VISIBLE)

                val hasScore = headline.score != null
                setTextViewText(R.id.sleep_score, headline.score ?: "")
                setViewVisibility(R.id.sleep_score, if (hasScore) View.VISIBLE else View.GONE)
                setViewVisibility(R.id.sleep_score_unit, if (hasScore) View.VISIBLE else View.GONE)
                setTextViewText(R.id.sleep_duration, headline.duration)
                setTextViewText(R.id.sleep_duration_unit, listOfNotNull(headline.durationLabel, updated).joinToString(" · "))

                val showStrip = layout.showStrip && segments.isNotEmpty()
                setViewVisibility(R.id.sleep_strip, if (showStrip) View.VISIBLE else View.GONE)
                if (showStrip) {
                    setImageViewBitmap(
                        R.id.sleep_strip,
                        drawSleepStagesStrip(
                            widthPx = (layout.stripWidthDp * density).toInt(),
                            heightPx = (LastSleepWidgetGeometry.STRIP_HEIGHT * density).toInt(),
                            density = density,
                            segments = segments,
                        ),
                    )
                }
                setTextViewText(R.id.sleep_stages, stagesText ?: "")
                setViewVisibility(R.id.sleep_stages, if (layout.showStages && stagesText != null) View.VISIBLE else View.GONE)
                setTextViewText(R.id.sleep_vitals, vitals ?: "")
                setViewVisibility(R.id.sleep_vitals, if (layout.showVitals && vitals != null) View.VISIBLE else View.GONE)
                setOnClickPendingIntent(R.id.widget_root, click)
            }
        }
    return if (perSize.size == 1) perSize.values.first() else RemoteViews(perSize)
}
