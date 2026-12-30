package net.aurboda.ui.screens

import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import net.aurboda.AppScreen
import net.aurboda.AppState
import net.aurboda.CredentialsManager
import net.aurboda.DeepLink
import net.aurboda.MainTab
import net.aurboda.MoreDestination
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * The More tab wired to a real [AppState], as [net.aurboda.AurbodaApp] wires it:
 * the bottom-bar More button has to reach the hub from a sub-page, not just from
 * another tab.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class MoreNavigationUiTest {
    @get:Rule
    val composeTestRule = createComposeRule()

    private val credentials =
        CredentialsManager.Credentials(
            serverUrl = "https://example.com",
            username = "tester",
            authToken = "token",
        )

    private fun setContent(): AppState {
        val appState =
            AppState(
                context = ApplicationProvider.getApplicationContext(),
                initialScreen = AppScreen.Main,
                initialTab = MainTab.More,
            )
        composeTestRule.setContent {
            MainScreen(
                currentTab = appState.currentTab,
                onTabSelected = { appState.selectTab(it) },
                homeContent = {},
                addContent = {},
                feedContent = {},
                syncContent = {},
                moreContent = { modifier ->
                    MoreScreen(
                        credentials = credentials,
                        destination = appState.moreDestination,
                        onSelect = { appState.openMoreDestination(it) },
                        onBack = { appState.closeMoreDestination() },
                        onServerUrlChange = {},
                        onLogout = {},
                        modifier = modifier,
                        openSections = appState.openMenuSections,
                        onToggleSection = { appState.toggleMenuSection(it) },
                    )
                },
            )
        }
        return appState
    }

    @Test
    fun `tapping More from a More sub-page brings the hub back`() {
        setContent()

        composeTestRule.onNodeWithText("Account & server").performScrollTo().performClick()
        composeTestRule.onNodeWithText("Account").assertIsDisplayed()

        composeTestRule.onNodeWithText("More").performClick()

        composeTestRule.onNodeWithText("Log").assertIsDisplayed()
    }

    @Test
    fun `a section shows its links only while open`() {
        val appState = setContent()
        if ("log" in appState.openMenuSections) {
            composeTestRule.runOnIdle { appState.toggleMenuSection("log") }
        }

        composeTestRule.onNodeWithText("Journal").assertDoesNotExist()

        composeTestRule.onNodeWithText("Log").performClick()
        composeTestRule.onNodeWithText("Journal").assertIsDisplayed()

        composeTestRule.onNodeWithText("Log").performClick()
        composeTestRule.onNodeWithText("Journal").assertDoesNotExist()
    }

    @Test
    fun `the customize entry opens the menu section of the settings`() {
        val selected = mutableListOf<MoreDestination>()
        composeTestRule.setContent {
            MoreScreen(
                credentials = credentials,
                destination = null,
                onSelect = { selected += it },
                onBack = {},
                onServerUrlChange = {},
                onLogout = {},
                hiddenPages = listOf("/feed", "/challenges"),
            )
        }

        composeTestRule.onNodeWithText("Dashboards").performScrollTo().performClick()
        composeTestRule.onNodeWithText("Customize menu (2 hidden)").performScrollTo().performClick()

        assertEquals(listOf(MoreDestination.Web("/dashboards"), MoreDestination.Web("/settings#menu")), selected)
    }

    @Test
    fun `a deep link loads its page when More already shows a web page, also the same page again`() {
        val loaded = mutableListOf<String>()
        val appState =
            AppState(
                context = ApplicationProvider.getApplicationContext(),
                initialScreen = AppScreen.Main,
                initialTab = MainTab.More,
                initialMoreDestination = MoreDestination.Web("/goals"),
            )
        composeTestRule.setContent {
            MoreScreen(
                credentials = credentials,
                destination = appState.moreDestination,
                onSelect = {},
                onBack = {},
                onServerUrlChange = {},
                onLogout = {},
                webPageLinks = appState.morePageLinks,
                webPage = { url, _ ->
                    DisposableEffect(Unit) {
                        loaded += url
                        onDispose {}
                    }
                },
            )
        }

        composeTestRule.runOnIdle { appState.open(DeepLink(MainTab.More, "/detail/activity/a1")) }
        composeTestRule.runOnIdle { appState.open(DeepLink(MainTab.More, "/detail/activity/a1")) }

        composeTestRule.runOnIdle {
            assertEquals(
                listOf("/goals", "/detail/activity/a1", "/detail/activity/a1")
                    .map { embeddedPageUrl(credentials.serverUrl, it) },
                loaded,
            )
        }
    }
}
