package net.aurboda.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

class KeepAwakeBridgeTest {

    @Test
    fun `set hands each value to the callback in order`() {
        val calls = mutableListOf<Boolean>()
        val bridge = KeepAwakeBridge { calls.add(it) }

        bridge.set(true)
        bridge.set(false)

        assertEquals(listOf(true, false), calls)
    }

    @Test
    fun `the bridge name is the one the web app reads`() {
        assertEquals("AurbodaKeepAwake", KEEP_AWAKE_BRIDGE)
    }
}
