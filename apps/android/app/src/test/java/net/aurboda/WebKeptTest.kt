package net.aurboda

import android.app.Application
import android.os.Looper
import android.webkit.WebView
import androidx.test.core.app.ApplicationProvider
import androidx.work.Configuration
import androidx.work.testing.WorkManagerTestInitHelper
import java.io.File
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

private const val SERVER = "https://aurboda.example"
private const val OTHER_SERVER = "https://other.example"

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class WebKeptTest {
  private val context: Application = ApplicationProvider.getApplicationContext()
  private val made = mutableListOf<WebView>()

  @Before
  fun setUp() {
    installFakeAndroidKeyStore()
    WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().build())
    WebKept.createWebView = { WebView(it).also(made::add) }
    webViewWasUsed()
  }

  @After
  fun tearDown() {
    WebKept.createWebView = ::WebView
    File(context.dataDir, WEB_VIEW_DIR).delete()
  }

  private fun webViewWasUsed() = File(context.dataDir, WEB_VIEW_DIR).mkdirs()

  private fun signIn(username: String, serverUrl: String = SERVER) =
    CredentialsManager.saveCredentials(context, serverUrl, username, "$username-token")

  /** The servers whose pages were made to forget, each by a WebView of its own. */
  private fun forgotten(): List<String> {
    shadowOf(Looper.getMainLooper()).idle()
    return made.map { shadowOf(it).lastLoadDataWithBaseURL }.map {
      assertEquals(FORGET_PAGE, it.data)
      it.baseUrl
    }
  }

  private fun isDestroyed(webView: WebView) = shadowOf(webView).wasDestroyCalled()

  @Test
  fun `signing out makes the pages of the server forget`() {
    signIn("alice")
    assertEquals(emptyList<String>(), forgotten())
    CredentialsManager.clearCredentials(context)
    assertEquals(listOf("$SERVER/"), forgotten())
    assertTrue(made.single().settings.javaScriptEnabled)
  }

  @Test
  fun `so does signing in to another account, for the server of the one before, but not a new session`() {
    signIn("alice")
    signIn("alice")
    assertEquals(emptyList<String>(), forgotten())
    signIn("bob", OTHER_SERVER)
    assertEquals(listOf("$SERVER/"), forgotten())
  }

  @Test
  fun `the page goes once it says that it is done`() {
    WebKept.forget(context, SERVER)
    forgotten()
    val webView = made.single()
    val client = checkNotNull(shadowOf(webView).webChromeClient)
    client.onReceivedTitle(webView, "about:blank")
    shadowOf(Looper.getMainLooper()).idle()
    assertFalse(isDestroyed(webView))
    client.onReceivedTitle(webView, "forgotten")
    shadowOf(Looper.getMainLooper()).idle()
    assertTrue(isDestroyed(webView))
  }

  @Test
  fun `the page goes after a while when it never says so`() {
    WebKept.forget(context, SERVER)
    forgotten()
    shadowOf(Looper.getMainLooper()).idleFor(WebKept.GIVE_UP_MS - 1, TimeUnit.MILLISECONDS)
    assertFalse(isDestroyed(made.single()))
    shadowOf(Looper.getMainLooper()).idleFor(1, TimeUnit.MILLISECONDS)
    assertTrue(isDestroyed(made.single()))
  }

  @Test
  fun `no page was ever opened, so none is made`() {
    File(context.dataDir, WEB_VIEW_DIR).delete()
    WebKept.forget(context, SERVER)
    WebKept.forget(context, "no address")
    assertEquals(emptyList<String>(), forgotten())
  }

  @Test
  fun `a WebView that cannot be made does not get in the way of signing out`() {
    signIn("alice")
    WebKept.createWebView = { throw IllegalStateException("The WebView is being updated") }
    CredentialsManager.clearCredentials(context)
    shadowOf(Looper.getMainLooper()).idle()
    assertNull(CredentialsManager.getCredentials(context))
  }
}
