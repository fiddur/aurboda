package net.aurboda.widget

import kotlinx.serialization.Serializable
import net.aurboda.CustomMetricDefinition
import net.aurboda.api.metrics.builtinDashboardMetrics
import net.aurboda.api.metrics.sumMetrics
import net.aurboda.api.metrics.underlyingDashboardMetrics
import net.aurboda.api.models.MetricAggregation
import net.aurboda.api.models.MetricBucket
import net.aurboda.api.models.MetricDataPoint
import net.aurboda.api.models.MetricType
import net.aurboda.api.models.PeriodMetricStats
import net.aurboda.api.models.SparklineCardConfig
import net.aurboda.urlEncode
import java.text.NumberFormat
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.roundToLong

private val builtinMetricLabels: Map<String, String> = builtinDashboardMetrics.associate { it.metric to it.label }

/** The built-in metric's label, else the raw name, as `getMetricDisplayName` on the web. */
fun metricDisplayName(metric: String): String = builtinMetricLabels[metric] ?: metric

data class MetricPickEntry(val value: String, val label: String, val custom: Boolean)

/** The picker's choices: the built-in metrics, then the user's custom metrics, as the web `MetricPicker`. */
fun metricPickEntries(customMetrics: List<CustomMetricDefinition>): List<MetricPickEntry> =
    builtinDashboardMetrics.map { MetricPickEntry(it.metric, it.label, custom = false) } +
        customMetrics.map { MetricPickEntry(it.name, it.description ?: it.name, custom = true) }

/** The entries whose label or raw name contains [query], case-insensitively; all of them for a blank query. */
fun filterMetricPickEntries(entries: List<MetricPickEntry>, query: String): List<MetricPickEntry> {
    val q = query.trim().lowercase()
    if (q.isEmpty()) return entries
    return entries.filter { it.label.lowercase().contains(q) || it.value.lowercase().contains(q) }
}

/** The widget's title: the configured one, else the metric's display name. */
fun metricWidgetTitle(config: SparklineCardConfig): String =
    config.title?.takeIf { it.isNotBlank() } ?: metricDisplayName(config.metric)

const val DEFAULT_SPARKLINE_LOOKBACK_DAYS = 30

fun metricWidgetLookbackDays(config: SparklineCardConfig): Int =
    (config.lookbackDays ?: DEFAULT_SPARKLINE_LOOKBACK_DAYS).coerceAtLeast(1)

/** The More-tab page a tap opens: the metric's own page, as the web card's `dashboardMetricHref`. */
fun metricPagePath(metric: String): String = "/metric/${urlEncode(underlyingDashboardMetrics[metric] ?: metric)}"

/** The fetched window, as the web card's: from the start of the day [lookbackDays] ago to the end of today. */
data class MetricWindow(val start: Instant, val end: Instant)

fun metricWidgetWindow(lookbackDays: Int, today: LocalDate, zone: ZoneId): MetricWindow =
    MetricWindow(
        start = today.minusDays(lookbackDays.toLong()).atStartOfDay(zone).toInstant(),
        end = today.plusDays(1).atStartOfDay(zone).toInstant().minusMillis(1),
    )

/** The web default line colour (`SPARKLINE_DEFAULT_COLOR` in `apps/web/src/theme.ts`). */
val SPARKLINE_DEFAULT_COLOR: Int = 0xFF3B82F6.toInt()

private val hexColor = Regex("^#[0-9a-fA-F]{6}$")

/** The configured `#rrggbb` colour as an opaque ARGB int; anything else is the default colour. */
fun sparklineColor(css: String?): Int {
    val value = css?.trim() ?: return SPARKLINE_DEFAULT_COLOR
    if (!hexColor.matches(value)) return SPARKLINE_DEFAULT_COLOR
    return (0xFF shl 24) or value.substring(1).toInt(16)
}

/** Steps as a whole number with locale grouping ("7,512"), everything else with one decimal ("52.4"). */
fun formatMetricValue(metric: String, value: Double, locale: Locale = Locale.getDefault()): String =
    if (metric == "steps") {
        NumberFormat.getIntegerInstance(locale).format(value.roundToLong())
    } else {
        String.format(locale, "%.1f", value)
    }

/** "↑ 5.2%", "↓ 3.0%" or "→ 0.0%", as the web trend indicator; null without a change to show. */
fun metricChangeText(percent: Double?, locale: Locale = Locale.getDefault()): String? {
    if (percent == null || percent.isNaN()) return null
    val arrow =
        when {
            percent > 0 -> "↑"
            percent < 0 -> "↓"
            else -> "→"
        }
    return "$arrow ${String.format(locale, "%.1f", abs(percent))}%"
}

