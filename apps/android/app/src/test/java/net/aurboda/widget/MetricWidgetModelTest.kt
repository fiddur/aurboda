package net.aurboda.widget

import net.aurboda.CustomMetricDefinition
import net.aurboda.api.metrics.builtinDashboardMetrics
import net.aurboda.api.models.BucketMetricStats
import net.aurboda.api.models.MetricAggregation
import net.aurboda.api.models.MetricBucket
import net.aurboda.api.models.MetricDataPoint
import net.aurboda.api.models.PeriodMetricStats
import net.aurboda.api.models.SparklineCardConfig
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.util.Locale

class MetricWidgetModelTest {
    private val us = Locale.US

    private fun stats(
        avg: Double = 53.4,
        count: Int = 30,
        change: Double? = -2.1,
        unit: String = "bpm",
    ) = PeriodMetricStats(
        avg = avg,
        changeFromPreviousPeriodPercent = change,
        completenessPercent = 100.0,
        count = count,
        max = 60.0,
        metric = "resting_heart_rate",
        min = 48.0,
        stddev = 2.0,
        trendPerDay = null,
        unit = unit,
    )

    @Test
    fun `steps are a whole number with grouping, other metrics one decimal`() {
        assertEquals("7,512", formatMetricValue("steps", 7511.6, us))
        assertEquals("52.0", formatMetricValue("resting_heart_rate", 52.0, us))
        assertEquals("48.4", formatMetricValue("hrv_rmssd", 48.36, us))
    }

    @Test
    fun `change reads as an arrow and a percent, nothing without one`() {
        assertEquals("↑ 5.2%", metricChangeText(5.23, us))
        assertEquals("↓ 3.0%", metricChangeText(-3.0, us))
        assertEquals("→ 0.0%", metricChangeText(0.0, us))
        assertNull(metricChangeText(null, us))
    }

    @Test
    fun `the average line names the window, and is left out for an empty period`() {
        assertEquals("30-day avg 53.4", metricAverageText("resting_heart_rate", 30, stats(), us))
        assertEquals("7-day avg 8,001", metricAverageText("steps", 7, stats(avg = 8000.6), us))
        assertNull(metricAverageText("steps", 30, stats(count = 0), us))
        assertNull(metricAverageText("steps", 30, null, us))
    }

    @Test
    fun `the latest point is the newest by time, whatever the order`() {
        val points =
            sampleSeries(
                listOf(
                    MetricDataPoint(time = "2026-12-17T06:00:00Z", value = 51.0),
                    MetricDataPoint(time = "2026-12-18T06:00:00Z", value = 52.0),
                    MetricDataPoint(time = "2026-12-16T06:00:00Z", value = 55.0),
                ),
            )
        assertEquals(52.0, latestSparkPoint(points)!!.value, 0.0)
        assertNull(latestSparkPoint(emptyList()))
    }

    private fun stepsBucket(start: String, end: String, sum: Double?) =
        MetricBucket(
            end = end,
            metrics =
                mapOf(
                    "steps" to
                        BucketMetricStats(
                            avg = 37.0,
                            count = 200,
                            firstTime = start,
                            lastTime = end,
                            max = 900.0,
                            min = 0.0,
                            sum = sum,
                        ),
                ),
            start = start,
        )

    @Test
    fun `a summed metric leads with the newest daily total and plots the daily totals`() {
        val buckets =
            listOf(
                stepsBucket("2026-12-16T23:00:00Z", "2026-12-17T23:00:00Z", 9120.0),
                stepsBucket("2026-12-15T23:00:00Z", "2026-12-16T23:00:00Z", 7400.0),
                stepsBucket("2026-12-17T23:00:00Z", "2026-12-18T23:00:00Z", 4310.4),
                MetricBucket(end = "2026-12-15T23:00:00Z", metrics = emptyMap(), start = "2026-12-14T23:00:00Z"),
            )
        val series = dailySumSeries("steps", buckets)
        assertEquals(listOf(9120.0, 7400.0, 4310.4), series.map { it.value })
        assertEquals(parseInstantMillis("2026-12-16T23:00:00Z"), series[0].timeMillis)

        val content = metricWidgetContent("steps", 30, series, null, stats(avg = 7511.6, unit = "steps"), us)
        assertEquals("4,310", content.valueText)
        assertEquals("steps", content.unit)
        assertEquals("30-day avg 7,512", content.subtitle)
        assertEquals(series, content.sparkline)
        assertTrue(dailySumSeries("distance", buckets).isEmpty())
    }

