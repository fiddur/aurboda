package net.aurboda

import android.Manifest
import android.accessibilityservice.AccessibilityService
import android.app.Instrumentation
import android.os.ParcelFileDescriptor
import android.os.SystemClock
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.webkit.WebView
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.ComposeTestRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.test.performTextReplacement
import androidx.test.espresso.Espresso.onView
import androidx.test.espresso.UiController
import androidx.test.espresso.ViewAction
import androidx.test.espresso.matcher.ViewMatchers.isAssignableFrom
import androidx.test.espresso.matcher.ViewMatchers.isDisplayed
import androidx.test.espresso.web.assertion.WebViewAssertions.webMatches
import androidx.test.espresso.web.model.Atoms.getCurrentUrl
import androidx.test.espresso.web.sugar.Web.WebInteraction
import androidx.test.espresso.web.sugar.Web.onWebView
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.StandardTestDispatcher
import org.hamcrest.CoreMatchers.allOf
import org.hamcrest.CoreMatchers.containsString
import org.hamcrest.Matcher
import org.junit.rules.TestRule
import org.junit.runners.model.Statement
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.coroutines.CoroutineContext

private const val HC_READ_STEPS = "android.permission.health.READ_STEPS"

/**
 * Granted before the activity starts, so no permission dialog covers it. One Health Connect
 * permission is enough for the Sync tab not to ask (and open Health Connect's own screens); on
 * Android 14 they are platform runtime permissions, older images keep the system screen.
 */
fun grantedPermissions(instrumentation: Instrumentation): TestRule = TestRule { base, _ ->
  object : Statement() {
    override fun evaluate() {
      val pkg = instrumentation.targetContext.packageName
      instrumentation.uiAutomation.grantRuntimePermission(pkg, Manifest.permission.POST_NOTIFICATIONS)
      runCatching { instrumentation.uiAutomation.grantRuntimePermission(pkg, HC_READ_STEPS) }
      base.evaluate()
    }
  }
}

/** Signed out before the activity starts, so a test does not depend on what the one before it left. */
fun signedOutAtStart(instrumentation: Instrumentation): TestRule = TestRule { base, _ ->
  object : Statement() {
    override fun evaluate() {
      CredentialsManager.clearCredentials(instrumentation.targetContext)
      base.evaluate()
    }
  }
}

/**
 * For the Compose rule of every emulator test. By default (Compose 1.7) a request that ends on another thread can run the
 * app's effects and a whole frame there, and crash the frame the main thread is drawing. With this dispatcher they run
 * on the main thread, whenever the test moves the clock.
 */
@OptIn(ExperimentalCoroutinesApi::class)
fun effectsOnTheMainThread(): CoroutineContext = StandardTestDispatcher()

/**
 * The steps the emulator tests share: screenshots, waiting for embedded pages, typing, foreign
 * windows, logging in.
 */
