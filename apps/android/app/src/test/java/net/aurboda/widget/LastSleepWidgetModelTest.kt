package net.aurboda.widget

import java.time.Instant
import java.util.Locale
import net.aurboda.api.models.LatestSleep
import net.aurboda.api.models.SleepStageMinutes
import net.aurboda.api.models.SleepStageSegment
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.ZoneId

class LastSleepWidgetModelTest {
    private fun sleep(
        stages: List<SleepStageSegment> = emptyList(),
        totalSleepMin: Double? = 444.0,
        sleepScore: Double? = 81.6,
        restingHr: Double? = null,
        restingHrBaseline: Double? = null,
        hrv: Double? = null,
        hrvBaseline: Double? = null,
        bodyBatteryStart: Double? = null,
        bodyBatteryEnd: Double? = null,
        stageMinutes: SleepStageMinutes? = null,
    ) = LatestSleep(
        activityId = "a0000001-0000-4000-8000-000000000001",
        endTime = "2026-12-18T06:00:00Z",
        stages = stages,
        startTime = "2026-12-17T22:00:00Z",
        timeInBedMin = 480.0,
        bodyBatteryEnd = bodyBatteryEnd,
        bodyBatteryStart = bodyBatteryStart,
        hrv = hrv,
        hrvBaseline = hrvBaseline,
        restingHr = restingHr,
        restingHrBaseline = restingHrBaseline,
        sleepScore = sleepScore,
        stageMinutes = stageMinutes,
        totalSleepMin = totalSleepMin,
    )

    private fun stage(stage: Int, start: String, end: String) =
        SleepStageSegment(endTime = end, stage = stage, startTime = start)

    @Test
    fun `durations read as hours and minutes, as on the web`() {
        assertEquals("7h 24m", formatMinutesAsHM(444.0))
        assertEquals("45m", formatMinutesAsHM(45.0))
        assertEquals("8h", formatMinutesAsHM(480.0))
        assertEquals("0m", formatMinutesAsHM(0.0))
        assertEquals("1h 1m", formatMinutesAsHM(60.6))
    }

    @Test
    fun `the headline is the rounded score and the time asleep, else the time in bed`() {
        assertEquals(SleepHeadline("82", "7h 24m", "asleep"), sleepHeadline(sleep()))
        assertEquals(SleepHeadline(null, "8h", "in bed"), sleepHeadline(sleep(totalSleepMin = null, sleepScore = null)))
    }

    @Test
    fun `the time range is bedtime to wake-up on the clock of the zone`() {
        val s = sleep()
        assertEquals("23:00 – 07:00", formatSleepRange(s.startTime, s.endTime, ZoneId.of("Europe/Stockholm")))
        assertEquals("22:00 – 06:00", formatSleepRange(s.startTime, s.endTime, ZoneId.of("UTC")))
    }

    @Test
    fun `strip segments are placed along the night as fractions`() {
        val segments =
            stageStripSegments(
                sleep(
                    stages =
                        listOf(
                            stage(4, "2026-12-17T22:00:00Z", "2026-12-18T00:00:00Z"),
                            stage(5, "2026-12-18T00:00:00Z", "2026-12-18T02:00:00Z"),
                            stage(1, "2026-12-18T02:00:00Z", "2026-12-18T02:24:00Z"),
                            stage(6, "2026-12-18T04:00:00Z", "2026-12-18T06:00:00Z"),
                        ),
                ),
            )
        assertEquals(4, segments.size)
        assertEquals(StripSegment(sleepStageColor(4), 0.0, 0.25), segments[0])
        assertEquals(StripSegment(sleepStageColor(5), 0.25, 0.25), segments[1])
        assertEquals(0.5, segments[2].left, 1e-9)
        assertEquals(0.05, segments[2].width, 1e-9)
        assertEquals(0xFFF59E0B.toInt(), segments[2].color)
        assertEquals(1.0, segments[3].left + segments[3].width, 1e-9)
    }

