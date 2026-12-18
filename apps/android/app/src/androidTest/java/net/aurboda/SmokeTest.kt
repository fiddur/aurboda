package net.aurboda

import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * Logs in to the backend the emulator workflow starts (.github/workflows/android-emulator.yml),
 * opens every bottom tab and one embedded page, then has its token refused, with a screenshot after
 * each step. Its instrumentation arguments name the server and the user; without them it is skipped.
 */
@RunWith(AndroidJUnit4::class)
class SmokeTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val args = InstrumentationRegistry.getArguments()
  private val screenshotDir = args.getString("screenshotDir") ?: "/sdcard/Download/aurboda-emulator"

  private val compose = createAndroidComposeRule<MainActivity>()
  private val steps = EmulatorSteps(compose, instrumentation, screenshotDir)

  @get:Rule
  val rules: RuleChain =
    RuleChain.outerRule(grantedPermissions(instrumentation)).around(signedOutAtStart(instrumentation)).around(compose)

  @Test
  fun logInAndOpenEachTab() {
    val serverUrl = args.getString("serverUrl")
    val username = args.getString("username")
    val password = args.getString("password")
    assumeTrue(
      "serverUrl, username and password arguments",
      serverUrl != null && username != null && password != null,
    )

    logIn(serverUrl!!, username!!, password!!)
    steps.settle()
    steps.screenshot("home")

    for (tab in listOf("Add", "Feed", "Sync", "More")) {
      steps.dismissForeignWindow()
      compose.onAllNodes(hasText(tab) and hasClickAction()).onFirst().performClick()
      steps.settle()
      steps.screenshot(tab.lowercase())
    }

    steps.dismissForeignWindow()
    compose.onAllNodesWithText("Notifications").onFirst().performClick()
    steps.settle()
    steps.screenshot("notifications-page")

    signedOutByTheServer()
  }

  /**
   * A token the server refuses, as after a password change or reset elsewhere: coming back to the
   * app checks it and lands on the login screen with the reason.
   */
  private fun signedOutByTheServer() {
    val context = instrumentation.targetContext
    val stored = CredentialsManager.getCredentials(context) ?: error("not signed in")
    CredentialsManager.saveCredentials(context, stored.serverUrl, stored.username, "aaaa-bbbb-cccc")
    compose.activityRule.scenario.moveToState(Lifecycle.State.CREATED)
    compose.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) { steps.shows(SESSION_REFUSED_MESSAGE) }
    steps.settle()
    steps.screenshot("signed-out")
  }

  /**
   * An email at a domain with no sign-in provider (`example.invalid` does not resolve) first shows
   * the no-provider sentence, once.
   */
  private fun logIn(serverUrl: String, username: String, password: String) {
    var noProviderShown = false
    steps.logIn(serverUrl, username, password, screenshots = true, beforeAttempt = {
      noProviderShown = noProviderShown || noProviderForEmail(serverUrl)
      noProviderShown
    })
  }

  /** False when the app was relaunched before the sentence could show. */
  private fun noProviderForEmail(serverUrl: String): Boolean {
    steps.enterText(EmulatorSteps.IDENTIFIER_LABEL, "nobody@example.invalid")
    if (!steps.holdsServerUrl(serverUrl)) return false
    compose.onNode(hasText("Continue") and hasClickAction()).performClick()
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) { steps.shows(NO_PROVIDER_MESSAGE) || steps.isEmptyLoginForm() }
    if (!steps.shows(NO_PROVIDER_MESSAGE)) return false
    compose.waitForIdle()
    steps.screenshot("login-no-provider")
    return true
  }
}
