package net.aurboda.ble

import android.Manifest
import android.app.Application
import android.bluetooth.BluetoothGatt
import android.bluetooth.BluetoothGattCharacteristic
import android.bluetooth.BluetoothGattService
import android.bluetooth.BluetoothManager
import android.content.Context
import android.content.Intent
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import net.aurboda.CredentialsManager
import net.aurboda.LocalServer
import net.aurboda.alice
import net.aurboda.carol
import net.aurboda.installFakeAndroidKeyStore
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.annotation.Config
import java.time.Duration
import java.util.concurrent.CountDownLatch

private const val STRAP = "AA:BB:CC:DD:EE:01"
private const val BELT = "AA:BB:CC:DD:EE:02"

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SensorServiceAccountTest {
  private val context: Application = ApplicationProvider.getApplicationContext()
  private val state get() = SensorService.serviceState.value

  @Before
  fun setUp() {
    installFakeAndroidKeyStore()
    WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().build())
    shadowOf(context).grantPermissions(Manifest.permission.BLUETOOTH_CONNECT)
  }

  @After
  fun forgetState() = SensorService.updateServiceState(SensorServiceState())

  private fun signIn(credentials: CredentialsManager.Credentials) =
    CredentialsManager.saveCredentials(context, credentials.serverUrl, credentials.username, credentials.authToken)

  private fun awaitThat(condition: () -> Boolean) {
    val end = System.nanoTime() + 10_000_000_000
    while (!condition() && System.nanoTime() < end) {
      shadowOf(Looper.getMainLooper()).idle()
      Thread.sleep(10)
    }
    assertTrue(condition())
  }

  private fun toNextSync() = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(6))

  private fun serviceWithStrap(): Pair<ServiceController<SensorService>, BluetoothGatt> {
    val connect = Intent(SensorService.ACTION_CONNECT).putExtra(SensorService.EXTRA_DEVICE_ADDRESS, STRAP)
    val service = Robolectric.buildService(SensorService::class.java, connect).create().startCommand(0, 1)
    val device = (context.getSystemService(Context.BLUETOOTH_SERVICE) as BluetoothManager).adapter.getRemoteDevice(STRAP)
    val gatt = shadowOf(device).bluetoothGatts.last()
    val measurement = BluetoothGattCharacteristic(HEART_RATE_MEASUREMENT_UUID, BluetoothGattCharacteristic.PROPERTY_NOTIFY, 0)
    val heartRate = BluetoothGattService(HEART_RATE_SERVICE_UUID, BluetoothGattService.SERVICE_TYPE_PRIMARY)
    heartRate.addCharacteristic(measurement)
    shadowOf(gatt).addDiscoverableService(heartRate)
    gatt.discoverServices()
    awaitThat { state.hasConnectedDevices }
    return service to gatt
  }

  /** With 40 intervals between beats, enough for a heart rate variability. */
  private fun BluetoothGatt.measure(bpm: Int) {
    val beats = (0 until 40).flatMap { listOf((if (it % 2 == 0) 0 else 40).toByte(), 4) }
    val measurement = getService(HEART_RATE_SERVICE_UUID).getCharacteristic(HEART_RATE_MEASUREMENT_UUID)
    shadowOf(this).gattCallback.onCharacteristicChanged(this, measurement, byteArrayOf(0x10, bpm.toByte()) + beats)
    awaitThat { state.pendingSamples > 0 }
  }

  @Test
  fun `what was measured for one account is not sent as the next one's`() {
    val server = LocalServer(status = { 500 })
    signIn(alice.copy(serverUrl = server.url))
    val (service, strap) = serviceWithStrap()
    strap.measure(61)
    toNextSync()
    awaitThat { server.seen.isNotEmpty() && state.pendingSamples == 1 && state.currentHrv != null }

    signIn(carol.copy(serverUrl = server.url))
    toNextSync()
    awaitThat { state.pendingSamples == 0 }
    strap.measure(62)
    service.destroy()

    assertEquals(SensorServiceState(), state)
    Thread.sleep(500)
    assertEquals(setOf("alice-token"), server.seen.map { it.token }.toSet())
    assertEquals(setOf(61.0), server.seen.flatMap { it.numbers("beatsPerMinute") }.toSet())
  }

  @Test
  fun `a request under way when the service ends writes nothing into the next one's state`() {
    val answer = CountDownLatch(1)
    val server = LocalServer(status = { answer.await().let { 200 } })
    signIn(alice.copy(serverUrl = server.url))
    val (service, strap) = serviceWithStrap()
    strap.measure(61)
    toNextSync()
    awaitThat { server.seen.isNotEmpty() }

    signIn(carol.copy(serverUrl = server.url))
    service.destroy()
    val (next, _) = serviceWithStrap()
    answer.countDown()
    toNextSync()

    assertEquals(0, state.pendingSamples)
    assertNull(state.currentHrv)
    assertEquals(emptyList<ChartDataPoint>(), state.hrvChartHistory)
    next.destroy()
  }

  @Test
  fun `a service that knew no account when it was created sends for the one signed in by then`() {
    val server = LocalServer()
    val (service, strap) = serviceWithStrap()
    strap.measure(61)

    signIn(alice.copy(serverUrl = server.url))
    service.destroy()

    awaitThat { server.seen.any { it.token == "alice-token" && it.numbers("beatsPerMinute") == listOf(61.0) } }
  }

  private fun sensorIntents(next: () -> Intent?): List<Pair<String?, String?>> =
    generateSequence { next() }
      .filter { it.component?.className == SensorService::class.java.name }
      .map { it.action to it.getStringExtra(SensorService.EXTRA_DEVICE_ADDRESS) }
      .toList()

  private fun started() = sensorIntents { shadowOf(context).nextStartedService }

  private fun stopped() = sensorIntents { shadowOf(context).nextStoppedService }.size

  @Test
  fun `another account gets a service of its own with the same sensors, the same one keeps its`() {
    AutoReconnectPrefs.addDevice(context, SavedDevice(BELT, "Belt", SensorType.TREADMILL))
    signIn(alice)
    assertEquals("nothing starts where no sensor ran", 1 to emptyList<Any>(), stopped() to started())
    val strap = ConnectedDevice(STRAP, "Strap", SensorType.HEART_RATE)
    val running =
      SensorServiceState(isRunning = true, connectedDevices = mapOf(STRAP to DeviceState(strap)), phoneStepCounterActive = true)
    SensorService.updateServiceState(running)

    CredentialsManager.clearCredentials(context)
    signIn(alice)
    assertEquals(0 to emptyList<Any>(), stopped() to started())

    signIn(carol)
    assertEquals(1, stopped())
    assertEquals(
      listOf(
        SensorService.ACTION_AUTO_RECONNECT to null,
        SensorService.ACTION_CONNECT to STRAP,
        SensorService.ACTION_START_PHONE_STEPS to null,
      ),
      started(),
    )
  }
}
