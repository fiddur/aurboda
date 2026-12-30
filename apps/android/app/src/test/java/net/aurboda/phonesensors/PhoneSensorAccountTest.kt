package net.aurboda.phonesensors

import android.app.Application
import android.content.Context
import android.content.Intent
import android.hardware.Sensor
import android.hardware.SensorManager
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import io.ktor.client.HttpClient
import io.ktor.client.engine.mock.MockEngine
import io.ktor.client.engine.mock.respond
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import kotlinx.coroutines.runBlocking
import net.aurboda.AccountName
import net.aurboda.CredentialsManager
import net.aurboda.LocalServer
import net.aurboda.accountName
import net.aurboda.alice
import net.aurboda.carol
import net.aurboda.installFakeAndroidKeyStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSensor
import org.robolectric.shadows.ShadowSensorManager

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class PhoneSensorAccountTest {
  private val context: Application = ApplicationProvider.getApplicationContext()
  private val sensors = context.getSystemService(Context.SENSOR_SERVICE) as SensorManager

  @Before
  fun setUp() {
    installFakeAndroidKeyStore()
    WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().build())
    shadowOf(sensors).addSensor(ShadowSensor.newInstance(Sensor.TYPE_LIGHT))
    savePhoneSensorSettings(context, PhoneSensorSettings(enabled = true, kinds = setOf(PhoneSensorKind.Light.name)))
  }

  private fun signIn(credentials: CredentialsManager.Credentials) =
    CredentialsManager.saveCredentials(context, credentials.serverUrl, credentials.username, credentials.authToken)

  private fun reading(value: Double) = PhoneSensorReading(metric = "ambient_light", value = value, time = "2026-12-30T08:00:00Z")

  private fun queued(account: AccountName?): List<Double> = loadPhoneSensorQueue(context, account).map { it.value }

  private fun awaitThat(condition: () -> Boolean) {
    val end = System.nanoTime() + 10_000_000_000
    while (!condition() && System.nanoTime() < end) Thread.sleep(10)
    assertTrue(condition())
  }

  /** The recorder takes one reading, [meanwhile] while the sensor is still being read. */
  private fun record(
    lux: Float,
    meanwhile: () -> Unit = {},
    until: () -> Boolean,
  ) {
    val start = Intent(PhoneSensorService.ACTION_START)
    val service = Robolectric.buildService(PhoneSensorService::class.java, start).create().startCommand(0, 1)
    awaitThat { shadowOf(sensors).listeners.isNotEmpty() }
    meanwhile()
    shadowOf(sensors).sendSensorEventToListeners(ShadowSensorManager.createSensorEvent(1, Sensor.TYPE_LIGHT).also { it.values[0] = lux })
    awaitThat(until)
    service.destroy()
  }

  @Test
  fun `the recorder keeps each reading for the account signed in, or that last was, and sends each account its own`() {
    val server = LocalServer()
    val first = alice.copy(serverUrl = server.url)
    val second = carol.copy(serverUrl = server.url)

    signIn(first)
    CredentialsManager.clearCredentials(context)
    record(1f) { queued(first.account) == listOf(1.0) }

    signIn(second)
    record(2f) { server.seen.isNotEmpty() && queued(second.account).isEmpty() }
    assertEquals(listOf(1.0), queued(first.account))

    signIn(first)
    record(3f) { server.seen.size == 2 && queued(first.account).isEmpty() }
    assertEquals(
      listOf("carol-token" to listOf(2.0), "alice-token" to listOf(1.0, 3.0)),
      server.seen.map { it.token to it.numbers("value") },
    )
    assertEquals(emptyMap<AccountName, Int>(), waitingPhoneSensorReadings(context))
  }

  @Test
  fun `a reading under way when another account signs in is the first one's`() {
    signIn(alice)
    record(1f, meanwhile = { signIn(carol) }) { queued(alice.account) == listOf(1.0) }
    assertEquals(emptyList<Double>(), queued(carol.account))
  }

  @Test
  fun `what is sent when another account signs in goes to the first one's server and leaves only its queue`() =
    runBlocking {
      signIn(alice)
      addPhoneSensorReadings(context, alice.account, (1..1500).map { reading(it.toDouble()) })
      addPhoneSensorReadings(context, carol.account, listOf(reading(-1.0)))
      val tokens = mutableListOf<String?>()
      val client =
        HttpClient(
          MockEngine { request ->
            if (tokens.isEmpty()) {
              signIn(carol)
              movePhoneSensorReadings(context, from = accountName("http://192.168.1.5", "alice"), to = alice.account)
              addPhoneSensorReadings(context, alice.account, listOf(reading(9999.0)))
            }
            tokens += request.headers[HttpHeaders.Authorization]
            respond("{}", if (tokens.size == 1) HttpStatusCode.OK else HttpStatusCode.Unauthorized)
          },
        )
      addPhoneSensorReadings(context, accountName("http://192.168.1.5", "alice"), listOf(reading(0.0)))

      sendPhoneSensorReadings(context, client, alice)

      assertEquals(listOf("Bearer alice-token", "Bearer alice-token"), tokens)
      assertEquals(listOf(0.0) + (1001..1500).map { it.toDouble() } + 9999.0, queued(alice.account))
      assertEquals(listOf(-1.0), queued(carol.account))
    }

  private fun storeAsAnOlderVersion(hour: Int = 7) {
    val reading = """{"metric":"ambient_light","value":$hour.0,"time":"2026-12-30T0$hour:00:00Z"}"""
    context
      .getSharedPreferences("PhoneSensors", Context.MODE_PRIVATE)
      .edit()
      .putString("queue", "[$reading]")
      .putString("latest", """{"ambient_light":$reading}""")
      .commit()
  }

  private fun latestShownTo(account: AccountName): Double? {
    refreshPhoneSensorState(context, account)
    return phoneSensorState.value.latest["ambient_light"]?.value
  }

  @Test
  fun `what an older version kept is the account's that is signed in at the next reading`() {
    signIn(alice)
    storeAsAnOlderVersion()
    record(1f) { queued(alice.account) == listOf(7.0, 1.0) }
    assertEquals(emptyList<Double>(), queued(null))
  }

  @Test
  fun `what an older version kept is the last account's, or with none the first one's to sign in`() {
    storeAsAnOlderVersion()
    signIn(alice)
    assertEquals(listOf(7.0) to 7.0, queued(alice.account) to latestShownTo(alice.account))

    CredentialsManager.clearCredentials(context)
    storeAsAnOlderVersion(hour = 6)
    signIn(carol)
    assertEquals(listOf(6.0, 7.0) to 7.0, queued(alice.account) to latestShownTo(alice.account))
    assertEquals(emptyList<Double>() to null, queued(carol.account) to latestShownTo(carol.account))
  }

  @Test
  fun `a reading taken before any account is known waits for the first one`() {
    record(1f) { queued(null) == listOf(1.0) }
    assertEquals(emptyMap<AccountName, Int>(), waitingPhoneSensorReadings(context))

    signIn(carol)
    assertEquals(mapOf(carol.account to 1), waitingPhoneSensorReadings(context))
  }

  @Test
  fun `the card's state gives an account the settings, and only its own readings`() {
    val state = PhoneSensorSnapshot(account = alice.account, latest = mapOf("ambient_light" to reading(1.0)), queued = 1, soundActive = true)

    assertEquals(state, state.of(alice.account))
    assertEquals(state.copy(latest = emptyMap(), queued = 0), state.of(carol.account))
  }

  @Test
  fun `one account's readings neither push out another's nor go with them, and stay when moved to itself`() {
    addPhoneSensorReadings(context, carol.account, listOf(reading(-1.0)))
    addPhoneSensorReadings(context, alice.account, (0..PHONE_SENSOR_QUEUE_CAP).map { reading(it.toDouble()) })

    assertEquals(mapOf(alice.account to PHONE_SENSOR_QUEUE_CAP, carol.account to 1), waitingPhoneSensorReadings(context))
    assertEquals(1.0, queued(alice.account).first(), 0.0)

    movePhoneSensorReadings(context, from = carol.account, to = carol.account)
    removePhoneSensorReadings(context, alice.account)
    assertEquals(null to -1.0, latestShownTo(alice.account) to latestShownTo(carol.account))
    assertEquals(mapOf(carol.account to 1), waitingPhoneSensorReadings(context))
  }
}
