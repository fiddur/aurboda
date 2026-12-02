package net.aurboda.ble

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AutoReconnectPrefsTest {
    private val strap = SavedDevice(address = "AA:BB:CC:DD:EE:01", name = "Polar H10", type = SensorType.HEART_RATE)
    private val pod = SavedDevice(address = "AA:BB:CC:DD:EE:02", name = "Runpod", type = SensorType.RUNNING_SPEED_CADENCE)
    private lateinit var context: Context

    @Before
    fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        AutoReconnectPrefs.addDevice(context, strap)
        AutoReconnectPrefs.addDevice(context, pod)
    }

    @Test
    fun `saved devices reconnect while nothing is paused`() {
        assertTrue(AutoReconnectPrefs.shouldAutoReconnect(context, strap.address))
        assertEquals(listOf(strap, pod), AutoReconnectPrefs.getDevicesToReconnect(context))
    }

    @Test
    fun `an explicit disconnect pauses reconnect but keeps the switch on`() {
        AutoReconnectPrefs.pause(context, strap.address)

        assertFalse(AutoReconnectPrefs.shouldAutoReconnect(context, strap.address))
        assertTrue(AutoReconnectPrefs.isAutoReconnectEnabled(context, strap.address))
        assertEquals(listOf(pod), AutoReconnectPrefs.getDevicesToReconnect(context))
    }

    @Test
    fun `connecting again resumes reconnect`() {
        AutoReconnectPrefs.pause(context, strap.address)
        AutoReconnectPrefs.resume(context, strap.address)

        assertTrue(AutoReconnectPrefs.shouldAutoReconnect(context, strap.address))
        assertEquals(emptySet<String>(), AutoReconnectPrefs.getPausedAddresses(context))
    }

    @Test
    fun `turning the switch off forgets the pause`() {
        AutoReconnectPrefs.pause(context, strap.address)
        AutoReconnectPrefs.removeDevice(context, strap.address)
        AutoReconnectPrefs.addDevice(context, strap)

        assertTrue(AutoReconnectPrefs.shouldAutoReconnect(context, strap.address))
    }

    @Test
    fun `a device without the switch on never reconnects, paused or not`() {
        assertFalse(AutoReconnectPrefs.shouldAutoReconnect(context, "AA:BB:CC:DD:EE:03"))
    }

    @Test
    fun `pausing a device without the switch on stores nothing`() {
        AutoReconnectPrefs.pause(context, "AA:BB:CC:DD:EE:03")

        assertEquals(emptySet<String>(), AutoReconnectPrefs.getPausedAddresses(context))
    }

    @Test
    fun `reconnect targets leave out paused addresses`() {
        assertEquals(listOf(pod), reconnectTargets(listOf(strap, pod), setOf(strap.address, "other")))
        assertEquals(listOf(strap, pod), reconnectTargets(listOf(strap, pod), emptySet()))
    }
}