    private fun hrBucket(start: String, firstTime: String, lastTime: String, avg: Double) =
        MetricBucket(
            end = start,
            metrics =
                mapOf(
                    "heart_rate" to
                        BucketMetricStats(
                            avg = avg,
                            count = 12,
                            firstTime = firstTime,
                            lastTime = lastTime,
                            max = avg + 10,
                            min = avg - 10,
                        ),
                ),
            start = start,
        )

    private val hrBuckets =
        listOf(
            hrBucket("2026-12-18T00:00:00Z", "2026-12-18T00:05:00Z", "2026-12-18T05:55:00Z", 60.0),
            MetricBucket(end = "2026-12-18T12:00:00Z", metrics = emptyMap(), start = "2026-12-18T12:00:00Z"),
            hrBucket("2026-12-18T06:00:00Z", "2026-12-18T06:01:00Z", "2026-12-18T07:30:00Z", 70.0),
        )

    @Test
    fun `an averaged metric's buckets are about a fifth of the lookback in hours, at least one`() {
        assertEquals("1h", sparklineBucket(1))
        assertEquals("1h", sparklineBucket(7))
        assertEquals("6h", sparklineBucket(30))
        assertEquals("73h", sparklineBucket(365))
    }

    @Test
    fun `the newest sample time is the latest last_time of the metric, whatever the order, and null without one`() {
        assertEquals(Instant.parse("2026-12-18T07:30:00Z"), newestSampleTime("heart_rate", hrBuckets))
        assertNull(newestSampleTime("steps", hrBuckets))
        assertNull(newestSampleTime("heart_rate", emptyList()))
    }

    @Test
    fun `an averaged metric plots one point per bucket that has it, at the bucket's first sample`() {
        assertEquals(
            listOf(
                SparkPoint(parseInstantMillis("2026-12-18T00:05:00Z"), 60.0),
                SparkPoint(parseInstantMillis("2026-12-18T06:01:00Z"), 70.0),
            ),
            bucketAverageSeries("heart_rate", hrBuckets),
        )
        assertTrue(bucketAverageSeries("steps", hrBuckets).isEmpty())
    }

    @Test
    fun `an averaged metric's series ends in the latest raw sample, after the bucket averages`() {
        val tail = listOf(MetricDataPoint(time = "2026-12-18T07:30:00Z", value = 81.0))
        val series = averagedSeries("heart_rate", hrBuckets, tail)
        assertEquals(listOf(60.0, 70.0, 81.0), series.map { it.value })
        assertEquals(81.0, latestSparkPoint(series)!!.value, 0.0)
    }

    @Test
    fun `a bucket holding only the latest sample gives way to it`() {
        val buckets =
            listOf(
                hrBucket("2026-12-17T00:00:00Z", "2026-12-17T06:00:00Z", "2026-12-17T06:00:00Z", 50.0),
                hrBucket("2026-12-18T00:00:00Z", "2026-12-18T06:00:00Z", "2026-12-18T06:00:00Z", 52.0),
            )
        val tail = listOf(MetricDataPoint(time = "2026-12-18T06:00:00Z", value = 52.0))
        assertEquals(
            listOf(
                SparkPoint(parseInstantMillis("2026-12-17T06:00:00Z"), 50.0),
                SparkPoint(parseInstantMillis("2026-12-18T06:00:00Z"), 52.0),
            ),
            averagedSeries("heart_rate", buckets, tail),
        )
    }

    @Test
    fun `without the latest sample an averaged metric keeps its bucket averages`() {
        assertEquals(listOf(60.0, 70.0), averagedSeries("heart_rate", hrBuckets, emptyList()).map { it.value })
    }

