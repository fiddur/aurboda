package net.aurboda

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextReplacement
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
    compose.waitUntil(LOGIN_TIMEOUT_MS) {
      compose.onAllNodesWithText(SESSION_REFUSED_MESSAGE, substring = true).fetchSemanticsNodes().isNotEmpty()
    }
    steps.settle()
    steps.screenshot("signed-out")
  }

  /**
   * The two steps: the one field and Continue, then the password. An email at a domain with no
   * sign-in provider (`example.invalid` does not resolve) first shows the no-provider sentence.
   * A freshly installed app can be relaunched by a system overlay change while the emulator settles
   * (seen as the login form coming back with the default server and an empty field a few seconds
   * after a click), so every step checks the server URL is still the one typed before it sends
   * anything, and the attempt starts over when it is not.
   */
  private fun logIn(serverUrl: String, username: String, password: String) {
    var noProviderShown = false
    repeat(LOGIN_ATTEMPTS) { attempt ->
      compose.onNodeWithText("Server URL").performTextReplacement(serverUrl)
      if (!noProviderShown) {
        noProviderShown = noProviderForEmail(serverUrl)
        if (!noProviderShown) return@repeat
      }
      steps.enterText(IDENTIFIER_LABEL, username)
      if (attempt == 0) steps.screenshot("login")
      if (!holdsServerUrl(serverUrl)) return@repeat
      compose.onNode(hasText("Continue") and hasClickAction()).performClick()
      compose.waitUntil(LOGIN_TIMEOUT_MS) { isPasswordStep() || isEmptyLoginForm() }
      if (!isPasswordStep()) return@repeat
      steps.enterText("Password", password)
      if (attempt == 0) steps.screenshot("login-password")
      if (!isPasswordStep() || !holdsServerUrl(serverUrl)) return@repeat
      compose.onNode(hasText("Login") and hasClickAction()).performClick()
      compose.waitUntil(LOGIN_TIMEOUT_MS) { isHome() || isEmptyLoginForm() }
      if (isHome()) return
    }
    compose.waitUntil(LOGIN_TIMEOUT_MS) { isHome() }
  }

  /** False when the app was relaunched before the sentence could show. */
  private fun noProviderForEmail(serverUrl: String): Boolean {
    steps.enterText(IDENTIFIER_LABEL, "nobody@example.invalid")
    if (!holdsServerUrl(serverUrl)) return false
    compose.onNode(hasText("Continue") and hasClickAction()).performClick()
    compose.waitUntil(LOGIN_TIMEOUT_MS) { showsNoProvider() || isEmptyLoginForm() }
    if (!showsNoProvider()) return false
    compose.waitForIdle()
    steps.screenshot("login-no-provider")
    return true
  }

  private fun showsNoProvider(): Boolean =
    compose.onAllNodesWithText(NO_PROVIDER_MESSAGE).fetchSemanticsNodes().isNotEmpty()

  private fun holdsServerUrl(serverUrl: String): Boolean =
    compose.onAllNodesWithText("Server URL").fetchSemanticsNodes().any {
      it.config.getOrNull(SemanticsProperties.EditableText)?.text == serverUrl
    }

  private fun isHome(): Boolean = compose.onAllNodesWithText("More").fetchSemanticsNodes().isNotEmpty()

  private fun isPasswordStep(): Boolean = compose.onAllNodesWithText("Password").fetchSemanticsNodes().isNotEmpty()

  private fun isEmptyLoginForm(): Boolean =
    compose.onAllNodesWithText(IDENTIFIER_LABEL).fetchSemanticsNodes().any {
      it.config.getOrNull(SemanticsProperties.EditableText)?.text?.isEmpty() == true
    }

  private companion object {
    const val IDENTIFIER_LABEL = "Username or email"
    const val LOGIN_TIMEOUT_MS = 30_000L
    const val LOGIN_ATTEMPTS = 3
  }
}
