package net.aurboda.ui.screens

import org.junit.Assert.assertEquals
import org.junit.Test

class MenuChangedBridgeTest {
    @Test
    fun `each call says that the menu changed`() {
        var calls = 0
        val bridge = MenuChangedBridge { calls++ }
        bridge.changed()
        bridge.changed()
        assertEquals(2, calls)
    }

    @Test
    fun `is the name the web app looks for`() {
        assertEquals("AurbodaMenu", MENU_BRIDGE)
    }
}
