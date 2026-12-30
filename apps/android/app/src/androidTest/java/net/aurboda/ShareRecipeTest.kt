package net.aurboda

import android.content.Intent
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isSelected
import androidx.compose.ui.test.junit4.AndroidComposeTestRule
import androidx.test.espresso.web.webdriver.DriverAtoms.findElement
import androidx.test.espresso.web.webdriver.Locator
import androidx.test.ext.junit.rules.ActivityScenarioRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith

/**
 * Shares a page to the app while signed out: the login screen comes first, then the share page with the
 * address. A second share reaches the running app. Its instrumentation arguments name the server and the
 * user (.github/workflows/android-emulator.yml); without them it is skipped.
 */
@RunWith(AndroidJUnit4::class)
class ShareRecipeTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val args = InstrumentationRegistry.getArguments()
  private val screenshotDir = args.getString("screenshotDir") ?: "/sdcard/Download/aurboda-emulator"

  @OptIn(ExperimentalTestApi::class)
  private val compose =
    AndroidComposeTestRule(
      ActivityScenarioRule<MainActivity>(share("Moon buns https://first.example/r/buns")),
      effectsOnTheMainThread(),
    ) { currentActivity(it) }
  private val steps = EmulatorSteps(compose, instrumentation, screenshotDir, prefix = "share-")

  @get:Rule
  val rules: RuleChain =
    RuleChain.outerRule(grantedPermissions(instrumentation)).around(signedOutAtStart(instrumentation)).around(compose)

  @Test
  fun aSharedPageOpensTheSharePage() {
    val serverUrl = args.getString("serverUrl")
    val username = args.getString("username")
    val password = args.getString("password")
    assumeTrue(
      "serverUrl, username and password arguments",
      serverUrl != null && username != null && password != null,
    )
    assertOfferedForSharedText()

    steps.logIn(serverUrl!!, username!!, password!!)
    steps.settle()
    assertOnSharePage("first.example")
    steps.screenshot("after-login")

    val activity = currentActivity(compose.activityRule)
    instrumentation.runOnMainSync { activity.startActivity(share("https://second.example/r/soup")) }
    steps.settle()
    assertOnSharePage("second.example")
    steps.screenshot("while-running")
  }

  private fun share(text: String): Intent =
    Intent(instrumentation.targetContext, MainActivity::class.java)
      .setAction(Intent.ACTION_SEND)
      .setType("text/plain")
      .putExtra(Intent.EXTRA_TEXT, text)

  private fun currentActivity(rule: ActivityScenarioRule<MainActivity>): MainActivity {
    lateinit var current: MainActivity
    rule.scenario.onActivity { current = it }
    return current
  }

  private fun assertOfferedForSharedText() {
    val context = instrumentation.targetContext
    val implicit = Intent(Intent.ACTION_SEND).setType("text/plain").setPackage(context.packageName)
    val offered = context.packageManager.queryIntentActivities(implicit, 0).map { it.activityInfo.name }
    assertEquals(listOf(MainActivity::class.java.name), offered)
  }

  private fun assertOnSharePage(host: String) {
    compose.onNode(hasText("More") and isSelected()).assertExists()
    steps.assertPageUrlContains("/meals/share")
    steps.assertPageUrlContains(host)
    steps.inPage { steps.webView().withElement(findElement(Locator.CSS_SELECTOR, ".shared-recipe select")) }
  }
}