    @Test
    fun `aggregation is sum for built-in summed metrics, avg for other built-ins, and a custom metric's own`() {
        val custom =
            listOf(
                CustomMetricDefinition(name = "caffeine_mg", aggregation = "sum"),
                CustomMetricDefinition(name = "mood", aggregation = "avg"),
                CustomMetricDefinition(name = "pain"),
                CustomMetricDefinition(name = "heart_rate", aggregation = "sum"),
            )
        assertEquals(MetricAggregation.sum, metricAggregation("steps", custom))
        assertEquals(MetricAggregation.sum, metricAggregation("calories_active", emptyList()))
        assertEquals(MetricAggregation.avg, metricAggregation("resting_heart_rate", custom))
        assertEquals(MetricAggregation.avg, metricAggregation("heart_rate", custom))
        assertEquals(MetricAggregation.sum, metricAggregation("caffeine_mg", custom))
        assertEquals(MetricAggregation.avg, metricAggregation("mood", custom))
        assertEquals(MetricAggregation.avg, metricAggregation("pain", custom))
        assertEquals(MetricAggregation.avg, metricAggregation("unknown", custom))

        assertFalse(needsCustomMetrics("steps"))
        assertFalse(needsCustomMetrics("resting_heart_rate"))
        assertTrue(needsCustomMetrics("caffeine_mg"))
    }

    @Test
    fun `content takes the unit from the series, else the summary, and says no data for an empty series`() {
        val points = sampleSeries(listOf(MetricDataPoint(time = "2026-12-18T06:00:00Z", value = 52.0)))
        val content = metricWidgetContent("resting_heart_rate", 30, points, "bpm", stats(unit = "x"), us)
        assertEquals("52.0", content.valueText)
        assertEquals("bpm", content.unit)
        assertEquals("↓ 2.1%", content.changeText)
        assertEquals("30-day avg 53.4", content.subtitle)
        assertEquals(1, content.sparkline.size)

        assertEquals("bpm", metricWidgetContent("resting_heart_rate", 30, points, "", stats(), us).unit)
        assertNull(metricWidgetContent("my_metric", 30, points, null, null, us).unit)

        val empty = metricWidgetContent("resting_heart_rate", 30, emptyList(), "bpm", null, us)
        assertNull(empty.valueText)
        assertNull(empty.changeText)
        assertTrue(empty.sparkline.isEmpty())
    }

    @Test
    fun `title is the configured one, else the metric's display name`() {
        assertEquals("My HR", metricWidgetTitle(SparklineCardConfig(metric = "resting_heart_rate", title = "My HR")))
        assertEquals("Resting HR", metricWidgetTitle(SparklineCardConfig(metric = "resting_heart_rate")))
        assertEquals("Resting HR", metricWidgetTitle(SparklineCardConfig(metric = "resting_heart_rate", title = " ")))
        assertEquals("mood", metricWidgetTitle(SparklineCardConfig(metric = "mood")))
    }

    @Test
    fun `lookback defaults to 30 days and the window runs from that day's start to the end of today`() {
        assertEquals(30, metricWidgetLookbackDays(SparklineCardConfig(metric = "steps")))
        assertEquals(7, metricWidgetLookbackDays(SparklineCardConfig(metric = "steps", lookbackDays = 7)))
        val window = metricWidgetWindow(30, LocalDate.of(2026, 12, 18), ZoneId.of("Europe/Stockholm"))
        assertEquals(Instant.parse("2026-11-17T23:00:00Z"), window.start)
        assertEquals(Instant.parse("2026-12-18T22:59:59.999Z"), window.end)
    }

    @Test
    fun `a configured hex colour is used, anything else falls back to the default`() {
        assertEquals(0xFF10B981.toInt(), sparklineColor("#10b981"))
        assertEquals(SPARKLINE_DEFAULT_COLOR, sparklineColor(null))
        assertEquals(SPARKLINE_DEFAULT_COLOR, sparklineColor("red"))
        assertEquals(SPARKLINE_DEFAULT_COLOR, sparklineColor("#abc"))
    }

