package net.aurboda

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.os.ParcelFileDescriptor
import android.view.accessibility.AccessibilityNodeInfo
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
import org.junit.rules.TestRule
import org.junit.runner.RunWith
import org.junit.runners.model.Statement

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
  private var step = 0

  // Granted before the activity starts, so no permission dialog covers it. One Health Connect
  // permission is enough for the Sync tab not to ask (and open Health Connect's own screens); on
  // Android 14 they are platform runtime permissions, older images keep the system screen.
  private val grantNotifications = TestRule { base, _ ->
    object : Statement() {
      override fun evaluate() {
        val pkg = instrumentation.targetContext.packageName
        instrumentation.uiAutomation.grantRuntimePermission(pkg, Manifest.permission.POST_NOTIFICATIONS)
        runCatching { instrumentation.uiAutomation.grantRuntimePermission(pkg, HC_READ_STEPS) }
        base.evaluate()
      }
    }
  }

  private val compose = createAndroidComposeRule<MainActivity>()

  @get:Rule
  val rules: RuleChain = RuleChain.outerRule(grantNotifications).around(compose)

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
    settle()
    screenshot("home")

    for (tab in listOf("Add", "Feed", "Sync", "More")) {
      dismissForeignWindow()
      compose.onAllNodes(hasText(tab) and hasClickAction()).onFirst().performClick()
      settle()
      screenshot(tab.lowercase())
    }

    dismissForeignWindow()
    compose.onAllNodesWithText("Notifications").onFirst().performClick()
    settle()
    screenshot("notifications-page")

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
    settle()
    screenshot("signed-out")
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
      enterText(IDENTIFIER_LABEL, username)
      if (attempt == 0) screenshot("login")
      if (!holdsServerUrl(serverUrl)) return@repeat
      compose.onNode(hasText("Continue") and hasClickAction()).performClick()
      compose.waitUntil(LOGIN_TIMEOUT_MS) { isPasswordStep() || isEmptyLoginForm() }
      if (!isPasswordStep()) return@repeat
      enterText("Password", password)
      if (attempt == 0) screenshot("login-password")
      if (!isPasswordStep() || !holdsServerUrl(serverUrl)) return@repeat
      compose.onNode(hasText("Login") and hasClickAction()).performClick()
      compose.waitUntil(LOGIN_TIMEOUT_MS) { isHome() || isEmptyLoginForm() }
      if (isHome()) return
    }
    compose.waitUntil(LOGIN_TIMEOUT_MS) { isHome() }
  }

  /** False when the app was relaunched before the sentence could show. */
  private fun noProviderForEmail(serverUrl: String): Boolean {
    enterText(IDENTIFIER_LABEL, "nobody@example.invalid")
    if (!holdsServerUrl(serverUrl)) return false
    compose.onNode(hasText("Continue") and hasClickAction()).performClick()
    compose.waitUntil(LOGIN_TIMEOUT_MS) { showsNoProvider() || isEmptyLoginForm() }
    if (!showsNoProvider()) return false
    compose.waitForIdle()
    screenshot("login-no-provider")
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

  /** Lets an embedded page load: the WebView's work is invisible to Compose's idling. */
  private fun settle() {
    compose.waitForIdle()
    Thread.sleep(SETTLE_MS)
  }

  /**
   * The emulator's keyboard can swallow text typed while it connects (seen as an empty password and
   * a disabled Login), so type again until the field holds as many characters as were typed.
   */
  private fun enterText(label: String, value: String) {
    repeat(TYPE_ATTEMPTS) {
      compose.onNodeWithText(label).performTextReplacement(value)
      compose.waitForIdle()
      val held = compose.onNodeWithText(label).fetchSemanticsNode().config
        .getOrNull(SemanticsProperties.EditableText)?.text?.length
      if (held == value.length) return
      Thread.sleep(SETTLE_MS / 4)
    }
  }

  /**
   * The Sync tab asks for Health Connect access, which opens the system's screen over the app, and
   * a slow emulator can stack a launcher "isn't responding" dialog on top. Press back until the app
   * is in front on two checks in a row, since the system screen can open after the first one.
   */
  private fun dismissForeignWindow() {
    val ui = instrumentation.uiAutomation
    var inFront = 0
    var backs = 0
    repeat(FOREGROUND_CHECKS) {
      if (ui.rootInActiveWindow?.packageName?.toString() == instrumentation.targetContext.packageName) {
        if (++inFront == 2) return
        Thread.sleep(SETTLE_MS / 4)
      } else {
        inFront = 0
        screenshot("other-window")
        // Each back is given time to land: pressing on through a closing window leaves the app.
        if (!answerNotResponding() && backs++ < MAX_BACKS) ui.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
        Thread.sleep(SETTLE_MS)
      }
    }
  }

  /** Taps Wait on a system "isn't responding" dialog, which back does not always close. */
  private fun answerNotResponding(): Boolean {
    val root = instrumentation.uiAutomation.rootInActiveWindow ?: return false
    if (root.findAccessibilityNodeInfosByText("isn't responding").isEmpty()) return false
    var node: AccessibilityNodeInfo? = root.findAccessibilityNodeInfosByText("Wait").firstOrNull()
    while (node != null && !node.isClickable) node = node.parent
    return node?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true
  }

  private fun screenshot(name: String) {
    step++
    shell("mkdir -p $screenshotDir")
    shell("screencap -p $screenshotDir/${"%02d".format(step)}-$name.png")
  }

  private fun shell(command: String) {
    ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use {
      it.readBytes()
    }
  }

  private companion object {
    const val IDENTIFIER_LABEL = "Username or email"
    const val LOGIN_TIMEOUT_MS = 30_000L
    const val SETTLE_MS = 4_000L
    const val TYPE_ATTEMPTS = 3
    const val LOGIN_ATTEMPTS = 3
    const val FOREGROUND_CHECKS = 8
    const val MAX_BACKS = 2
    const val HC_READ_STEPS = "android.permission.health.READ_STEPS"
  }
}
