package net.aurboda.widget

import net.aurboda.api.models.LatestSleep
import net.aurboda.api.models.SleepStageMinutes
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToInt

/**
 * Sleep stage colours by Health Connect stage (1 Awake, 2 Sleeping, 3 Out of
 * bed, 4 Light, 5 Deep, 6 REM) — `SLEEP_STAGE_COLORS` in `apps/web/src/theme.ts`.
 */
val SLEEP_STAGE_COLORS: Map<Int, Int> =
    mapOf(
        1 to 0xFFF59E0B.toInt(),
        2 to 0xFF94A3B8.toInt(),
        3 to 0xFF9CA3AF.toInt(),
        4 to 0xFF93C5FD.toInt(),
        5 to 0xFF4338CA.toInt(),
        6 to 0xFF7C3AED.toInt(),
    )

/** A stage's colour; an unknown stage gets the generic "sleeping" one, as on the web. */
fun sleepStageColor(stage: Int): Int = SLEEP_STAGE_COLORS[stage] ?: SLEEP_STAGE_COLORS.getValue(2)

/** The widget's title: the Last night card's default; a widget has no settings of its own. */
const val LAST_SLEEP_TITLE = "Last night"

/** How long after its end `GET /latest-sleep` still answers with a sleep. */
private const val LATEST_SLEEP_MAX_AGE_MILLIS = 36L * 60 * 60 * 1000

/** Whether the server would still give a kept [sleep] as the latest one, had no newer been recorded. */
fun isStillLatestSleep(sleep: LatestSleep, now: Long): Boolean = now - parseInstantMillis(sleep.endTime) <= LATEST_SLEEP_MAX_AGE_MILLIS

/** "Last night" for a kept night that ended today, else "Night to Wed". */
fun keptSleepTitle(sleep: LatestSleep, now: Long, zone: ZoneId, locale: Locale = Locale.getDefault()): String {
    val end = Instant.ofEpochMilli(parseInstantMillis(sleep.endTime)).atZone(zone)
    if (end.toLocalDate() == Instant.ofEpochMilli(now).atZone(zone).toLocalDate()) return LAST_SLEEP_TITLE
    return "Night to ${DateTimeFormatter.ofPattern("EEE", locale).format(end)}"
}

/** "7h 24m", "45m", "8h" — `formatMinutesAsHM` on the web, on whole minutes. */
fun formatMinutesAsHM(minutes: Double): String {
    val total = minutes.roundToInt().coerceAtLeast(0)
    val h = total / 60
    val m = total % 60
    if (h == 0) return "${m}m"
    return if (m > 0) "${h}h ${m}m" else "${h}h"
}

/** "23:12 – 07:05", bedtime to wake-up in [zone]. */
fun formatSleepRange(startTime: String, endTime: String, zone: ZoneId): String {
    val fmt = DateTimeFormatter.ofPattern("HH:mm").withZone(zone)
    val start = fmt.format(Instant.ofEpochMilli(parseInstantMillis(startTime)))
    val end = fmt.format(Instant.ofEpochMilli(parseInstantMillis(endTime)))
    return "$start – $end"
}

/** The big line: the rounded score (when there is one) and the night's length, asleep when known, else in bed. */
data class SleepHeadline(val score: String?, val duration: String, val durationLabel: String)

fun sleepHeadline(sleep: LatestSleep): SleepHeadline =
    SleepHeadline(
        score = sleep.sleepScore?.roundToInt()?.toString(),
        duration = formatMinutesAsHM(sleep.totalSleepMin ?: sleep.timeInBedMin),
        durationLabel = if (sleep.totalSleepMin != null) "asleep" else "in bed",
    )

/** One stage segment of the strip: [left] and [width] are fractions (0–1) of the night. */
data class StripSegment(val color: Int, val left: Double, val width: Double)

/**
 * Stage segments positioned along the night — `stageStripSegments` on the web,
 * as fractions instead of percent. The night spans bedtime to wake-up, widened
 * to any stage that sticks out.
 */
