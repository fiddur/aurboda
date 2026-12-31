package net.aurboda

import android.os.SystemClock
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.espresso.web.webdriver.DriverAtoms.findElement
import androidx.test.espresso.web.webdriver.DriverAtoms.webClick
import androidx.test.espresso.web.webdriver.DriverAtoms.webScrollIntoView
import androidx.test.espresso.web.webdriver.Locator
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.Assert.fail
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.rules.TestRule
import org.junit.runner.RunWith
import org.junit.runners.model.Statement
import java.net.HttpURLConnection
import java.net.URL

/**
 * Creates passkeys in the app against the backend the emulator workflow starts
 * (.github/workflows/android-emulator.yml): signs up on the embedded signup page with a passkey,
 * then adds a second one on the embedded Settings page, where it also asks the app to confirm who is
 * there, with a provider the server does not have. Credential Manager's prompt is replaced by a
 * software authenticator ([SoftwarePasskeyCreator]); everything around it (the page, the bridge,
 * the app's RP ID check, the server's verification) is the real one. Without the `serverUrl`
 * argument it is skipped.
 */
@RunWith(AndroidJUnit4::class)
class PasskeyTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val args = InstrumentationRegistry.getArguments()
  private val screenshotDir = args.getString("screenshotDir") ?: "/sdcard/Download/aurboda-emulator"
  private val serverUrl = args.getString("serverUrl")?.trimEnd('/')
  private val authenticator = SoftwarePasskeyCreator(origin = serverUrl ?: "http://unused.invalid")

  private val softwareAuthenticator = TestRule { base, _ ->
    object : Statement() {
      override fun evaluate() {
        val previous = PasskeyCreation.creator
        PasskeyCreation.creator = authenticator
        try {
          base.evaluate()
        } finally {
          PasskeyCreation.creator = previous
        }
      }
    }
  }

  @OptIn(ExperimentalTestApi::class)
  private val compose = createAndroidComposeRule<MainActivity>(effectsOnTheMainThread())
  private val steps = EmulatorSteps(compose, instrumentation, screenshotDir, prefix = "passkey-")

  @get:Rule
  val rules: RuleChain =
    RuleChain.outerRule(grantedPermissions(instrumentation))
      .around(signedOutAtStart(instrumentation))
      .around(softwareAuthenticator)
      .around(compose)

  @Test
  fun signUpWithAPasskeyThenAddAnother() {
    assumeTrue("serverUrl argument", serverUrl != null)
    val server = serverUrl!!

    signUpWithPasskey(server)
    val madeAtSignup = authenticator.callCount
    steps.settle()
    steps.screenshot("signup-passkey-done")

    steps.dismissForeignWindow()
    compose.onAllNodes(hasText("More") and hasClickAction()).onFirst().performClick()
    compose.waitForIdle()
    compose.onAllNodes(hasText("Settings") and hasClickAction()).onFirst().performScrollTo().performClick()
    steps.settle()
    clickInPage(Locator.XPATH, "//button[normalize-space()='Add a passkey']")
    waitFor("a second passkey on the server") {
      authenticator.callCount == madeAtSignup + 1 && passkeyCount(server) == 2
    }
    steps.settle()
    steps.screenshot("settings-passkey-added")
    confirmWithUnknownProvider()
  }

  /** `window.AurbodaConfirm` reaches the app and the server, and the answer carries the id of the request. */
  private fun confirmWithUnknownProvider() = steps.inPage {
    val script =
      "var app=window.AurbodaConfirm;" +
        "if(!window.confirmAsked){" +
        "app.addEventListener('message',function(e){window.confirmReply=e.data;});" +
        "app.postMessage(JSON.stringify({id:'r1',method:'provider',provider_id:'nosuch'}));" +
        "window.confirmAsked=true;}" +
        "return window.confirmReply||'{}';"
    val reply = JSONObject(JSONTokener(steps.runInPage(script)).nextValue() as String)
    check(reply.optString("id") == "r1" && reply.getJSONObject("error").getString("code") == "failed") {
      "the app answered $reply"
    }
  }

  /**
   * The emulator can relaunch a freshly installed app mid-test, which puts it back on an empty login
   * screen; the signup is then started again, under a new username.
   */
  private fun signUpWithPasskey(server: String) {
    var failure: Throwable? = null
    repeat(SIGNUP_ATTEMPTS) { attempt ->
      try {
        openSignup(server)
        steps.settle()
        clickInPage(Locator.LINK_TEXT, "Continue without email")
        typeInPage("user", "pk" + (1..8).map { ('a'..'z').random() }.joinToString(""))
        if (attempt == 0) steps.screenshot("signup-page")
        clickInPage(Locator.XPATH, "//button[normalize-space()='Sign up with passkey']")
        compose.waitUntil(SIGNUP_TIMEOUT_MS) { isHome() }
        return
      } catch (e: Throwable) {
        failure = e
        steps.screenshot("signup-attempt-failed")
      }
    }
    throw AssertionError("signing up with a passkey did not reach Home", failure)
  }

  /**
   * Types the server URL until the server's status shows the signup button, then opens it. A relaunch
   * puts the default server back in the field, and that server offers signup too, so the button is
   * only pressed while the field holds [server].
   */
  private fun openSignup(server: String) {
    repeat(SIGNUP_ATTEMPTS) {
      leaveSignup()
      compose.onNodeWithText("Server URL").performTextReplacement(server)
      val shown = runCatching {
        compose.waitUntil(STATUS_TIMEOUT_MS) {
          compose.onAllNodes(hasText(CREATE_ACCOUNT) and hasClickAction()).fetchSemanticsNodes().isNotEmpty()
        }
      }.isSuccess
      if (shown && steps.holdsServerUrl(server)) {
        compose.onAllNodes(hasText(CREATE_ACCOUNT) and hasClickAction()).onFirst().performClick()
        val opened = runCatching {
          compose.waitUntil(STATUS_TIMEOUT_MS) {
            compose.onAllNodesWithText(BACK_TO_SIGN_IN).fetchSemanticsNodes().isNotEmpty()
          }
        }.isSuccess
        if (opened) return
      }
    }
    fail("the signup screen did not open")
  }

  private fun leaveSignup() {
    val back = compose.onAllNodes(hasText(BACK_TO_SIGN_IN) and hasClickAction())
    if (back.fetchSemanticsNodes().isEmpty()) return
    back.onFirst().performClick()
    compose.waitForIdle()
  }

  private fun isHome(): Boolean =
    compose.onAllNodes(hasText("More") and hasClickAction()).fetchSemanticsNodes().isNotEmpty()

  private fun clickInPage(locator: Locator, value: String) = steps.inPage {
    steps.webView().withElement(findElement(locator, value)).perform(webScrollIntoView()).perform(webClick())
  }

  /** Sets an input the way typing does for the page's framework: the native setter, then an input event. */
  private fun typeInPage(id: String, value: String) = steps.inPage {
    val script =
      "var e=document.getElementById(${JSONObject.quote(id)});" +
        "if(!e)throw new Error('no element');" +
        "Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSONObject.quote(value)});" +
        "e.dispatchEvent(new Event('input',{bubbles:true}));" +
        "return e.value;"
    val held = JSONTokener(steps.runInPage(script)).nextValue()
    check(held == value) { "the field holds '$held'" }
  }

  private fun waitFor(what: String, condition: () -> Boolean) {
    val deadline = SystemClock.uptimeMillis() + PASSKEY_TIMEOUT_MS
    while (!condition()) {
      if (SystemClock.uptimeMillis() > deadline) fail("timed out waiting for $what")
      steps.letRun(RETRY_MS)
    }
  }

  /** The signed-in account's passkeys as the server lists them, or -1 when it cannot be asked. */
  private fun passkeyCount(server: String): Int {
    val credentials = CredentialsManager.getCredentials(instrumentation.targetContext) ?: return -1
    return runCatching {
      val connection = URL("$server/api/webauthn/credentials").openConnection() as HttpURLConnection
      try {
        connection.setRequestProperty("Authorization", "Bearer ${credentials.authToken}")
        if (connection.responseCode != 200) return@runCatching -1
        JSONObject(connection.inputStream.bufferedReader().readText()).getJSONArray("credentials").length()
      } finally {
        connection.disconnect()
      }
    }.getOrDefault(-1)
  }

  private companion object {
    const val CREATE_ACCOUNT = "Create an account"
    const val BACK_TO_SIGN_IN = "Back to sign in"
    const val SIGNUP_ATTEMPTS = 3
    const val STATUS_TIMEOUT_MS = 30_000L
    const val SIGNUP_TIMEOUT_MS = 60_000L
    const val PASSKEY_TIMEOUT_MS = 60_000L
    const val RETRY_MS = 500L
  }
}
