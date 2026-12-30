package net.aurboda.ui.screens

import androidx.compose.material3.Text
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsNotSelected
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasScrollAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import net.aurboda.AppScreen
import net.aurboda.AppState
import net.aurboda.DeepLink
import net.aurboda.MainTab
import net.aurboda.MenuSettings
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

    private fun setContent(
        menu: MenuSettings? = null,
        initialTab: MainTab = MainTab.More,
    ): AppState {
        val appState =
            AppState(
                context = ApplicationProvider.getApplicationContext(),
                initialScreen = AppScreen.Main,
                initialTab = initialTab,
                menu = menu,
            )
        composeTestRule.setContent {
            MainScreen(
                items = appState.bottomBar,
                currentTab = appState.currentTab,
                onTabSelected = { appState.selectTab(it) },
                homeContent = {},
                placeContent = { destination, _ -> Text("tab: $destination") },
                moreContent = { modifier ->
                    MoreScreen(
                        destination = appState.moreDestination,
                        onSelect = { appState.openMoreDestination(it) },
                        onBack = { appState.closeMoreDestination() },
                        page = { destination, _ -> Text("in More: $destination") },
                        modifier = modifier,
                        onOpenTab = { appState.selectTab(it) },
                        onBar = appState.bottomBar.places(),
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
        composeTestRule.onNodeWithText("in More: Account").assertIsDisplayed()

        composeTestRule.onNodeWithText("More").performClick()

        composeTestRule.onNodeWithText("Log").assertIsDisplayed()
    }

    private fun menuOf(vararg appTabs: String) =
        MenuSettings(hiddenPages = emptyList(), isAdmin = null, appTabs = appTabs.toList())

    private fun tab(label: String) = composeTestRule.onNode(hasText(label) and hasClickAction())

    @Test
    fun `a hub entry that is on the bar goes to its tab`() {
        val appState = setContent(menuOf("app:live", "/strength"))

        composeTestRule.onNodeWithText("Account & server").performScrollTo().performClick()
        composeTestRule.onNodeWithText("in More: Account").assertIsDisplayed()
        composeTestRule.runOnIdle { appState.closeMoreDestination() }

        composeTestRule.onNode(hasText("Live sensors") and hasAnyAncestor(hasScrollAction()))
            .performScrollTo()
            .performClick()
        composeTestRule.onNodeWithText("tab: Live").assertIsDisplayed()
        composeTestRule.runOnIdle { assertEquals(MainTab.Place(MoreDestination.Live), appState.currentTab) }
        tab("Live sensors").assertIsSelected()
        tab("More").assertIsNotSelected()
    }

    @Test
    fun `Add and Sync open from the hub when they are not on the bar`() {
        val appState = setContent(menuOf("/strength"))

        composeTestRule.onNodeWithText("Sync").performScrollTo().performClick()
        composeTestRule.onNodeWithText("in More: Sync").assertIsDisplayed()
        composeTestRule.runOnIdle { appState.closeMoreDestination() }

        composeTestRule.onNodeWithText("Add").performScrollTo().performClick()
        composeTestRule.onNodeWithText("in More: Add").assertIsDisplayed()
        composeTestRule.runOnIdle { assertEquals(MainTab.More, appState.currentTab) }
    }

    @Test
    fun `More is marked when the current tab is taken off the bar, and its page stays`() {
        val live = MainTab.Place(MoreDestination.Live)
        val appState = setContent(menuOf("app:live"), initialTab = live)
        tab("Live sensors").assertIsSelected()

        composeTestRule.runOnIdle { appState.setMenuSettingsFrom(menuOf("/strength")) }

        tab("Live sensors").assertDoesNotExist()
        tab("More").assertIsSelected()
        composeTestRule.onNodeWithText("tab: Live").assertIsDisplayed()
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
                destination = null,
                onSelect = { selected += it },
                onBack = {},
                page = { _, _ -> },
                hiddenPages = listOf("/feed", "/challenges"),
            )
        }

        composeTestRule.onNodeWithText("Dashboards").performScrollTo().performClick()
        composeTestRule.onNodeWithText("Customize menu (2 hidden)").performScrollTo().performClick()

        assertEquals(listOf(MoreDestination.Web("/dashboards"), MoreDestination.Web("/settings#menu")), selected)
    }

    @Test
    fun `a deep link loads its page when More already shows a web page, also the same page again`() {
        val loaded = mutableListOf<MoreDestination>()
        val appState =
            AppState(
                context = ApplicationProvider.getApplicationContext(),
                initialScreen = AppScreen.Main,
                initialTab = MainTab.More,
                initialMoreDestination = MoreDestination.Web("/goals"),
            )
        composeTestRule.setContent {
            MoreScreen(
                destination = appState.moreDestination,
                onSelect = {},
                onBack = {},
                page = { destination, _ ->
                    DisposableEffect(Unit) {
                        loaded += destination
                        onDispose {}
                    }
                },
                webPageLinks = appState.morePageLinks,
            )
        }

        composeTestRule.runOnIdle { appState.open(DeepLink(MainTab.More, "/detail/activity/a1")) }
        composeTestRule.runOnIdle { appState.open(DeepLink(MainTab.More, "/detail/activity/a1")) }

        composeTestRule.runOnIdle {
            assertEquals(
                listOf("/goals", "/detail/activity/a1", "/detail/activity/a1").map { MoreDestination.Web(it) },
                loaded,
            )
        }
    }
}
