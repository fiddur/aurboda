package net.aurboda.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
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
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import net.aurboda.CredentialsManager
import net.aurboda.CustomMetricDefinition
import net.aurboda.DataResult
import net.aurboda.R
import net.aurboda.api.models.MetricAggregation
import net.aurboda.api.models.MetricBucket
import net.aurboda.api.models.SparklineCardConfig
import net.aurboda.cacheCustomMetrics
import net.aurboda.fetchCustomMetrics
import net.aurboda.forgetRefusedToken
import net.aurboda.getCachedCustomMetrics
import net.aurboda.syncHttpClient
import java.time.LocalDate
import java.time.ZoneId

private const val TAG = "MetricWidget"

/**
 * Home-screen widget showing one metric — the latest value, its change against
 * the previous period, the period average and a sparkline — the twin of the
 * dashboard's Sparkline card. The metric is picked per widget in
 * [MetricWidgetConfigActivity]; a tap opens the metric's page. Rendering,
 * including the network fetch, happens in [MetricWidgetWorker].
 */
class MetricWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        Log.d(TAG, "onUpdate for ${appWidgetIds.size} widgets")
        MetricWidgetWorker.enqueue(context)
    }

    override fun onAppWidgetOptionsChanged(
        context: Context,
        appWidgetManager: AppWidgetManager,
        appWidgetId: Int,
        newOptions: Bundle,
    ) {
        MetricWidgetWorker.enqueue(context)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        clearMetricWidgetConfig(context, appWidgetIds)
    }

    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_UPDATE_WIDGETS) MetricWidgetWorker.enqueue(context, intent.refreshPolicy())
    }

    companion object {
        const val ACTION_UPDATE_WIDGETS = "net.aurboda.ACTION_UPDATE_METRIC_WIDGETS"

        /** Refresh every metric widget — called after a sync lands new data. */
        fun triggerUpdate(context: Context, atOnce: Boolean = false) {
            val intent = Intent(context, MetricWidgetProvider::class.java).apply { action = ACTION_UPDATE_WIDGETS }
            context.sendBroadcast(intent.atOnce(atOnce))
        }
    }
}

/** Renders all metric widgets. Enqueued (unique, appended) from the provider, the picker and after background sync. */
class MetricWidgetWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val manager = AppWidgetManager.getInstance(applicationContext)
        val ids = manager.getAppWidgetIds(ComponentName(applicationContext, MetricWidgetProvider::class.java))
        if (ids.isEmpty()) return Result.success()
        val credentials = CredentialsManager.getCredentials(applicationContext)
        val httpClient: HttpClient =
            syncHttpClient(onTokenRefused = { forgetRefusedToken(applicationContext, it, notify = true) })
        try {
            val metrics = ids.toList().mapNotNull { loadMetricWidgetConfig(applicationContext, it)?.metric }
            val customMetrics =
                if (credentials != null && metrics.any(::needsCustomMetrics)) {
                    loadCustomMetrics(applicationContext, httpClient, credentials)
                } else {
                    emptyList()
                }
            for (id in ids) {
                try {
                    renderMetricWidget(applicationContext, manager, id, httpClient, credentials, customMetrics)
                } catch (e: CancellationException) {
                    throw e
                } catch (e: Exception) {
                    // One broken widget must not stop the others from refreshing.
                    Log.e(TAG, "Rendering widget $id failed", e)
                }
            }
        } finally {
            httpClient.close()
        }
        return Result.success()
    }

    companion object {
        private const val WORK_NAME = "metric_widget_refresh"

        fun enqueue(context: Context, policy: ExistingWorkPolicy = ExistingWorkPolicy.APPEND_OR_REPLACE) {
            val request = OneTimeWorkRequestBuilder<MetricWidgetWorker>().build()
            WorkManager.getInstance(context).enqueueUniqueWork(WORK_NAME, policy, request)
        }
    }
}

/** The user's custom metrics, for a custom metric's aggregation: fetched, else the cached list. */
private suspend fun loadCustomMetrics(
    context: Context,
    httpClient: HttpClient,
    credentials: CredentialsManager.Credentials,
): List<CustomMetricDefinition> =
    when (val fetched = fetchCustomMetrics(httpClient, credentials.apiUrl, credentials.authToken)) {
        is DataResult.Success -> fetched.data.also { cacheCustomMetrics(context, credentials, it) }
        is DataResult.Error -> getCachedCustomMetrics(context)
    }