    @Test
    fun `a stage outside bedtime to wake-up widens the night, and no stages means no strip`() {
        val segments =
            stageStripSegments(
                sleep(
                    stages =
                        listOf(
                            stage(4, "2026-12-17T21:00:00Z", "2026-12-18T01:00:00Z"),
                            stage(5, "2026-12-18T01:00:00Z", "2026-12-18T07:00:00Z"),
                        ),
                ),
            )
        assertEquals(0.0, segments[0].left, 1e-9)
        assertEquals(0.4, segments[0].width, 1e-9)
        assertEquals(1.0, segments[1].left + segments[1].width, 1e-9)
        assertTrue(stageStripSegments(sleep()).isEmpty())
    }

    @Test
    fun `an unknown stage takes the sleeping colour`() {
        assertEquals(0xFF94A3B8.toInt(), sleepStageColor(9))
        assertEquals(0xFF4338CA.toInt(), sleepStageColor(5))
    }

    @Test
    fun `the stage breakdown lists deep, light, REM and awake, or nothing`() {
        val items = stageBreakdown(SleepStageMinutes(awake = 20.0, deep = 72.0, light = 220.0, rem = 90.0))
        assertEquals(listOf("Deep", "Light", "REM", "Awake"), items.map { it.label })
        assertEquals(listOf(72.0, 220.0, 90.0, 20.0), items.map { it.minutes })
        assertTrue(stageBreakdown(null).isEmpty())
    }

    @Test
    fun `vitals show each recorded value with its difference from the 30-day average`() {
        assertEquals(
            "RHR 52 bpm ↓3 · HRV 48 ms ↑5 · Body Battery 20 → 85",
            sleepVitalsText(
                sleep(
                    restingHr = 52.2,
                    restingHrBaseline = 55.0,
                    hrv = 48.0,
                    hrvBaseline = 43.4,
                    bodyBatteryStart = 20.0,
                    bodyBatteryEnd = 85.0,
                ),
            ),
        )
        assertEquals("HRV 48 ms →", sleepVitalsText(sleep(hrv = 48.0, hrvBaseline = 48.3)))
        assertEquals("RHR 52 bpm", sleepVitalsText(sleep(restingHr = 52.0)))
        assertNull(sleepVitalsText(sleep(bodyBatteryStart = 20.0)))
    }

    @Test
    fun `a one-cell-high widget shows the headline alone, two cells show everything`() {
        val small = planLastSleepLayout(250f, 60f)
        assertFalse(small.showStrip)
        assertFalse(small.showStages)
        assertFalse(small.showVitals)
        val tall = planLastSleepLayout(250f, 120f)
        assertTrue(tall.showStrip)
        assertTrue(tall.showStages)
        assertTrue(tall.showVitals)
        assertEquals(234, tall.stripWidthDp)
    }

    private fun at(iso: String) = Instant.parse(iso).toEpochMilli()

    @Test
    fun `a kept night is last night only on the day it ended, in the phone's zone`() {
        val stockholm = ZoneId.of("Europe/Stockholm")
        assertEquals("Last night", keptSleepTitle(sleep(), at("2026-12-18T22:59:00Z"), stockholm, Locale.ENGLISH))
        assertEquals("Night to Fri", keptSleepTitle(sleep(), at("2026-12-18T23:01:00Z"), stockholm, Locale.ENGLISH))
        assertEquals("Last night", keptSleepTitle(sleep(), at("2026-12-18T23:01:00Z"), ZoneId.of("UTC"), Locale.ENGLISH))
    }

    @Test
    fun `a night is the latest one until 36 hours after its end`() {
        assertTrue(isStillLatestSleep(sleep(), at("2026-12-19T18:00:00Z")))
        assertFalse(isStillLatestSleep(sleep(), at("2026-12-19T18:00:01Z")))
    }
}
