package net.aurboda

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.performClick
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * Updates the app from the backend the emulator workflow starts, which by then carries a newer APK
 * (scripts/android-emulator-update-run.sh): takes the offer, waits until the download is verified, and taps
 * Install, which hands the APK to Android's installer. It stops there, since a finished install
 * would replace the app under test. The `updateVersion` argument is the version the server carries;
 * without it the test is skipped, as in the run of the other tests.
 */
@RunWith(AndroidJUnit4::class)
class UpdateTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val args = InstrumentationRegistry.getArguments()
  private val screenshotDir = args.getString("screenshotDir") ?: "/sdcard/Download/aurboda-emulator"

  @OptIn(ExperimentalTestApi::class)
  private val compose = createAndroidComposeRule<MainActivity>(effectsOnTheMainThread())
  private val steps = EmulatorSteps(compose, instrumentation, screenshotDir, prefix = "update-")

  @get:Rule
  val rules: RuleChain =
    RuleChain.outerRule(grantedPermissions(instrumentation)).around(signedOutAtStart(instrumentation)).around(compose)

  @Test
  fun updatesFromTheServer() {
    val serverUrl = args.getString("serverUrl")
    val username = args.getString("username")
    val password = args.getString("password")
    val updateVersion = args.getString("updateVersion")
    assumeTrue(
      "serverUrl, username, password and updateVersion arguments",
      serverUrl != null && username != null && password != null && updateVersion != null,
    )

    steps.logIn(serverUrl!!, username!!, password!!)
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) {
      steps.shows("Update Available") && steps.shows("version $updateVersion of the app")
    }
    steps.screenshot("available")

    tap("Update")
    compose.waitUntil(DOWNLOAD_TIMEOUT_MS) { steps.shows("Update Ready") }
    steps.screenshot("ready")

    tap("Install")
    compose.waitUntil(INSTALLER_TIMEOUT_MS) { isAnotherAppInFront() }
    steps.settle()
    steps.screenshot("installer")
    steps.dismissForeignWindow()
  }

  private fun tap(label: String) = compose.onNode(hasText(label) and hasClickAction()).performClick()

  private fun isAnotherAppInFront(): Boolean {
    val inFront = instrumentation.uiAutomation.rootInActiveWindow?.packageName ?: return false
    return inFront.toString() != instrumentation.targetContext.packageName
  }

  private companion object {
    const val DOWNLOAD_TIMEOUT_MS = 180_000L
    const val INSTALLER_TIMEOUT_MS = 30_000L
  }
}
