package net.aurboda.ui.screens

import android.net.ConnectivityManager
import android.net.Network
import android.net.Uri
import android.view.View
import android.view.ViewGroup
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onAllNodesWithTag
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.lifecycle.Lifecycle
import androidx.webkit.WebSettingsCompat
import io.mockk.every
import io.mockk.just
import io.mockk.mockk
import io.mockk.mockkStatic
import io.mockk.runs
import io.mockk.unmockkStatic
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowNetwork

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class EmbeddedWebScreenErrorTest {
    @get:Rule
    val composeTestRule = createAndroidComposeRule<ComponentActivity>()

    private val page = "https://aurboda.net/goals?embed=1"

    @Before
    fun showGoals() {
        // Robolectric's WebView reports algorithmic darkening as supported, then throws when it is set.
        mockkStatic(WebSettingsCompat::class)
        every { WebSettingsCompat.setAlgorithmicDarkeningAllowed(any(), any()) } just runs
        composeTestRule.setContent {
            EmbeddedWebScreen(url = page, baseUrl = "https://aurboda.net", username = "anna", authToken = "t")
        }
    }

    @After
    fun unmock() = unmockkStatic(WebSettingsCompat::class)

    private fun findWebView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { findWebView(view.getChildAt(it)) }
        else -> null
    }

    private fun webView(): WebView = checkNotNull(findWebView(composeTestRule.activity.window.decorView)) { "no WebView shown" }

    private fun request(isPage: Boolean = true): WebResourceRequest =
        mockk {
            every { isForMainFrame } returns isPage
            every { url } returns Uri.parse(page)
        }

    private fun failWithoutAnswer(isPage: Boolean = true) = composeTestRule.runOnIdle {
        val view = webView()
        val client = shadowOf(view).webViewClient
        client.onPageStarted(view, page, null)
        client.onReceivedError(view, request(isPage), mockk<WebResourceError>(relaxed = true))
        client.onPageFinished(view, page)
    }

    /** In the WebView's order: the status first, then the page that came with it. */
    private fun failWith(status: Int) {
        composeTestRule.runOnIdle {
            val view = webView()
            shadowOf(view).webViewClient.onReceivedHttpError(view, request(), WebResourceResponse("text/html", null, status, "Bad", emptyMap(), null))
        }
        load()
    }

    private fun load() = composeTestRule.runOnIdle {
        val view = webView()
        val client = shadowOf(view).webViewClient
        client.onPageStarted(view, page, null)
        client.onPageFinished(view, page)
    }

    private fun reloads(): Int = composeTestRule.runOnIdle { shadowOf(webView()).reloadInvocations }

    private val connectivity get() = composeTestRule.activity.applicationContext.getSystemService(ConnectivityManager::class.java)

    private fun listeners(): Set<ConnectivityManager.NetworkCallback> = composeTestRule.runOnIdle { shadowOf(connectivity).networkCallbacks.toSet() }

    private fun tell(change: ConnectivityManager.NetworkCallback.() -> Unit) {
        val listener = listeners().single()
        composeTestRule.runOnIdle { listener.change() }
    }

    private fun showsNoError() {
        composeTestRule.onNodeWithText("Retry").assertDoesNotExist()
        composeTestRule.onNodeWithText("Can't reach aurboda.net").assertDoesNotExist()
    }

    @Test
    fun `a page without an answer says whose, and Retry loads it again`() {
        showsNoError()
        failWithoutAnswer()
        composeTestRule.onNodeWithText("Can't reach aurboda.net").assertIsDisplayed()
        composeTestRule.onNodeWithText("Check your connection. The page loads by itself when it is back.").assertIsDisplayed()

        composeTestRule.onNodeWithText("Retry").performClick()
        assertEquals(1, reloads())
        showsNoError()
    }

    @Test
    fun `an error answer has its status, and does not wait for a network`() {
        failWith(502)
        composeTestRule.onNodeWithText("aurboda.net answered with an error (502)").assertIsDisplayed()
        composeTestRule.onNodeWithText("Try again in a while.").assertIsDisplayed()
        assertEquals(emptySet<ConnectivityManager.NetworkCallback>(), listeners())
        resumeAgain()
        assertEquals(0, reloads())
        assertEquals(true, isCovered())

        composeTestRule.onNodeWithText("Retry").performClick()
        assertEquals(1, reloads())
        load()
        showsNoError()
        assertEquals(false, isCovered())
    }

    @Test
    fun `an error answer is over when the same page is opened again and comes`() {
        failWith(502)
        load()
        showsNoError()
        assertEquals(false, isCovered())
    }

    @Test
    fun `a part of the page that fails is no error of the page`() {
        failWithoutAnswer(isPage = false)
        showsNoError()
    }

    private val networkThere: Network get() = checkNotNull(connectivity.activeNetwork)

    @Test
    fun `the page loads again when another network comes, not for the one that was there`() {
        failWithoutAnswer()
        tell { onAvailable(networkThere) }
        assertEquals(0, reloads())

        tell { onAvailable(ShadowNetwork.newInstance(77)) }
        assertEquals(1, reloads())
        assertEquals(emptySet<ConnectivityManager.NetworkCallback>(), listeners())

        failWithoutAnswer()
        composeTestRule.onNodeWithText("Can't reach aurboda.net").assertIsDisplayed()
        tell { onAvailable(networkThere) }
        assertEquals(1, reloads())
        tell { onLost(networkThere) }
        assertEquals(1, reloads())
        tell { onAvailable(networkThere) }
        assertEquals(2, reloads())
    }

    private fun resumeAgain() {
        composeTestRule.activityRule.scenario.moveToState(Lifecycle.State.STARTED)
        composeTestRule.activityRule.scenario.moveToState(Lifecycle.State.RESUMED)
    }

    @Test
    fun `the page loads again when the screen comes back, only when it failed`() {
        resumeAgain()
        assertEquals(0, reloads())
        failWithoutAnswer()
        assertEquals(0, reloads())
        resumeAgain()
        assertEquals(1, reloads())
        load()
        resumeAgain()
        assertEquals(1, reloads())
    }

    private fun isCovered(): Boolean {
        if (composeTestRule.onAllNodesWithTag(WEB_PAGE_COVER).fetchSemanticsNodes().isEmpty()) return false
        val screen = composeTestRule.onRoot().fetchSemanticsNode().boundsInRoot
        assertEquals(screen, composeTestRule.onNodeWithTag(WEB_PAGE_COVER).fetchSemanticsNode().boundsInRoot)
        return true
    }

    @Test
    fun `the WebView's own error page stays covered until another page is there`() {
        assertEquals(false, isCovered())
        failWithoutAnswer()
        assertEquals(true, isCovered())
        composeTestRule.onNodeWithText("Retry").performClick()
        assertEquals(true, isCovered())
        failWithoutAnswer()
        assertEquals(true, isCovered())
        composeTestRule.onNodeWithText("Retry").performClick()
        load()
        assertEquals(false, isCovered())
    }
}