/**
 * The plotted points and their unit: daily totals for a summed metric; for an averaged one,
 * bucket averages ending in the latest sample, whose response carries the unit.
 */
private data class WidgetSeries(val points: List<SparkPoint>, val unit: String?)

private suspend fun fetchWidgetSeries(
    httpClient: HttpClient,
    credentials: CredentialsManager.Credentials,
    metric: String,
    aggregation: MetricAggregation,
    lookbackDays: Int,
    window: MetricWindow,
    zone: ZoneId,
): DataResult<WidgetSeries> =
    when (aggregation) {
        MetricAggregation.sum ->
            when (
                val buckets =
                    fetchMetricBuckets(httpClient, credentials.apiUrl, credentials.authToken, metric, window.start, window.end, "1d", zone)
            ) {
                is DataResult.Success -> DataResult.Success(WidgetSeries(dailySumSeries(metric, buckets.data.buckets ?: emptyList()), null))
                is DataResult.Error -> buckets
            }
        MetricAggregation.avg ->
            when (
                val buckets =
                    fetchMetricBuckets(
                        httpClient,
                        credentials.apiUrl,
                        credentials.authToken,
                        metric,
                        window.start,
                        window.end,
                        sparklineBucket(lookbackDays),
                        zone,
                    )
            ) {
                is DataResult.Success ->
                    DataResult.Success(
                        averagedWidgetSeries(httpClient, credentials, metric, buckets.data.buckets ?: emptyList(), window),
                    )
                is DataResult.Error -> buckets
            }
    }

private suspend fun averagedWidgetSeries(
    httpClient: HttpClient,
    credentials: CredentialsManager.Credentials,
    metric: String,
    buckets: List<MetricBucket>,
    window: MetricWindow,
): WidgetSeries {
    val tailStart = newestSampleTime(metric, buckets) ?: return WidgetSeries(emptyList(), null)
    return when (val tail = fetchMetricSeries(httpClient, credentials.apiUrl, credentials.authToken, metric, tailStart, window.end)) {
        is DataResult.Success -> WidgetSeries(averagedSeries(metric, buckets, tail.data.data ?: emptyList()), tail.data.unit)
        is DataResult.Error -> {
            Log.w(TAG, "Latest samples of $metric: ${tail.message}")
            WidgetSeries(averagedSeries(metric, buckets, emptyList()), null)
        }
    }
}

/** Fetch one widget's series and period summary and push its views (or an explanatory state). */
suspend fun renderMetricWidget(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    httpClient: HttpClient,
    credentials: CredentialsManager.Credentials?,
    customMetrics: List<CustomMetricDefinition>,
) {
    val config = loadMetricWidgetConfig(context, appWidgetId)
    if (config == null) {
        appWidgetManager.updateAppWidget(appWidgetId, unconfiguredMetricViews(context, appWidgetId))
        return
    }
    val title = metricWidgetTitle(config)
    if (credentials == null) {
        appWidgetManager.updateAppWidget(
            appWidgetId,
            metricStatusViews(context, appWidgetId, config, title, "Sign in to Aurboda to see this metric"),
        )
        return
    }
    val lookbackDays = metricWidgetLookbackDays(config)
    val zone = ZoneId.systemDefault()
    val window = metricWidgetWindow(lookbackDays, LocalDate.now(zone), zone)
    val aggregation = metricAggregation(config.metric, customMetrics)
    val (series, summary) =
        coroutineScope {
            val seriesCall = async { fetchWidgetSeries(httpClient, credentials, config.metric, aggregation, lookbackDays, window, zone) }
            val summaryCall = async {
                fetchPeriodSummary(
                    httpClient,
                    credentials.apiUrl,
                    credentials.authToken,
                    listOf(config.metric),
                    window.start,
                    window.end,
                )
            }
            seriesCall.await() to summaryCall.await()
        }
    val views =
        when (series) {
            is DataResult.Error -> {
                Log.w(TAG, "Widget $appWidgetId: ${series.message}")
                metricStatusViews(context, appWidgetId, config, title, "Couldn't load data")
            }
            is DataResult.Success -> {
                val stats =
                    when (summary) {
                        is DataResult.Success -> summary.data.metrics?.firstOrNull { it.metric == config.metric }
                        is DataResult.Error -> {
                            Log.w(TAG, "Widget $appWidgetId period summary: ${summary.message}")
                            null
                        }
                    }
                val content =
                    metricWidgetContent(
                        config.metric,
                        lookbackDays,
                        series.data.points,
                        series.data.unit,
                        stats,
                    )
                if (content.valueText == null) {
                    metricStatusViews(context, appWidgetId, config, title, "No data in the last $lookbackDays days")
                } else {
                    metricViews(context, appWidgetManager, appWidgetId, config, title, content)
                }
            }
        }
    CredentialsManager.whileSignedInTo(context, credentials) { appWidgetManager.updateAppWidget(appWidgetId, views) }
}

