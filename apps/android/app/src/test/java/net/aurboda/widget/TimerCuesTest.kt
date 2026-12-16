package net.aurboda.widget

import net.aurboda.appJson
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** The cases of api-spec's `timers.test.ts`, with the same numbers. */
class TimerCuesTest {
    private val id = "00000000-0000-4000-8000-000000002452"

    private fun timer(
        atLength: String = TIMER_AT_LENGTH_STOP,
        bells: List<TimerBellSpec> = listOf(TimerBellSpec(TimerSoundSpec("gong", 1), every_s = 120)),
        countInS: Int = 10,
        countInTicks: Boolean = true,
        endSound: TimerSoundSpec? = TimerSoundSpec("bell", 3),
        lengthS: Int? = 720,
        name: String? = null,
        startSound: TimerSoundSpec? = TimerSoundSpec("gong", 1),
    ) = TimerSpec(
        id = id,
        at_length = atLength,
        bells = bells,
        count_in_s = countInS,
        count_in_ticks = countInTicks,
        end_sound = endSound,
        length_s = lengthS,
        name = name,
        start_sound = startSound,
        vibrate = false,
    )

    private val t0 = 1_797_408_000_000L

    private fun at(s: Double): Long = t0 + (s * 1000).toLong()

    @Test
    fun `plays Fredrik's meditation - ticks, gong, a gong every 2 min, a triple bell at 12 min`() {
        val cues = timerCues(timer()).map { listOf(it.at_s, it.kind, it.sound, it.strike) }
        assertEquals(
            listOf(
                listOf(-3.0, TimerCueKind.Tick, "tick", 1),
                listOf(-2.0, TimerCueKind.Tick, "tick", 1),
                listOf(-1.0, TimerCueKind.Tick, "tick", 1),
                listOf(0.0, TimerCueKind.Start, "gong", 1),
                listOf(120.0, TimerCueKind.Bell, "gong", 1),
                listOf(240.0, TimerCueKind.Bell, "gong", 1),
                listOf(360.0, TimerCueKind.Bell, "gong", 1),
                listOf(480.0, TimerCueKind.Bell, "gong", 1),
                listOf(600.0, TimerCueKind.Bell, "gong", 1),
                listOf(720.0, TimerCueKind.End, "bell", 1),
                listOf(721.4, TimerCueKind.End, "bell", 2),
                listOf(722.8, TimerCueKind.End, "bell", 3),
            ),
            cues,
        )
    }

    @Test
    fun `ticks only within the count-in, and only when asked`() {
        assertEquals(listOf(-2.0, -1.0), timerCues(timer(countInS = 2)).filter { it.kind == TimerCueKind.Tick }.map { it.at_s })
        assertEquals(0, timerCues(timer(countInTicks = false)).count { it.kind == TimerCueKind.Tick })
        assertEquals(0, timerCues(timer(countInS = 0)).count { it.kind == TimerCueKind.Tick })
    }

    @Test
    fun `keeps one-off bells below the length`() {
        val cues =
            timerCues(
                timer(
                    bells =
                        listOf(
                            TimerBellSpec(TimerSoundSpec("chime", 2), at_s = 300),
                            TimerBellSpec(TimerSoundSpec("chime", 1), at_s = 720),
                        ),
                ),
            )
        assertEquals(listOf(300.0 to 1, 301.1 to 2), cues.filter { it.kind == TimerCueKind.Bell }.map { it.at_s to it.strike })
    }

    @Test
    fun `rings an open-ended timer up to the horizon`() {
        val cues = timerCues(timer(atLength = TIMER_AT_LENGTH_KEEP_GOING, endSound = null, lengthS = null), horizonS = 600)
        assertEquals(listOf(120.0, 240.0, 360.0, 480.0, 600.0), cues.filter { it.kind == TimerCueKind.Bell }.map { it.at_s })
        assertEquals(0, cues.count { it.kind == TimerCueKind.End })
    }

    @Test
    fun `plays nothing for a silent timer`() {
        assertEquals(emptyList<TimerCue>(), timerCues(timer(bells = emptyList(), countInTicks = false, endSound = null, startSound = null)))
    }