/** "30-day avg 7,512"; null when the period has no data. */
fun metricAverageText(
    metric: String,
    lookbackDays: Int,
    stats: PeriodMetricStats?,
    locale: Locale = Locale.getDefault(),
): String? {
    if (stats == null || stats.count == 0) return null
    return "$lookbackDays-day avg ${formatMetricValue(metric, stats.avg, locale)}"
}

@Serializable
data class SparkPoint(val timeMillis: Long, val value: Double)

/** The newest sample, whatever order the server sent them in; null for an empty series. */
fun latestSparkPoint(points: List<SparkPoint>): SparkPoint? = points.maxByOrNull { it.timeMillis }

/** The raw samples of `GET /metrics/:metric`. */
fun sampleSeries(points: List<MetricDataPoint>): List<SparkPoint> =
    points.map { SparkPoint(parseInstantMillis(it.time), it.value) }

/** One point per daily bucket of `GET /metrics/bucketed` that has a sum for [metric], at the bucket's start. */
fun dailySumSeries(metric: String, buckets: List<MetricBucket>): List<SparkPoint> =
    buckets.mapNotNull { bucket ->
        bucket.metrics[metric]?.sum?.let { SparkPoint(parseInstantMillis(bucket.start), it) }
    }

/**
 * The bucket width for an averaged metric's sparkline over [lookbackDays]: about 120 buckets
 * whatever the window, so a month of heart rate is not fetched sample by sample.
 */
fun sparklineBucket(lookbackDays: Int): String = "${max(1, lookbackDays / 5)}h"

/** When the newest sample of [metric] the buckets saw was taken; its raw samples are read from there. */
fun newestSampleTime(metric: String, buckets: List<MetricBucket>): Instant? =
    buckets
        .mapNotNull { it.metrics[metric]?.lastTime }
        .maxOfOrNull { parseInstantMillis(it) }
        ?.let { Instant.ofEpochMilli(it) }

/** One point per bucket that has [metric]: its average, at the bucket's first sample. */
fun bucketAverageSeries(metric: String, buckets: List<MetricBucket>): List<SparkPoint> =
    buckets.mapNotNull { bucket ->
        bucket.metrics[metric]?.let { SparkPoint(parseInstantMillis(it.firstTime), it.avg) }
    }

/**
 * An averaged metric's sparkline: the bucket averages, then the newest of the raw samples in
 * [tail], so the series ends in the latest value and not in an average over its bucket. A
 * bucket point at or after that sample (a bucket holding it alone) gives way to it. An empty
 * [tail] (its request failed) leaves the averages as they are.
 */
fun averagedSeries(metric: String, buckets: List<MetricBucket>, tail: List<MetricDataPoint>): List<SparkPoint> {
    val averages = bucketAverageSeries(metric, buckets)
    val latest = latestSparkPoint(sampleSeries(tail)) ?: return averages
    return averages.filter { it.timeMillis < latest.timeMillis } + latest
}

private fun isBuiltinMetric(metric: String): Boolean = MetricType.entries.any { it.value == metric }

/** Whether [metricAggregation] needs the user's custom metrics to decide. */
fun needsCustomMetrics(metric: String): Boolean = metric !in sumMetrics && !isBuiltinMetric(metric)

/**
 * Whether a metric is summed per day or averaged, as `getMetricAggregation` in
 * `@aurboda/api-spec`: the built-in sum list, then any other built-in metric is
 * averaged, then a custom metric's own `aggregation` (default average).
 */
fun metricAggregation(metric: String, customMetrics: List<CustomMetricDefinition>): MetricAggregation =
    when {
        metric in sumMetrics -> MetricAggregation.sum
        isBuiltinMetric(metric) -> MetricAggregation.avg
        customMetrics.firstOrNull { it.name == metric }?.aggregation == MetricAggregation.sum.value -> MetricAggregation.sum
        else -> MetricAggregation.avg
    }

/**
 * At most [maxPoints] points in time order, by averaging consecutive runs of samples: a month
 * of heart rate is tens of thousands of samples, far more than a widget has
 * pixels for.
 */
