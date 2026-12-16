package net.aurboda.widget

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class TimerSoundRunTest {
    private val t0 = 1_797_408_000_000L

    private val sit =
        TimerSpec(
            id = "sit-12",
            at_length = TIMER_AT_LENGTH_STOP,
            bells = listOf(TimerBellSpec(TimerSoundSpec("gong", 1), every_s = 120)),
            count_in_s = 10,
            count_in_ticks = true,
            end_sound = TimerSoundSpec("bell", 3),
            length_s = 720,
            start_sound = TimerSoundSpec("gong", 1),
            vibrate = true,
        )

    private val run = TimerSoundRun("r1", sit, count_in_from_millis = t0, start_millis = t0 + 10_000, activity_type = "meditation", record_id = "r1")

    @Test
    fun `cues are at wall-clock times from the start sound, those past skipped`() {
        val all = timerRunCues(run, t0)
        assertEquals(t0 + 7_000, all.first().atMillis)
        assertEquals(t0 + 10_000 + 722_800, all.last().atMillis)
        assertEquals(12, all.size)

        val later = timerRunCues(run, t0 + 10_000 + 120_200)
        assertEquals(t0 + 10_000 + 120_000, later.first().atMillis)
        assertEquals(TimerCueKind.Bell, later.first().cue.kind)
        assertEquals(240_000L, timerRunCues(run, t0 + 10_000 + 120_300).first().atMillis - run.start_millis)
    }

    @Test
    fun `a stop timer ends at its length and stops playing once its end has rung out`() {
        assertEquals(t0 + 730_000, timerRunLengthEnd(run))
        assertEquals(t0 + 10_000 + 722_800 + TIMER_RING_OUT_MILLIS, timerRunEnd(run))
        assertEquals(timerRunEnd(run) - t0 + 60_000, timerRunWakeLockMillis(run, t0))
    }

    @Test
    fun `a timer that keeps going plays until stopped, at most four hours`() {
        val keepGoing = run.copy(timer = sit.copy(at_length = TIMER_AT_LENGTH_KEEP_GOING))
        assertNull(timerRunLengthEnd(keepGoing))
        assertEquals(keepGoing.start_millis + 4 * 3_600_000L, timerRunEnd(keepGoing))
        assertEquals(TIMER_SOUND_MAX_MILLIS, timerRunWakeLockMillis(keepGoing, t0))
    }

    @Test
    fun `a timer that keeps going lets go of the CPU once its last cue has rung out, a stop timer when it ends`() {
        val keepGoing = run.copy(timer = sit.copy(at_length = TIMER_AT_LENGTH_KEEP_GOING))
        assertEquals(keepGoing.start_millis + 722_800 + TIMER_RING_OUT_MILLIS, timerRunWakeLockReleaseAt(keepGoing))
        val silent = keepGoing.copy(timer = sit.copy(at_length = TIMER_AT_LENGTH_KEEP_GOING, bells = emptyList(), count_in_ticks = false, start_sound = null, end_sound = null))
        assertEquals(silent.start_millis + TIMER_RING_OUT_MILLIS, timerRunWakeLockReleaseAt(silent))
        assertNull(timerRunWakeLockReleaseAt(run))
    }

    @Test
    fun `loads only the sounds it plays, and buzzes on first strikes but not ticks`() {
        assertEquals(setOf("tick", "gong", "bell"), timerRunSounds(run))
        val cues = timerCues(sit)
        assertFalse(timerCueVibrates(sit, cues.first { it.kind == TimerCueKind.Tick }))
        assertTrue(timerCueVibrates(sit, cues.first { it.kind == TimerCueKind.Start }))
        assertFalse(timerCueVibrates(sit, cues.first { it.kind == TimerCueKind.End && it.strike == 2 }))
        assertFalse(timerCueVibrates(sit.copy(vibrate = false), cues.first { it.kind == TimerCueKind.Start }))
    }

    @Test
    fun `a widget run ends when its record stops, an embedded page's run does not`() {
        val record = TimerRecord(id = "r1", widget_id = 7, activity_type = "meditation", start_millis = t0 + 10_000, timer_id = "sit-12")
        assertFalse(timerSoundRunEnded(run, listOf(record)))
        assertTrue(timerSoundRunEnded(run, listOf(record.copy(discarded = true))))
        assertTrue(timerSoundRunEnded(run, listOf(record.copy(end_millis = t0 + 60_000))))
        assertTrue(timerSoundRunEnded(run, emptyList()))
        assertFalse(timerSoundRunEnded(run.copy(record_id = null), emptyList()))
        assertFalse(timerSoundRunEnded(null, emptyList()))
    }

    @Test
    fun `a widget record's run`() {
        val record =
            TimerRecord(
                id = "r1", widget_id = 7, activity_type = "meditation", start_millis = t0 + 10_000,
                timer_id = "sit-12", count_in_from_millis = t0,
            )
        assertEquals(run, timerSoundRunOf(record, sit))
    }

    @Test
    fun `reads the embedded page's play request`() {
        val json =
            """
            {"run_id":"a1","count_in_from_ms":$t0,"start_sound_at_ms":${t0 + 10_000},"activity_type":"meditation",
             "timer":{"id":"sit-12","at_length":"stop","bells":[],"count_in_s":10,"count_in_ticks":false,
             "end_sound":null,"length_s":720,"start_sound":{"sound":"gong","strikes":1},"vibrate":false}}
            """.trimIndent()
        val parsed = parseTimerPlayRequest(json)!!
        assertEquals("a1", parsed.run_id)
        assertEquals(t0, parsed.count_in_from_millis)
        assertEquals(t0 + 10_000, parsed.start_millis)
        assertEquals(720, parsed.timer.length_s)
        assertNull(parsed.record_id)
        assertNull(parseTimerPlayRequest("{}"))
        assertNull(parseTimerPlayRequest("not json"))
    }

    @Test
    fun `the notification counts in, then names the length and the next bell`() {
        val counting = timerSoundNotice(run, "Meditation", t0 + 3_000)
        assertEquals(GET_READY_TEXT, counting.title)
        assertTrue(counting.countDown)
        assertEquals(run.start_millis, counting.chronometerMillis)

        val running = timerSoundNotice(run, "Meditation", t0 + 10_000 + 130_000)
        assertEquals("Meditation of 12:00", running.title)
        assertEquals("Next gong at 4:00", running.text)
        assertFalse(running.countDown)

        assertEquals("Ends at 12:00", timerSoundNotice(run, "Meditation", t0 + 10_000 + 650_000).text)
        val keepGoing = run.copy(timer = sit.copy(at_length = TIMER_AT_LENGTH_KEEP_GOING))
        assertEquals("Length reached at 12:00", timerSoundNotice(keepGoing, "Meditation", t0 + 10_000 + 650_000).text)
        assertEquals("Keeps counting until you stop", timerSoundNotice(keepGoing, "Meditation", t0 + 10_000 + 800_000).text)
        val bowl = run.copy(timer = sit.copy(bells = listOf(TimerBellSpec(TimerSoundSpec("bowl", 1), at_s = 300))))
        assertEquals("Next singing bowl at 5:00", timerSoundNotice(bowl, "Meditation", t0 + 20_000).text)
    }
}
