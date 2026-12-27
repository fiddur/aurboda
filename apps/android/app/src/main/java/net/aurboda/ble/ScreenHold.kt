package net.aurboda.ble

const val SCREEN_HOLD_AFTER_DROPOUT_MS = 2 * 60_000L

enum class ScreenHold { HOLD, RELEASE_AFTER_GRACE, RELEASE }

/**
 * A running service with no sensor is one that waits for a sensor to come back or counts phone
 * steps; Stop and a last Disconnect end it, so those let the screen go at once.
 */
fun screenHold(
  state: SensorServiceState,
  holding: Boolean,
): ScreenHold =
  when {
    state.hasConnectedDevices -> ScreenHold.HOLD
    holding && state.isRunning -> ScreenHold.RELEASE_AFTER_GRACE
    else -> ScreenHold.RELEASE
  }
