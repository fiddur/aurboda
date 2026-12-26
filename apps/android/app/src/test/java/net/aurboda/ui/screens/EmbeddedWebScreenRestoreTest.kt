package net.aurboda.ui.screens

import android.view.View
import android.view.ViewGroup
import android.webkit.WebView
import androidx.activity.ComponentActivity
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.webkit.WebSettingsCompat
import io.mockk.every
import io.mockk.just
import io.mockk.mockkStatic
import io.mockk.runs
import io.mockk.unmockkStatic
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class EmbeddedWebScreenRestoreTest {
    @get:Rule
    val composeTestRule = createAndroidComposeRule<ComponentActivity>()

    private val restoration = StateRestorationTester(composeTestRule)
    private val start = "https://aurboda.net/strength?embed=1"
    private var reselect: () -> Unit = {}

    @Before
    fun showStrength() {
        // Robolectric's WebView reports algorithmic darkening as supported, then throws when it is set.
        mockkStatic(WebSettingsCompat::class)
        every { WebSettingsCompat.setAlgorithmicDarkeningAllowed(any(), any()) } just runs
        restoration.setContent {
            // Not saved, as the tab's reselection count is not: a rebuilt activity starts it at 0 again.
            val reselections = remember { mutableIntStateOf(0) }
            reselect = { reselections.intValue++ }
            key(reselections.intValue) {
                EmbeddedWebScreen(url = start, baseUrl = "https://aurboda.net", username = "anna", authToken = "t")
            }
        }
    }

    @After
    fun unmock() = unmockkStatic(WebSettingsCompat::class)

    private fun webView(): WebView =
        composeTestRule.runOnIdle {
            checkNotNull(findWebView(composeTestRule.activity.window.decorView)) { "no WebView shown" }
        }

    private fun findWebView(view: View): WebView? = when (view) {
        is WebView -> view
        is ViewGroup -> (0 until view.childCount).firstNotNullOfOrNull { findWebView(view.getChildAt(it)) }
        else -> null
    }

    private fun rebuiltAfterVisiting(url: String): WebView {
        val before = webView()
        composeTestRule.runOnIdle {
            shadowOf(before).webViewClient.doUpdateVisitedHistory(before, url, false)
        }
        restoration.emulateSavedInstanceStateRestore()
        return webView().also { assertNotSame(before, it) }
    }

    private fun pressBack() = composeTestRule.runOnIdle { composeTestRule.activity.onBackPressedDispatcher.onBackPressed() }

    private fun handlesBack(): Boolean =
        composeTestRule.runOnIdle { composeTestRule.activity.onBackPressedDispatcher.hasEnabledCallbacks() }

    @Test
    fun `a rebuilt screen loads the page it was showing`() {
        val restored = rebuiltAfterVisiting("https://aurboda.net/strength/sessions/7")

        assertEquals("https://aurboda.net/strength/sessions/7?embed=1", shadowOf(restored).lastLoadedUrl)
    }

    @Test
    fun `the page comes back when the group around the screen differs in the rebuilt activity`() {
        composeTestRule.runOnIdle { reselect() }

        val restored = rebuiltAfterVisiting("https://aurboda.net/strength/sessions/7")

        assertEquals("https://aurboda.net/strength/sessions/7?embed=1", shadowOf(restored).lastLoadedUrl)
    }

    @Test
    fun `the destination's own page with its state in the query comes back, and back leaves as before`() {
        val restored = rebuiltAfterVisiting("https://aurboda.net/strength?period=2026-11")

        assertEquals("https://aurboda.net/strength?period=2026-11&embed=1", shadowOf(restored).lastLoadedUrl)
        assertFalse(handlesBack())
    }

    @Test
    fun `a rebuilt screen does not load a sign-in page again`() {
        val restored = rebuiltAfterVisiting("https://aurboda.net/login/oidc?code=x&state=y")

        assertEquals(start, shadowOf(restored).lastLoadedUrl)
        assertFalse(handlesBack())
    }

    @Test
    fun `back on a restored page goes to the destination's own page, then leaves`() {
        val restored = rebuiltAfterVisiting("https://aurboda.net/strength/sessions/7")
        assertTrue(handlesBack())

        pressBack()

        assertEquals(start, shadowOf(restored).lastLoadedUrl)
        composeTestRule.runOnIdle {
            shadowOf(restored).webViewClient.onPageFinished(restored, "https://aurboda.net/strength/sessions/7?embed=1")
        }
        assertFalse(shadowOf(restored).wasClearHistoryCalled())
        composeTestRule.runOnIdle { shadowOf(restored).webViewClient.onPageFinished(restored, start) }
        assertTrue(shadowOf(restored).wasClearHistoryCalled())
        assertFalse(handlesBack())
    }
}