    @Test
    fun `picker offers the built-in metrics then the custom ones, and filters by label or name`() {
        val entries = metricPickEntries(listOf(CustomMetricDefinition(name = "mood", description = "Mood")))
        assertEquals(builtinDashboardMetrics.size + 1, entries.size)
        assertEquals(MetricPickEntry("hrv_7day", "HRV (7-day)", custom = false), entries.first())
        assertEquals(MetricPickEntry("mood", "Mood", custom = true), entries.last())
        assertEquals(
            listOf("rhr_7day", "rhr_30day", "resting_heart_rate"),
            filterMetricPickEntries(entries, "resting hr").map { it.value },
        )
        assertEquals(listOf("mood"), filterMetricPickEntries(entries, "MOO").map { it.value })
        assertEquals(entries, filterMetricPickEntries(entries, "  "))
    }

    @Test
    fun `the tap opens the metric's page`() {
        assertEquals("/metric/resting_heart_rate", metricPagePath("resting_heart_rate"))
        assertEquals("/metric/my%20metric", metricPagePath("my metric"))
        assertEquals("/metric/hrv_rmssd", metricPagePath("hrv_7day"))
        assertEquals("/metric/hr_zone_2_sec", metricPagePath("zone2_weekly"))
    }

    @Test
    fun `sparkline spans the samples' time and pads the value range`() {
        val points = listOf(SparkPoint(2000, 20.0), SparkPoint(0, 10.0), SparkPoint(1000, 15.0))
        val scaled = scaleSparkline(points, 110f, 60f, 5f)
        // Sorted by time, x from the left inset to the right one.
        assertEquals(listOf(5f, 55f, 105f), scaled.map { it.x })
        // y range 10..20 padded by 1 each side → 9..21 over a 50 px plot.
        assertEquals(5f + 50f * (1 - (10.0 - 9.0) / 12.0).toFloat(), scaled[0].y, 0.001f)
        assertEquals(5f + 50f * (1 - (20.0 - 9.0) / 12.0).toFloat(), scaled[2].y, 0.001f)
    }

    @Test
    fun `a flat series sits mid-height, a flat zero series on the floor, a single point in the middle`() {
        val flat = scaleSparkline(listOf(SparkPoint(0, 70.0), SparkPoint(1000, 70.0)), 110f, 60f, 5f)
        assertEquals(30f, flat[0].y, 0.001f)
        assertEquals(30f, flat[1].y, 0.001f)

        val zeros = scaleSparkline(listOf(SparkPoint(0, 0.0), SparkPoint(1000, 0.0)), 110f, 60f, 5f)
        assertEquals(55f, zeros[0].y, 0.001f)

        val single = scaleSparkline(listOf(SparkPoint(500, 3.0)), 110f, 60f, 5f)
        assertEquals(1, single.size)
        assertEquals(55f, single[0].x, 0.001f)

        assertTrue(scaleSparkline(emptyList(), 110f, 60f, 5f).isEmpty())
    }

    @Test
    fun `downsampling averages runs of samples in time order`() {
        val points = (9 downTo 0).map { SparkPoint(it * 10L, it.toDouble()) }
        val down = downsampleSpark(points, 5)
        assertEquals(5, down.size)
        assertEquals(SparkPoint(5, 0.5), down.first())
        assertEquals(SparkPoint(85, 8.5), down.last())
        assertEquals(points.sortedBy { it.timeMillis }, downsampleSpark(points, 10))
    }

    @Test
    fun `a one-cell-high widget hides the sparkline and the average`() {
        val small = planMetricWidgetLayout(180f, 60f)
        assertEquals(false, small.showSparkline)
        assertEquals(false, small.showSubtitle)
        val tall = planMetricWidgetLayout(180f, 130f)
        assertEquals(true, tall.showSparkline)
        assertEquals(true, tall.showSubtitle)
        assertEquals(164, tall.chartWidthDp)
        assertEquals(50, tall.chartHeightDp)
    }
}
