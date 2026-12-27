package net.aurboda.ble

import org.junit.Assert.assertEquals
import org.junit.Test

class ScreenHoldTest {
  private val strap = ConnectedDevice(address = "AA:01", name = "Polar H10", type = SensorType.HEART_RATE)
  private val connected =
    SensorServiceState(isRunning = true, connectedDevices = mapOf(strap.address to DeviceState(device = strap)))
  private val waiting = SensorServiceState(isRunning = true, connectingDevices = setOf(strap.address))

  @Test
  fun `a connected sensor holds the screen`() {
    assertEquals(ScreenHold.HOLD, screenHold(connected, holding = false))
    assertEquals(ScreenHold.HOLD, screenHold(connected, holding = true))
  }

  @Test
  fun `a sensor that dropped while the service runs on holds the screen for the grace`() {
    assertEquals(ScreenHold.RELEASE_AFTER_GRACE, screenHold(waiting, holding = true))
  }

  @Test
  fun `waiting for a sensor that was never connected does not hold the screen`() {
    assertEquals(ScreenHold.RELEASE, screenHold(waiting, holding = false))
  }

  @Test
  fun `a stopped service lets the screen go at once`() {
    assertEquals(ScreenHold.RELEASE, screenHold(SensorServiceState(), holding = true))
    assertEquals(ScreenHold.RELEASE, screenHold(SensorServiceState(), holding = false))
  }
}
