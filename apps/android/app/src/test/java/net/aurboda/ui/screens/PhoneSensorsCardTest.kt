package net.aurboda.ui.screens

import android.app.Application
import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorManager
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.core.app.ApplicationProvider
import net.aurboda.AccountName
import net.aurboda.alice
import net.aurboda.carol
import net.aurboda.phonesensors.PhoneSensorKind
import net.aurboda.phonesensors.PhoneSensorReading
import net.aurboda.phonesensors.PhoneSensorSettings
import net.aurboda.phonesensors.addPhoneSensorReadings
import net.aurboda.phonesensors.savePhoneSensorSettings
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowSensor

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class PhoneSensorsCardTest {
  @get:Rule
  val composeTestRule = createComposeRule()

  private val context: Application = ApplicationProvider.getApplicationContext()

  private fun record(
    account: AccountName,
    lux: Double,
  ) = addPhoneSensorReadings(context, account, listOf(PhoneSensorReading("ambient_light", lux, "2026-12-30T08:00:00Z")))

  private fun assertShown(vararg texts: String) = texts.forEach { composeTestRule.onNodeWithText(it, substring = true).assertExists() }

  private fun assertNotShown(vararg texts: String) = texts.forEach { composeTestRule.onNodeWithText(it, substring = true).assertDoesNotExist() }

  @Test
  fun `the card shows the account's own readings, as they come in`() {
    shadowOf(context.getSystemService(Context.SENSOR_SERVICE) as SensorManager).addSensor(ShadowSensor.newInstance(Sensor.TYPE_LIGHT))
    savePhoneSensorSettings(context, PhoneSensorSettings(enabled = true, kinds = setOf(PhoneSensorKind.Light.name)))
    record(alice.account, 12.0)
    var account by mutableStateOf(alice.account)

    composeTestRule.setContent { PhoneSensorsCard(account) }
    assertShown("12 lx", "1 reading waiting to be sent")

    account = carol.account
    composeTestRule.waitForIdle()
    record(alice.account, 34.0)
    composeTestRule.waitForIdle()
    assertNotShown(" lx,", "waiting to be sent")
    assertShown("Record phone sensors")

    record(carol.account, 56.0)
    composeTestRule.waitForIdle()
    assertShown("56 lx", "1 reading waiting to be sent")
    assertNotShown("once recording is on")

    savePhoneSensorSettings(context, PhoneSensorSettings(enabled = false))
    composeTestRule.waitForIdle()
    assertShown("1 reading waiting to be sent, once recording is on")
  }
}