fun downsampleSpark(points: List<SparkPoint>, maxPoints: Int): List<SparkPoint> {
    if (maxPoints <= 0) return emptyList()
    val sorted = points.sortedBy { it.timeMillis }
    if (sorted.size <= maxPoints) return sorted
    val run = ceil(sorted.size.toDouble() / maxPoints).toInt()
    return sorted.chunked(run).map { chunk ->
        SparkPoint(chunk.map { it.timeMillis.toDouble() }.average().toLong(), chunk.map { it.value }.average())
    }
}

/** In bitmap pixels; y grows downwards. */
data class ScaledPoint(val x: Float, val y: Float)

/**
 * Place [points] (sorted by time first) in a [widthPx] × [heightPx] bitmap
 * inset by [insetPx], scaled as the web `SparklineChart`: x over the samples'
 * own time span, y over their range padded by a tenth (5 for a flat series),
 * not below zero for a series that never goes negative. A single point sits in
 * the middle horizontally.
 */
fun scaleSparkline(points: List<SparkPoint>, widthPx: Float, heightPx: Float, insetPx: Float): List<ScaledPoint> {
    if (points.isEmpty()) return emptyList()
    val sorted = points.sortedBy { it.timeMillis }
    val plotW = (widthPx - 2 * insetPx).coerceAtLeast(1f)
    val plotH = (heightPx - 2 * insetPx).coerceAtLeast(1f)
    val tMin = sorted.first().timeMillis
    val tSpan = sorted.last().timeMillis - tMin
    val vMin = sorted.minOf { it.value }
    val vMax = sorted.maxOf { it.value }
    val spread = (vMax - vMin) * 0.1
    val pad = if (spread > 0) spread else 5.0
    val yMin = if (vMin >= 0) max(0.0, vMin - pad) else vMin - pad
    val yMax = vMax + pad
    return sorted.map { p ->
        val fx = if (tSpan > 0) (p.timeMillis - tMin).toDouble() / tSpan else 0.5
        val fy = (p.value - yMin) / (yMax - yMin)
        ScaledPoint((insetPx + plotW * fx).toFloat(), (insetPx + plotH * (1 - fy)).toFloat())
    }
}

/** What one metric widget shows; [valueText] null means no data in the window. */
@Serializable
data class MetricWidgetContent(
    val valueText: String?,
    val unit: String?,
    val changeText: String?,
    val subtitle: String?,
    val sparkline: List<SparkPoint>,
)

/**
 * The widget's content from the series — bucket averages ending in the latest
 * sample for an averaged metric, daily sums for a summed one — and (when it
 * loaded) the period summary: the newest point with its unit, the change
 * against the previous period, the period average and the points for the
 * sparkline.
 */
fun metricWidgetContent(
    metric: String,
    lookbackDays: Int,
    series: List<SparkPoint>,
    seriesUnit: String?,
    stats: PeriodMetricStats?,
    locale: Locale = Locale.getDefault(),
): MetricWidgetContent {
    val latest = latestSparkPoint(series)
    return MetricWidgetContent(
        valueText = latest?.let { formatMetricValue(metric, it.value, locale) },
        unit = seriesUnit?.takeIf { it.isNotBlank() } ?: stats?.unit?.takeIf { it.isNotBlank() },
        changeText = metricChangeText(stats?.changeFromPreviousPeriodPercent, locale),
        subtitle = metricAverageText(metric, lookbackDays, stats, locale),
        sparkline = series,
    )
}

/** Widget-internal geometry, in dp. */
object MetricWidgetGeometry {
    const val PADDING = 8
    const val MIN_HEIGHT_FOR_SUBTITLE = 80
    const val MIN_HEIGHT_FOR_SPARKLINE = 100
    /** Title + value + subtitle rows above the sparkline. */
    const val TEXT_ROWS = 64
}

data class MetricWidgetLayout(
    val showSubtitle: Boolean,
    val showSparkline: Boolean,
    val chartWidthDp: Int,
    val chartHeightDp: Int,
)

/** A one-cell-high widget shows the title and value only; the sparkline takes what is left of a taller one. */
fun planMetricWidgetLayout(widthDp: Float, heightDp: Float): MetricWidgetLayout {
    val g = MetricWidgetGeometry
    return MetricWidgetLayout(
        showSubtitle = heightDp >= g.MIN_HEIGHT_FOR_SUBTITLE,
        showSparkline = heightDp >= g.MIN_HEIGHT_FOR_SPARKLINE,
        chartWidthDp = (widthDp - 2 * g.PADDING).toInt().coerceAtLeast(40),
        chartHeightDp = (heightDp - 2 * g.PADDING - g.TEXT_ROWS).toInt().coerceAtLeast(16),
    )
}