fun stageStripSegments(sleep: LatestSleep): List<StripSegment> {
    if (sleep.stages.isEmpty()) return emptyList()
    val from = minOf(parseInstantMillis(sleep.startTime), sleep.stages.minOf { parseInstantMillis(it.startTime) })
    val to = maxOf(parseInstantMillis(sleep.endTime), sleep.stages.maxOf { parseInstantMillis(it.endTime) })
    val span = (to - from).toDouble()
    if (span <= 0) return emptyList()
    return sleep.stages.map { s ->
        val start = parseInstantMillis(s.startTime)
        val end = parseInstantMillis(s.endTime)
        StripSegment(sleepStageColor(s.stage), (start - from) / span, (end - start) / span)
    }
}

data class StageBreakdownItem(val color: Int, val label: String, val minutes: Double)

/** Minutes per stage in the web card's order; empty without stage minutes. */
fun stageBreakdown(minutes: SleepStageMinutes?): List<StageBreakdownItem> =
    if (minutes == null) {
        emptyList()
    } else {
        listOf(
            StageBreakdownItem(sleepStageColor(5), "Deep", minutes.deep),
            StageBreakdownItem(sleepStageColor(4), "Light", minutes.light),
            StageBreakdownItem(sleepStageColor(6), "REM", minutes.rem),
            StageBreakdownItem(sleepStageColor(1), "Awake", minutes.awake),
        )
    }

/** "↑3", "↓2" or "→": the difference from the 30-day average in whole units; null without one of the two. */
fun sleepDeltaText(value: Double?, reference: Double?): String? {
    if (value == null || reference == null) return null
    val diff = (value - reference).roundToInt()
    return when {
        diff > 0 -> "↑$diff"
        diff < 0 -> "↓${abs(diff)}"
        else -> "→"
    }
}

/**
 * "RHR 52 bpm ↓3 · HRV 48 ms ↑5 · Body Battery 20 → 85": the web card's vitals
 * on one line, each only when recorded; null when none is.
 */
fun sleepVitalsText(sleep: LatestSleep): String? {
    val parts = mutableListOf<String>()
    sleep.restingHr?.let { hr ->
        parts.add(listOfNotNull("RHR ${hr.roundToInt()} bpm", sleepDeltaText(hr, sleep.restingHrBaseline)).joinToString(" "))
    }
    sleep.hrv?.let { hrv ->
        parts.add(listOfNotNull("HRV ${hrv.roundToInt()} ms", sleepDeltaText(hrv, sleep.hrvBaseline)).joinToString(" "))
    }
    val batteryStart = sleep.bodyBatteryStart
    val batteryEnd = sleep.bodyBatteryEnd
    if (batteryStart != null && batteryEnd != null) {
        parts.add("Body Battery ${batteryStart.roundToInt()} → ${batteryEnd.roundToInt()}")
    }
    return if (parts.isEmpty()) null else parts.joinToString(" · ")
}

/** Widget-internal geometry, in dp. */
object LastSleepWidgetGeometry {
    const val PADDING = 8
    const val STRIP_HEIGHT = 10
    const val MIN_HEIGHT_FOR_STRIP = 76
    const val MIN_HEIGHT_FOR_STAGES = 92
    const val MIN_HEIGHT_FOR_VITALS = 106
}

data class LastSleepWidgetLayout(
    val showStrip: Boolean,
    val showStages: Boolean,
    val showVitals: Boolean,
    val stripWidthDp: Int,
)

/**
 * What fits under the title and the score/duration line: the stage strip, then
 * the minutes per stage, then the vitals, each needing a little more height. A
 * one-cell-high widget shows the headline alone; two cells show everything.
 */
fun planLastSleepLayout(widthDp: Float, heightDp: Float): LastSleepWidgetLayout {
    val g = LastSleepWidgetGeometry
    return LastSleepWidgetLayout(
        showStrip = heightDp >= g.MIN_HEIGHT_FOR_STRIP,
        showStages = heightDp >= g.MIN_HEIGHT_FOR_STAGES,
        showVitals = heightDp >= g.MIN_HEIGHT_FOR_VITALS,
        stripWidthDp = (widthDp - 2 * g.PADDING).toInt().coerceAtLeast(40),
    )
}
