package net.aurboda

import android.content.ComponentName
import android.content.Intent
import android.net.ConnectivityManager
import android.os.SystemClock
import android.webkit.WebChromeClient
import android.webkit.WebView
import androidx.compose.ui.test.ExperimentalTestApi
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.json.JSONArray
import org.json.JSONObject
import org.json.JSONTokener
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.RuleChain
import org.junit.runner.RunWith
import java.util.UUID
import java.util.concurrent.atomic.AtomicReference

/**
 * Opens Goals in the app with a goal of its own, waits until the page has kept itself and what it loaded, switches
 * airplane mode on and opens it again: the page comes from the device, and says so. A page that was never opened comes
 * up too, without its data. Back online the page goes on, and logging out deletes what was kept. The server's address
 * has to count as secure in the WebView, else pages have no service worker: the workflow that runs this
 * (.github/workflows/android-emulator.yml) sees to it. Without its arguments it is skipped.
 */
@RunWith(AndroidJUnit4::class)
class OfflineTest {
  private val instrumentation = InstrumentationRegistry.getInstrumentation()
  private val args = InstrumentationRegistry.getArguments()
  private val screenshotDir = args.getString("screenshotDir") ?: "/sdcard/Download/aurboda-emulator"
  private val connectivity = instrumentation.targetContext.getSystemService(ConnectivityManager::class.java)

  @OptIn(ExperimentalTestApi::class)
  private val compose = createAndroidComposeRule<MainActivity>(effectsOnTheMainThread())
  private val steps = EmulatorSteps(compose, instrumentation, screenshotDir, prefix = "offline-")

  @get:Rule
  val rules: RuleChain =
    RuleChain.outerRule(grantedPermissions(instrumentation)).around(signedOutAtStart(instrumentation)).around(compose)

  /** Whatever happened, since the tests after this one need the network. */
  @After
  fun goOnline() {
    steps.shell("cmd connectivity airplane-mode disable")
    val deadline = SystemClock.uptimeMillis() + NETWORK_TIMEOUT_MS
    while (connectivity.activeNetwork == null && SystemClock.uptimeMillis() < deadline) Thread.sleep(500)
  }

  @Test
  fun pagesOpenInAirplaneMode() {
    val serverUrl = args.getString("serverUrl")?.trimEnd('/')
    assumeTrue("serverUrl argument", serverUrl != null)
    val server = serverUrl!!
    val (user, password) = signUpWithAGoal(EmulatorApi(server))

    steps.logIn(server, user, password)
    steps.settle()
    openPage("/goals")
    steps.inPage { assertTrue("the goal", pageText().contains(GOAL_TEXT)) }
    waitUntilKept()
    steps.runInPage("window.openedOnline=true")
    steps.screenshot("goals-online")

    leavePage()
    airplaneMode(on = true)
    openPage("/goals")
    steps.inPage {
      assertTrue("the kept goal", pageText().contains(GOAL_TEXT))
      assertTrue("the notice", noticeText().contains(NO_CONNECTION))
      assertTrue("the page was loaded anew", steps.runInPage("return window.openedOnline===undefined") == "true")
    }
    assertNotCovered()
    steps.screenshot("goals-in-airplane-mode")

    leavePage()
    openPage("/sleep")
    steps.inPage {
      assertTrue("the page's own heading", pageText().contains("Sleep Quality"))
      assertTrue("the notice", noticeText().contains(NO_CONNECTION))
    }
    assertNotCovered()
    steps.screenshot("never-opened-page")

    airplaneMode(on = false)
    steps.inPage(BACK_TIMEOUT_MS) { assertFalse("the notice, back online", noticeText().contains(NO_CONNECTION)) }
    steps.screenshot("back-online")

    assertTrue("kept before logging out", KEPT_DATABASE in databasesOf(server))
    steps.openAccountPage()
    steps.logOut()
    steps.inPage { assertFalse("kept after logging out", KEPT_DATABASE in databasesOf(server)) }
    steps.screenshot("logged-out")
  }

  /** An account of its own, so that what the page shows is this test's. */
  private fun signUpWithAGoal(api: EmulatorApi): Pair<String, String> {
    val user = "off" + (1..8).map { ('a'..'z').random() }.joinToString("")
    val password = UUID.randomUUID().toString()
    val credentials = JSONObject().put("username", user).put("password", password)
    api.expect("POST", "/signup", credentials)
    val token = api.expect("POST", "/login", credentials).getString("token")
    val goal = JSONObject()
      .put("id", UUID.randomUUID().toString())
      .put("goal_type", "metric")
      .put("metric", "steps")
      .put("min", GOAL)
      .put("window", "7d")
    api.expect("PATCH", "/user/settings", JSONObject().put("goals", JSONArray().put(goal)), token)
    return user to password
  }