private fun metricConfigureIntent(context: Context, appWidgetId: Int): PendingIntent {
    val intent =
        Intent(context, MetricWidgetConfigActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK
            putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, appWidgetId)
        }
    return PendingIntent.getActivity(
        context,
        appWidgetId,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
}

/** No metric stored for this widget (e.g. a restored widget): a tap opens the picker. */
private fun unconfiguredMetricViews(context: Context, appWidgetId: Int): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_metric).apply {
        setTextViewText(R.id.metric_title, "Metric")
        setViewVisibility(R.id.metric_change, View.GONE)
        setViewVisibility(R.id.metric_body, View.GONE)
        setViewVisibility(R.id.metric_status, View.VISIBLE)
        setTextViewText(R.id.metric_status, "Tap to pick a metric")
        setOnClickPendingIntent(R.id.widget_root, metricConfigureIntent(context, appWidgetId))
    }

private fun metricStatusViews(
    context: Context,
    appWidgetId: Int,
    config: SparklineCardConfig,
    title: String,
    message: String,
): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_metric).apply {
        setTextViewText(R.id.metric_title, title)
        setViewVisibility(R.id.metric_change, View.GONE)
        setViewVisibility(R.id.metric_body, View.GONE)
        setViewVisibility(R.id.metric_status, View.VISIBLE)
        setTextViewText(R.id.metric_status, message)
        setOnClickPendingIntent(R.id.widget_root, openMorePathIntent(context, appWidgetId, metricPagePath(config.metric)))
    }

/** One RemoteViews per launcher size (the launcher picks the closest), all sharing the same click. */
private fun metricViews(
    context: Context,
    appWidgetManager: AppWidgetManager,
    appWidgetId: Int,
    config: SparklineCardConfig,
    title: String,
    content: MetricWidgetContent,
): RemoteViews {
    val click = openMorePathIntent(context, appWidgetId, metricPagePath(config.metric))
    val density = context.resources.displayMetrics.density
    val lineColor = sparklineColor(config.color)
    val perSize =
        widgetSizes(appWidgetManager, appWidgetId).associateWith { size ->
            val layout = planMetricWidgetLayout(size.width, size.height)
            RemoteViews(context.packageName, R.layout.widget_metric).apply {
                setTextViewText(R.id.metric_title, title)
                setTextViewText(R.id.metric_change, content.changeText ?: "")
                setViewVisibility(R.id.metric_change, if (content.changeText != null) View.VISIBLE else View.GONE)
                setViewVisibility(R.id.metric_status, View.GONE)
                setViewVisibility(R.id.metric_body, View.VISIBLE)
                setTextViewText(R.id.metric_value, content.valueText ?: "")
                setTextViewText(R.id.metric_unit, content.unit ?: "")
                setViewVisibility(R.id.metric_unit, if (content.unit != null) View.VISIBLE else View.GONE)
                setTextViewText(R.id.metric_subtitle, content.subtitle ?: "")
                setViewVisibility(
                    R.id.metric_subtitle,
                    if (layout.showSubtitle && content.subtitle != null) View.VISIBLE else View.GONE,
                )
                setViewVisibility(R.id.metric_sparkline, if (layout.showSparkline) View.VISIBLE else View.GONE)
                if (layout.showSparkline) {
                    setImageViewBitmap(
                        R.id.metric_sparkline,
                        drawSparkline(
                            widthPx = (layout.chartWidthDp * density).toInt(),
                            heightPx = (layout.chartHeightDp * density).toInt(),
                            density = density,
                            points = content.sparkline,
                            lineColor = lineColor,
                        ),
                    )
                }
                setOnClickPendingIntent(R.id.widget_root, click)
            }
        }
    return if (perSize.size == 1) perSize.values.first() else RemoteViews(perSize)
}
