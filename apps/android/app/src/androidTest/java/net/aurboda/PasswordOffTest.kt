package net.aurboda

import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.espresso.web.webdriver.DriverAtoms.findElement
import androidx.test.espresso.web.webdriver.DriverAtoms.webScrollIntoView
import androidx.test.espresso.web.webdriver.Locator
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.json.JSONObject
import org.junit.Assert.assertNull
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import java.util.UUID

/**
 * Turns password sign-in off on the backend the emulator workflow starts
 * (.github/workflows/android-emulator.yml) and logs in with a password twice: a password-only
 * account gets in and is shown where to add another way in, and that something of the admin's waits
 * on the phone; the admin (who has a passkey) is turned away with the server's sentence. The switch
 * is turned back on whatever happens, so the other tests of the run find it on. Its instrumentation
 * arguments name the server and the admin; without them it is skipped.
 */
@RunWith(AndroidJUnit4::class)
class PasswordOffTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val args = InstrumentationRegistry.getArguments()
  private val screenshotDir = args.getString("screenshotDir") ?: "/sdcard/Download/aurboda-emulator"
  private val serverUrl = args.getString("serverUrl")?.trimEnd('/')

  @OptIn(ExperimentalTestApi::class)
  private val compose = createAndroidComposeRule<MainActivity>(effectsOnTheMainThread())
  private val steps = EmulatorSteps(compose, instrumentation, screenshotDir, prefix = "password-off-")

  @get:Rule
  val rules: RuleChain =
    RuleChain.outerRule(grantedPermissions(instrumentation)).around(signedOutAtStart(instrumentation)).around(compose)

  @Test
  fun passwordOnlyAccountGetsInAndOthersAreTurnedAway() {
    val admin = args.getString("username")
    val adminPassword = args.getString("password")
    assumeTrue(
      "serverUrl, username and password arguments",
      serverUrl != null && admin != null && adminPassword != null,
    )
    val server = serverUrl!!
    val api = EmulatorApi(server)

    val adminToken = api.expect("POST", "/login", credentials(admin!!, adminPassword!!)).getString("token")
    givePasskey(api, server, adminToken)
    val user = "pw" + (1..8).map { ('a'..'z').random() }.joinToString("")
    val userPassword = UUID.randomUUID().toString()
    api.expect("POST", "/signup", credentials(user, userPassword))

    var failure: Throwable? = null
    try {
      setPasswordSignIn(api, adminToken, false)

      addPendingEntry(instrumentation.targetContext, waitingEntry(accountName(server, admin)))
      steps.logIn(server, user, userPassword)
      steps.settle()
      steps.inPage {
        steps.webView()
          .withElement(findElement(Locator.XPATH, "//p[contains(normalize-space(.), '$NOTICE_PART')]"))
          .perform(webScrollIntoView())
      }
      steps.screenshot("add-method")

      openAccountPage()
      compose.onNodeWithText("1 entry waits for $admin", substring = true).performScrollTo().assertExists()
      steps.screenshot("another-account-waits")
      logOut()
      steps.logIn(server, admin, adminPassword, done = { steps.shows(PASSWORD_OFF_SENTENCE) })
      compose.waitForIdle()
      assertNull("signed in although passwords are off", CredentialsManager.getCredentials(instrumentation.targetContext))
      steps.screenshot("refused")
    } catch (e: Throwable) {
      failure = e
      throw e
    } finally {
      removePendingEntriesOf(instrumentation.targetContext, accountName(server, admin))
      val restored = runCatching { setPasswordSignIn(api, adminToken, true) }.exceptionOrNull()
      if (restored != null) {
        failure?.addSuppressed(restored) ?: throw AssertionError("turning password sign-in back on failed", restored)
      }
    }
  }

  private fun credentials(username: String, password: String): JSONObject =
    JSONObject().put("username", username).put("password", password)

  private fun setPasswordSignIn(api: EmulatorApi, adminToken: String, on: Boolean) {
    api.expect("PATCH", "/admin/sign-in-settings", JSONObject().put("password_sign_in", on), adminToken)
  }

  /** Without another way in, the server refuses to turn passwords off for the admin who asks. */
  private fun givePasskey(api: EmulatorApi, server: String, token: String) {
    val options = api.expect("POST", "/webauthn/register/options", token = token).getString("options_json")
    val response = runBlocking { SoftwarePasskeyCreator(origin = server).create(instrumentation.targetContext, options) }
    api.expect("POST", "/webauthn/register/verify", JSONObject().put("response_json", response), token)
  }

  private fun waitingEntry(account: AccountName) = PendingEntry(
    data = PendingPayload.Metric(PendingMetricPayload(metric = "weight", value = 72.5, time = "2026-11-01T08:00:00Z")),
    created_at = "2026-11-01T08:00:00Z",
    account = account,
  )

  private fun openAccountPage() {
    steps.dismissForeignWindow()
    compose.onAllNodes(hasText("More") and hasClickAction()).onFirst().performClick()
    compose.waitForIdle()
    compose.onAllNodes(hasText("Account & server") and hasClickAction()).onFirst().performScrollTo().performClick()
    compose.waitForIdle()
  }

  private fun logOut() {
    compose.onAllNodes(hasText("Log Out") and hasClickAction()).onFirst().performScrollTo().performClick()
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) {
      compose.onAllNodesWithText(EmulatorSteps.IDENTIFIER_LABEL).fetchSemanticsNodes().isNotEmpty()
    }
  }

  private companion object {
    const val NOTICE_PART = "Add a passkey or link a sign-in provider now."
    const val PASSWORD_OFF_SENTENCE = "Password sign-in is turned off on this server."
  }
}
