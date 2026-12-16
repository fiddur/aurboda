package net.aurboda.ui.screens

import net.aurboda.widget.TimerSoundRun
import org.junit.Assert.assertEquals
import org.junit.Test

class TimerSoundsBridgeTest {
    private val played = mutableListOf<TimerSoundRun>()
    private val calls = mutableListOf<String>()
    private var allowed = true

    private val bridge =
        TimerSoundsBridge(
            onPlay = {
                played += it
                allowed
            },
            onAttach = { run, activity -> calls += "attach $run $activity" },
            onCancel = { calls += "cancel $it" },
        )

    private val request =
        """
        {"run_id":"a1","count_in_from_ms":1000,"start_sound_at_ms":11000,
         "timer":{"id":"sit-12","at_length":"stop","bells":[],"count_in_s":10,"count_in_ticks":false,
         "end_sound":null,"length_s":720,"start_sound":null,"vibrate":false}}
        """.trimIndent()

    @Test
    fun `play hands the run to the player and says whether it plays`() {
        assertEquals("ok", bridge.play(request))
        assertEquals("a1", played.single().run_id)
        assertEquals(11_000L, played.single().start_millis)

        allowed = false
        assertEquals("refused", bridge.play(request))
    }

    @Test
    fun `play refuses what is not a run`() {
        assertEquals("invalid", bridge.play("""{"run_id":"a1"}"""))
        assertEquals(emptyList<TimerSoundRun>(), played)
    }

    @Test
    fun `attach and cancel reach the player`() {
        bridge.attach("a1", "act-1")
        bridge.cancel("a1")
        assertEquals(listOf("attach a1 act-1", "cancel a1"), calls)
    }

    @Test
    fun `the bridge name is the one the web app reads`() {
        assertEquals("AurbodaTimer", TIMER_BRIDGE)
    }
}