class EmulatorSteps(
  private val compose: ComposeTestRule,
  private val instrumentation: Instrumentation,
  private val screenshotDir: String,
  private val prefix: String = "",
) {
  private var step = 0

  /** Lets an embedded page load: the WebView's work is invisible to Compose's idling. */
  fun settle() {
    compose.waitForIdle()
    letRun(SETTLE_MS)
  }

  /** Waits as the app would run by itself: the clock its effects run on stands still in a plain sleep. */
  fun letRun(millis: Long) {
    val end = SystemClock.uptimeMillis() + millis
    while (SystemClock.uptimeMillis() < end) {
      compose.mainClock.advanceTimeByFrame()
      Thread.sleep(FRAME_MS)
    }
  }

  /**
   * The emulator's keyboard can swallow text typed while it connects (seen as an empty password and
   * a disabled Login), so type again until the field holds as many characters as were typed.
   */
  fun enterText(label: String, value: String) {
    repeat(TYPE_ATTEMPTS) {
      compose.onNodeWithText(label).performTextReplacement(value)
      compose.waitForIdle()
      val held = compose.onNodeWithText(label).fetchSemanticsNode().config
        .getOrNull(SemanticsProperties.EditableText)?.text?.length
      if (held == value.length) return
      letRun(SETTLE_MS / 4)
    }
  }

  /**
   * Presses a button of the login form through its action; false when it is disabled. A tap can miss
   * it: after typing, the keyboard may still be closing and opening again, which moves the form.
   */
  fun press(label: String): Boolean {
    val button = compose.onNode(hasText(label) and hasClickAction())
    if (SemanticsProperties.Disabled in button.fetchSemanticsNode().config) return false
    button.performSemanticsAction(SemanticsActions.OnClick)
    return true
  }

  /**
   * The Sync tab asks for Health Connect access, which opens the system's screen over the app, and
   * a slow emulator can stack a launcher "isn't responding" dialog on top. Press back until the app
   * is in front on two checks in a row, since the system screen can open after the first one.
   */
  fun dismissForeignWindow() {
    val ui = instrumentation.uiAutomation
    var inFront = 0
    var backs = 0
    repeat(FOREGROUND_CHECKS) {
      if (ui.rootInActiveWindow?.packageName?.toString() == instrumentation.targetContext.packageName) {
        if (++inFront == 2) return
        letRun(SETTLE_MS / 4)
      } else {
        inFront = 0
        screenshot("other-window")
        // Each back is given time to land: pressing on through a closing window leaves the app.
        if (!answerNotResponding() && backs++ < MAX_BACKS) ui.performGlobalAction(AccessibilityService.GLOBAL_ACTION_BACK)
        letRun(SETTLE_MS)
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

  /**
   * The two login steps: the one field and Continue, then the password and Login, until [done]
   * holds (Home by default; a refusal sentence for a login the server turns away). [beforeAttempt]
   * runs once the server URL is typed, and false from it starts the attempt over. A freshly
   * installed app can be relaunched by a system overlay change while the emulator settles (seen as
   * the login form coming back with the default server and an empty field a few seconds after a
   * click), so every step checks the server URL is still the one typed before it sends anything,
   * and the attempt starts over when it is not: the password is never sent to another server.
   */
  fun logIn(
    serverUrl: String,
    username: String,
    password: String,
    done: () -> Boolean = { isHome() },
    screenshots: Boolean = false,
    beforeAttempt: () -> Boolean = { true },
  ) {
    repeat(LOGIN_ATTEMPTS) { attempt ->
      if (isPasswordStep()) press("Change")
      compose.onNodeWithText("Server URL").performTextReplacement(serverUrl)
      if (!beforeAttempt()) return@repeat
      enterText(IDENTIFIER_LABEL, username)
      if (screenshots && attempt == 0) screenshot("login")
      if (!holdsServerUrl(serverUrl)) return@repeat
      if (!press("Continue")) return@repeat
      compose.waitUntil(LOGIN_TIMEOUT_MS) { isPasswordStep() || isEmptyLoginForm() }
      if (!isPasswordStep()) return@repeat
      enterText("Password", password)
      if (screenshots && attempt == 0) screenshot("login-password")
      if (!isPasswordStep() || !holdsServerUrl(serverUrl)) return@repeat
      if (!press("Login")) return@repeat
      compose.waitUntil(LOGIN_TIMEOUT_MS) { done() || isEmptyLoginForm() }
      if (done()) return
    }
    compose.waitUntil(LOGIN_TIMEOUT_MS) { done() }
  }

  fun holdsServerUrl(serverUrl: String): Boolean =
    compose.onAllNodesWithText("Server URL").fetchSemanticsNodes().any {
      it.config.getOrNull(SemanticsProperties.EditableText)?.text == serverUrl
    }

  fun isHome(): Boolean = compose.onAllNodesWithText("More").fetchSemanticsNodes().isNotEmpty()

  fun shows(text: String): Boolean =
    compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty()

  fun isEmptyLoginForm(): Boolean =
    compose.onAllNodesWithText(IDENTIFIER_LABEL).fetchSemanticsNodes().any {
      it.config.getOrNull(SemanticsProperties.EditableText)?.text?.isEmpty() == true
    }

  private fun isPasswordStep(): Boolean = compose.onAllNodesWithText("Password").fetchSemanticsNodes().isNotEmpty()

  private fun displayedWebView(): Matcher<View> = allOf(isAssignableFrom(WebView::class.java), isDisplayed())

  fun webView(): WebInteraction<Void> = onWebView(displayedWebView())

  /**
   * Runs [body] as a function body in the page and returns what it returns, as JSON (`null` when it
   * throws). Espresso's `Atoms.script` evaluates a string inside the page, which the content security
   * policy refuses; the WebView's own `evaluateJavascript` is not page script.
   */
  fun runInPage(body: String): String {
    val answer = AtomicReference<String?>()
    val answered = CountDownLatch(1)
    onView(displayedWebView()).perform(
      object : ViewAction {
        override fun getConstraints(): Matcher<View> = isAssignableFrom(WebView::class.java)

        override fun getDescription(): String = "run a script in the page"

        override fun perform(uiController: UiController, view: View) {
          (view as WebView).evaluateJavascript("(function(){$body})()") {
            answer.set(it)
            answered.countDown()
          }
        }
      },
    )
    check(answered.await(SCRIPT_TIMEOUT_MS, TimeUnit.MILLISECONDS)) { "the page did not answer the script" }
    return answer.get() ?: "null"
  }

  /** Element lookups do not wait for the page to render, so a step is tried until it works. */
  fun inPage(timeoutMs: Long = PAGE_TIMEOUT_MS, action: () -> Unit) {
    val deadline = SystemClock.uptimeMillis() + timeoutMs
    while (true) {
      try {
        action()
        return
      } catch (e: Throwable) {
        if (SystemClock.uptimeMillis() > deadline) throw e
        letRun(RETRY_MS)
      }
    }
  }

  fun openAccountPage() {
    dismissForeignWindow()
    compose.onAllNodes(hasText("More") and hasClickAction()).onFirst().performClick()
    compose.waitForIdle()
    compose.onAllNodes(hasText("Account & server") and hasClickAction()).onFirst().performScrollTo().performClick()
    compose.waitForIdle()
  }

  /** From the account page. */
  fun logOut() {
    compose.onAllNodes(hasText("Log Out") and hasClickAction()).onFirst().performScrollTo().performClick()
    compose.waitUntil(LOGIN_TIMEOUT_MS) {
      compose.onAllNodesWithText(IDENTIFIER_LABEL).fetchSemanticsNodes().isNotEmpty()
    }
  }

  fun assertPageUrlContains(path: String) = inPage {
    webView().check(webMatches(getCurrentUrl(), containsString(path)))
  }

  fun screenshot(name: String) {
    step++
    shell("mkdir -p $screenshotDir")
    shell("screencap -p $screenshotDir/$prefix${"%02d".format(step)}-$name.png")
  }

  /** Runs [command] as `adb shell` does, and waits until it is done. */
  fun shell(command: String) {
    ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command)).use {
      it.readBytes()
    }
  }

  companion object {
    const val SETTLE_MS = 4_000L
    const val IDENTIFIER_LABEL = "Username or email"
    const val LOGIN_TIMEOUT_MS = 30_000L
    private const val LOGIN_ATTEMPTS = 3
    private const val PAGE_TIMEOUT_MS = 30_000L
    private const val SCRIPT_TIMEOUT_MS = 10_000L
    private const val RETRY_MS = 500L
    private const val FRAME_MS = 16L
    private const val TYPE_ATTEMPTS = 3
    private const val FOREGROUND_CHECKS = 8
    private const val MAX_BACKS = 2
  }
}
