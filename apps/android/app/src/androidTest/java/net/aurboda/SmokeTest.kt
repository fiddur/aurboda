package net.aurboda

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelected
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.lifecycle.Lifecycle
import androidx.test.espresso.web.webdriver.DriverAtoms.findElement
import androidx.test.espresso.web.webdriver.DriverAtoms.webClick
import androidx.test.espresso.web.webdriver.DriverAtoms.webScrollIntoView
import androidx.test.espresso.web.webdriver.Locator
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import net.aurboda.api.menu.notificationsLink
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * Logs in to the backend the emulator workflow starts (.github/workflows/android-emulator.yml),
 * opens every bottom tab and one embedded page, rotates the activity on that page, follows a link
 * inside it and recreates the activity there, signs out everywhere else on it, puts another page on the bottom
 * bar there and opens it, then has its token refused, with a screenshot after each step. Its instrumentation
 * arguments name the server and the user; without them it is skipped.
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
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) { storedCredentials().tokenRenewedAt != null }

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

    staysOnThePageWhenRotated()
    staysOnThePageWhenRecreated()
    val api = EmulatorApi(serverUrl.trimEnd('/'))
    staysSignedInWhenSigningOutEverywhere(api)
    choosesTheTabs(api)
    signedOutByTheServer()
  }

  private fun storedCredentials(): CredentialsManager.Credentials =
    CredentialsManager.getCredentials(instrumentation.targetContext) ?: error("not signed in")

  private fun staysOnThePageWhenRotated() {
    val before = currentActivity()
    rotateTo(ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE, Configuration.ORIENTATION_LANDSCAPE)
    assertSame("the activity after a rotation", before, currentActivity())
    assertOnNotificationsPage()
    steps.screenshot("rotated")
    rotateTo(ActivityInfo.SCREEN_ORIENTATION_PORTRAIT, Configuration.ORIENTATION_PORTRAIT)
    compose.activityRule.scenario.onActivity {
      it.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
    }
    steps.settle()
  }

  private fun staysOnThePageWhenRecreated() {
    steps.inPage {
      steps.webView()
        .withElement(findElement(Locator.CSS_SELECTOR, "a[href='/settings#notifications']"))
        .perform(webScrollIntoView())
        .perform(webClick())
    }
    steps.settle()
    steps.assertPageUrlContains("/settings")
    compose.activityRule.scenario.recreate()
    steps.settle()
    assertMoreSelected()
    steps.assertPageUrlContains("/settings")
    steps.screenshot("recreated")
  }

  /** From the Settings page: the page hands the app the one token that still works. */
  private fun staysSignedInWhenSigningOutEverywhere(api: EmulatorApi) {
    val before = storedCredentials().authToken
    steps.inPage {
      steps.runInPage("window.confirm=function(){return true}")
      steps.webView()
        .withElement(findElement(Locator.XPATH, "//button[normalize-space()='Sign out everywhere']"))
        .perform(webScrollIntoView())
        .perform(webClick())
    }
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) { storedCredentials().authToken != before }
    steps.settle()
    assertMoreSelected()
    assertEquals(200, api.send("GET", "/auth/session", token = storedCredentials().authToken).status)
    assertEquals(401, api.send("GET", "/auth/session", token = before).status)
    steps.screenshot("signed-out-everywhere-else")
  }

  /** On the Settings page, whose picker the bar follows without the page being left. */
  private fun choosesTheTabs(api: EmulatorApi) {
    val feedPicker = "[...document.querySelectorAll('.app-tab select')].find(function(s){return s.value==='/feed'})"
    steps.inPage {
      val chosen = steps.runInPage(
        "var s=$feedPicker;if(!s||s.disabled)return false;" +
          "s.value='/strength';s.dispatchEvent(new Event('change',{bubbles:true}));return true",
      )
      check(chosen == "true") { "the picker of Tab 3 is not ready" }
    }
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) { isOnTheBar("Strength") && !isOnTheBar("Feed") }
    assertMoreSelected()
    steps.screenshot("tabs-chosen")

    compose.onNode(hasText("Strength") and hasClickAction()).performClick()
    steps.settle()
    compose.onNode(hasText("Strength") and isSelected()).assertExists()
    steps.assertPageUrlContains("/strength")
    steps.screenshot("chosen-tab")

    api.expect(
      "PATCH",
      "/user/settings",
      JSONObject().put("app_tabs", JSONObject.NULL),
      token = storedCredentials().authToken,
    )
  }

  private fun isOnTheBar(label: String): Boolean =
    compose.onAllNodes(hasText(label) and hasClickAction()).fetchSemanticsNodes().isNotEmpty()

  private fun rotateTo(requested: Int, expected: Int) {
    compose.activityRule.scenario.onActivity { it.requestedOrientation = requested }
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) {
      currentActivity().resources.configuration.orientation == expected
    }
    steps.settle()
  }

  private fun currentActivity(): MainActivity {
    lateinit var current: MainActivity
    compose.activityRule.scenario.onActivity { current = it }
    return current
  }

  private fun assertOnNotificationsPage() {
    assertMoreSelected()
    steps.assertPageUrlContains(notificationsLink.href)
  }

  private fun assertMoreSelected() {
    compose.onNode(hasText("More") and isSelected()).assertExists()
  }

  /**
   * A token the server refuses, as after a password change or reset elsewhere: coming back to the
   * app checks it and lands on the login screen with the reason.
   */
  private fun signedOutByTheServer() {
    val stored = storedCredentials()
    CredentialsManager.saveCredentials(instrumentation.targetContext, stored.serverUrl, stored.username, "aaaa-bbbb-cccc")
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
    compose.onNode(hasText("Continue") and hasClickAction()).performScrollTo().performClick()
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) { steps.shows(NO_PROVIDER_MESSAGE) || steps.isEmptyLoginForm() }
    if (!steps.shows(NO_PROVIDER_MESSAGE)) return false
    compose.waitForIdle()
    steps.screenshot("login-no-provider")
    return true
  }
}