  /** With the launcher's action and category, by which the test's scenario still finds the activity afterwards. */
  private fun navigate(extras: Intent.() -> Unit) {
    compose.activityRule.scenario.onActivity {
      it.startActivity(Intent.makeMainActivity(ComponentName(it, MainActivity::class.java)).apply(extras))
    }
    compose.waitForIdle()
  }

  /** As a tap on a widget or a notification does. */
  private fun openPage(path: String) {
    navigate {
      putExtra(MainActivity.EXTRA_OPEN_TAB, MainActivity.TAB_MORE)
      putExtra(MainActivity.EXTRA_MORE_PATH, path)
    }
    steps.assertPageUrlContains(path)
  }

  /** To a native screen, so that the WebView goes and the next page is loaded in a new one. */
  private fun leavePage() {
    navigate { putExtra(MainActivity.EXTRA_OPEN_TAB, MainActivity.TAB_ADD) }
    compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) {
      runCatching { steps.runInPage("return 1") }.isFailure
    }
  }

  private fun textIn(selector: String): String =
    JSONTokener(
      steps.runInPage(
        "return [...document.querySelectorAll(${JSONObject.quote(selector)})].map(function(e){return e.textContent}).join(' ')",
      ),
    ).nextValue().toString()

  private fun pageText() = textIn("main")

  private fun noticeText() = textIn(".plan-banner")

  /** The app's own error page would be there where the WebView was told that the page failed. */
  private fun assertNotCovered() {
    steps.settle()
    assertFalse("the app's error page", steps.shows("Can't reach"))
  }

  /** The page's code is about 500 files, which an emulator takes a while to fetch and store. */
  private fun waitUntilKept() = steps.inPage(FILL_TIMEOUT_MS) {
    check(steps.runInPage("return window.isSecureContext") == "true") {
      "the server's address does not count as secure in this WebView, so no page is kept (see docs/android-app.md, Emulator runs)"
    }
    val held = JSONObject(JSONTokener(steps.runInPage(WHAT_IS_KEPT)).nextValue() as String)
    val keys = held.optJSONArray("keys")?.toString().orEmpty()
    check(held.optBoolean("shell") && held.optBoolean("worker") && "userSettings" in keys && "goalsProgress" in keys) {
      "kept so far: $held"
    }
  }

  private fun airplaneMode(on: Boolean) {
    steps.shell("cmd connectivity airplane-mode ${if (on) "enable" else "disable"}")
    compose.waitUntil(NETWORK_TIMEOUT_MS) { (connectivity.activeNetwork == null) == on }
  }

  /** Asked from a page on the server's origin that the test makes itself: after logging out the app shows none. */
  private fun databasesOf(server: String): String {
    val names = AtomicReference<String?>()
    val webView = AtomicReference<WebView?>()
    instrumentation.runOnMainSync {
      webView.set(
        WebView(instrumentation.targetContext).apply {
          settings.javaScriptEnabled = true
          settings.domStorageEnabled = true
          webChromeClient = object : WebChromeClient() {
            override fun onReceivedTitle(view: WebView, title: String?) {
              if (title?.startsWith(DATABASES) == true) names.set(title)
            }
          }
          loadDataWithBaseURL("$server/", LIST_DATABASES, "text/html", "utf-8", null)
        },
      )
    }
    try {
      compose.waitUntil(EmulatorSteps.LOGIN_TIMEOUT_MS) { names.get() != null }
      return names.get().orEmpty()
    } finally {
      instrumentation.runOnMainSync { webView.get()?.destroy() }
    }
  }

  private companion object {
    const val GOAL = 12_345
    const val GOAL_TEXT = "12,345"
    const val NO_CONNECTION = "No connection to"
    const val KEPT_DATABASE = "aurboda-kept"
    const val FILL_TIMEOUT_MS = 240_000L
    const val NETWORK_TIMEOUT_MS = 60_000L
    const val BACK_TIMEOUT_MS = 90_000L
    const val DATABASES = "databases:"
    const val LIST_DATABASES =
      "<script>indexedDB.databases().then(function(all){" +
        "document.title='$DATABASES'+all.map(function(d){return d.name}).join()})</script>"

    /** Asks anew each time, and returns what the time before found: a script cannot wait. */
    const val WHAT_IS_KEPT =
      "var k=window.offlineTest=window.offlineTest||{};" +
        "k.worker=!!navigator.serviceWorker.controller;" +
        "caches.match('/offline-shell-version',{cacheName:'aurboda-shell'}).then(function(m){k.shell=!!m});" +
        "if(!k.asking){k.asking=true;var r=indexedDB.open('$KEPT_DATABASE');" +
        "r.onupgradeneeded=function(){r.transaction.abort()};" +
        "r.onerror=function(){k.asking=false};" +
        "r.onsuccess=function(){var q=r.result.transaction('answers').objectStore('answers').getAllKeys();" +
        "q.onsuccess=function(){k.keys=q.result.map(function(key){return key[1]});r.result.close();k.asking=false}}}" +
        "return JSON.stringify(k)"
  }
}