    @Test
    fun `names the next bell, then the end`() {
        assertEquals(120 to TimerCueKind.Bell, timerNextCue(timer(), 0.0))
        assertEquals(240 to TimerCueKind.Bell, timerNextCue(timer(), 120.0))
        assertEquals(720 to TimerCueKind.End, timerNextCue(timer(), 650.0))
        assertNull(timerNextCue(timer(), 720.0))
    }

    @Test
    fun `counts in until the start sound is due`() {
        assertEquals(TimerPhase.CountIn(7.0), timerPhase(timer(), at(10.0), at(3.0)))
    }

    @Test
    fun `runs from the start sound`() {
        assertEquals(TimerPhase.Running(252.0, 720, 360 to TimerCueKind.Bell), timerPhase(timer(), at(10.0), at(262.0)))
    }

    @Test
    fun `is over past the length`() {
        assertEquals(TimerPhase.Over(732.0, 12.0), timerPhase(timer(), at(0.0), at(732.0)))
    }

    @Test
    fun `never ends an open-ended timer`() {
        val open = timer(atLength = TIMER_AT_LENGTH_KEEP_GOING, bells = emptyList(), endSound = null, lengthS = null)
        assertEquals(TimerPhase.Running(99999.0, null, null), timerPhase(open, at(0.0), at(99999.0)))
    }

    @Test
    fun `formats lengths`() {
        assertEquals("45 s", formatTimerLength(45))
        assertEquals("12 min", formatTimerLength(720))
        assertEquals("2 min 30 s", formatTimerLength(150))
        assertEquals("1 h 30 min", formatTimerLength(5400))
        assertEquals("1 h", formatTimerLength(3600))
    }

    @Test
    fun `summarises a timer, its name first`() {
        assertEquals("12 min · gong every 2 min", timerSummary(timer()))
        assertEquals("Morning sit", timerSummary(timer(name = "Morning sit")))
        assertEquals("20 min · keeps counting", timerSummary(timer(atLength = TIMER_AT_LENGTH_KEEP_GOING, bells = emptyList(), lengthS = 1200)))
        assertEquals("Open-ended · gong every 2 min", timerSummary(timer(atLength = TIMER_AT_LENGTH_KEEP_GOING, lengthS = null)))
        assertEquals(
            "12 min · bowl at 5 min · +1 more",
            timerSummary(
                timer(
                    bells =
                        listOf(
                            TimerBellSpec(TimerSoundSpec("bowl", 1), at_s = 300),
                            TimerBellSpec(TimerSoundSpec("bowl", 1), at_s = 600),
                        ),
                ),
            ),
        )
    }

    @Test
    fun `formats a clock like the web`() {
        assertEquals("0:07", formatTimerClock(7.9))
        assertEquals("12:00", formatTimerClock(720.0))
        assertEquals("1:02:03", formatTimerClock(3723.0))
    }

    @Test
    fun `stops at its length only with a length and at_length stop`() {
        assertTrue(timer().stopsAtLength)
        assertFalse(timer(atLength = TIMER_AT_LENGTH_KEEP_GOING).stopsAtLength)
        assertFalse(timer(lengthS = null).stopsAtLength)
    }

    @Test
    fun `decodes the API's timer, an unknown sound included`() {
        val json =
            """
            {"id":"$id","at_length":"stop","bells":[{"every_s":120,"sound":{"sound":"gong","strikes":1}},
             {"at_s":30,"sound":{"sound":"harp","strikes":2}}],"count_in_s":10,"count_in_ticks":false,
             "end_sound":{"sound":"bell","strikes":3},"length_s":720,"start_sound":null,"vibrate":true}
            """.trimIndent()
        val decoded = appJson.decodeFromString(TimerSpec.serializer(), json)
        assertEquals(720, decoded.length_s)
        assertNull(decoded.start_sound)
        assertEquals("harp", decoded.bells[1].sound.sound)
        assertTrue(decoded.vibrate)
    }
}
