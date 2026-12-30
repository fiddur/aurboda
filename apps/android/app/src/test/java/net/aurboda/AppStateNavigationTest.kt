package net.aurboda

import android.content.Intent
import androidx.compose.runtime.snapshots.Snapshot
import androidx.test.core.app.ApplicationProvider
import net.aurboda.ui.screens.selectedTab
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/**
 * Tab/More navigation rules. These exercise [AppState] directly; none of them
 * touch the credential store, so no encrypted prefs are involved.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class AppStateNavigationTest {
    private val home = MainTab.Place(MoreDestination.Web("/"))
    private val feed = MainTab.Place(MoreDestination.Web("/feed"))

    private fun appState(
        initialTab: MainTab? = null,
        initialMoreDestination: MoreDestination? = null,
        menu: MenuSettings? = null,
    ) = AppState(
        context = ApplicationProvider.getApplicationContext(),
        initialScreen = AppScreen.Main,
        initialTab = initialTab,
        initialMoreDestination = initialMoreDestination,
        menu = menu,
    )

    private fun menuOf(vararg appTabs: String, hidden: List<String> = emptyList()) =
        MenuSettings(hiddenPages = hidden, isAdmin = null, appTabs = appTabs.toList())

    @Test
    fun `selecting a tab makes it current`() {
        val state = appState()
        state.selectTab(feed)
        assertEquals(feed, state.currentTab)
    }

    @Test
    fun `tapping the current tab again counts a reselection`() {
        val state = appState(initialTab = home)
        state.selectTab(home)
        assertEquals(1, state.tabReselections)
    }

    @Test
    fun `switching to another tab is not a reselection`() {
        val state = appState(initialTab = home)
        state.selectTab(feed)
        assertEquals(0, state.tabReselections)
    }

    @Test
    fun `a deep link to the current tab does not reload it`() {
        val state = appState(initialTab = feed)
        state.open(DeepLink(feed))
        assertEquals(feed, state.currentTab)
        assertEquals(0, state.tabReselections)
    }

    @Test
    fun `a deep link to Feed or Add goes to its tab`() {
        for (place in listOf(feed, MainTab.Place(MoreDestination.Add))) {
            val state = appState()
            state.open(DeepLink(place))
            assertEquals(place, state.currentTab)
            assertNull(state.moreDestination)
        }
    }

    @Test
    fun `a deep link to a place that is not on the bar opens it inside More`() {
        val menus = listOf(menuOf("/meals"), menuOf("/add", "/feed", hidden = listOf("/add", "/feed")))
        for (menu in menus) {
            for (place in listOf(feed, MainTab.Place(MoreDestination.Add))) {
                val state = appState(menu = menu)
                state.open(DeepLink(place))
                assertEquals(MainTab.More, state.currentTab)
                assertEquals(place.destination, state.moreDestination)
                assertEquals(0, state.morePageLinks)
            }
        }
    }

    @Test
    fun `the bar starts with the stored settings and follows new ones`() {
        assertEquals(listOf("Home", "Add", "Feed", "Sync", "More"), appState().bottomBar.map { it.label })
        val state = appState(menu = menuOf("/strength", "/meals", hidden = listOf("/meals")))
        assertEquals(listOf("Strength", "More"), state.bottomBar.map { it.label })

        state.setMenuSettingsFrom(menuOf("app:sync", "/meals"))
        assertEquals(listOf("Sync", "Meals", "More"), state.bottomBar.map { it.label })

        state.setMenuSettingsFrom(null)
        assertEquals(listOf("app:sync", "/meals"), state.appTabs)
    }

    @Test
    fun `a tab taken off the bar stays current until another is chosen`() {
        val state = appState(initialTab = feed)
        state.setMenuSettingsFrom(menuOf("/meals"))
        assertEquals(feed, state.currentTab)
        assertEquals(MainTab.More, selectedTab(state.bottomBar, state.currentTab))

        state.selectTab(MainTab.More)
        assertEquals(MainTab.More, state.currentTab)
        assertNull(state.moreDestination)
    }

    @Test
    fun `the app opens on the first tab that shows, and on More when there is none`() {
        assertEquals(home, appState().currentTab)
        assertEquals(feed, appState(menu = menuOf("/feed", "/")).currentTab)
        assertEquals(feed, appState(menu = menuOf("/meals", "/feed", hidden = listOf("/meals"))).currentTab)
        assertEquals(MainTab.More, appState(menu = menuOf()).currentTab)
    }

    @Test
    fun `the first settings after a sign-in say which tab the app opens on, and later ones do not`() {
        val state = appState()
        state.setMenuSettingsFrom(null)
        assertEquals(home, state.currentTab)
        state.setMenuSettingsFrom(menuOf("/feed", "/"))
        assertEquals(feed, state.currentTab)
        state.setMenuSettingsFrom(menuOf("app:sync", "/feed"))
        assertEquals(feed, state.currentTab)
    }

    @Test
    fun `settings that come after a tap, a link or a stored bar leave the tab as it is`() {
        val tapped = appState().apply { selectTab(MainTab.Place(MoreDestination.Add)) }
        val linked = appState().apply { open(DeepLink(MainTab.More, "/goals")) }
        val stored = appState(menu = menuOf("/"))
        listOf(tapped, linked, stored).forEach { state ->
            val before = state.currentTab
            state.setMenuSettingsFrom(menuOf("/feed"))
            assertEquals(before, state.currentTab)
        }
        assertEquals(MoreDestination.Web("/goals"), linked.moreDestination)
    }

    @Test
    fun `More starts on the hub`() {
        assertNull(appState(initialTab = MainTab.More).moreDestination)
    }

    @Test
    fun `opening a More destination leaves the hub`() {
        val state = appState(initialTab = MainTab.More)
        state.openMoreDestination(MoreDestination.Web("/goals"))
        assertEquals(MoreDestination.Web("/goals"), state.moreDestination)
    }

    @Test
    fun `tapping More while already on a More sub-page returns to the hub`() {
        val state = appState(initialTab = MainTab.More)
        state.openMoreDestination(MoreDestination.Web("/goals"))

        state.selectTab(MainTab.More)

        assertEquals(MainTab.More, state.currentTab)
        assertNull(state.moreDestination)
    }

    @Test
    fun `coming back to More from another tab shows the hub`() {
        val state = appState(initialTab = MainTab.More)
        state.openMoreDestination(MoreDestination.Live)

        state.selectTab(home)
        state.selectTab(MainTab.More)

        assertNull(state.moreDestination)
    }

    @Test
    fun `closing a More destination returns to the hub`() {
        val state = appState(initialTab = MainTab.More)
        state.openMoreDestination(MoreDestination.Account)

        state.closeMoreDestination()

        assertNull(state.moreDestination)
    }

    @Test
    fun `a deep link opens More on its destination`() {
        val state = appState(initialTab = MainTab.More, initialMoreDestination = MoreDestination.Web("/goals"))

        assertEquals(MainTab.More, state.currentTab)
        assertEquals(MoreDestination.Web("/goals"), state.moreDestination)
    }

    @Test
    fun `selecting another tab keeps the deep-linked More destination untouched until More is tapped`() {
        val state = appState(initialTab = MainTab.More, initialMoreDestination = MoreDestination.Web("/goals"))

        state.selectTab(home)
        assertEquals(MoreDestination.Web("/goals"), state.moreDestination)

        state.selectTab(MainTab.More)
        assertNull(state.moreDestination)
    }

    @Test
    fun `a deep link arriving while running navigates to its More page`() {
        val state = appState(initialTab = home)

        state.open(DeepLink(MainTab.More, "/u/fiddur/august-steppers"))

        assertEquals(MainTab.More, state.currentTab)
        assertEquals(MoreDestination.Web("/u/fiddur/august-steppers"), state.moreDestination)
    }

    @Test
    fun `a running deep link replaces the More sub-page already showing`() {
        val state = appState(initialTab = MainTab.More, initialMoreDestination = MoreDestination.Web("/goals"))

        state.open(DeepLink(MainTab.More, "https://other.example/u/anna/walk"))

        assertEquals(MoreDestination.Web("https://other.example/u/anna/walk"), state.moreDestination)
    }

    @Test
    fun `a running deep link to a plain tab just selects it`() {
        val state = appState(initialTab = MainTab.More, initialMoreDestination = MoreDestination.Live)

        state.open(DeepLink(feed))

        assertEquals(feed, state.currentTab)
        // The More sub-page is left as it was (tapping More clears it, as always).
        assertEquals(MoreDestination.Live, state.moreDestination)
    }

    @Test
    fun `a deep link to a More page counts as a page link, also for the page already showing`() {
        val state = appState(initialTab = MainTab.More, initialMoreDestination = MoreDestination.Web("/goals"))

        state.open(DeepLink(MainTab.More, "/goals"))
        assertEquals(1, state.morePageLinks)
        assertEquals(MoreDestination.Web("/goals"), state.moreDestination)

        state.open(DeepLink(MainTab.More, "/goals"))
        assertEquals(2, state.morePageLinks)
        assertEquals(MoreDestination.Web("/goals"), state.moreDestination)
    }

    @Test
    fun `a deep link to a plain tab or the More hub is not a page link`() {
        val state = appState(initialTab = MainTab.More)

        state.open(DeepLink(feed))
        state.open(DeepLink(MainTab.More))
        state.openMoreDestination(MoreDestination.Web("/goals"))

        assertEquals(0, state.morePageLinks)
    }

    @Test
    fun `deepLinkFrom decodes the launch extras`() {
        assertEquals(DeepLink(MainTab.More, "/goals"), deepLinkFrom(MainActivity.TAB_MORE, "/goals"))
        assertEquals(DeepLink(feed), deepLinkFrom(MainActivity.TAB_FEED, null))
        // A More path only means something with the More tab.
        assertEquals(DeepLink(MainTab.Place(MoreDestination.Add)), deepLinkFrom(MainActivity.TAB_ADD, "/goals"))
        assertNull(deepLinkFrom(null, "/goals"))
        assertNull(deepLinkFrom("bogus", null))
    }

    @Test
    fun `deepLinkFrom keeps site paths and drops protocol-relative ones`() {
        assertEquals(
            DeepLink(MainTab.More, "/u/fiddur/august-steppers"),
            deepLinkFrom(MainActivity.TAB_MORE, "/u/fiddur/august-steppers"),
        )
        assertEquals(DeepLink(MainTab.More, null), deepLinkFrom(MainActivity.TAB_MORE, "//evil.example/x"))
    }

    @Test
    fun `deepLinkFrom keeps an absolute URL only when a widget configured it`() {
        val allowed = setOf("https://peer.example/u/anna/walk/", "http://plain.example/u/bo/run")

        assertEquals(
            DeepLink(MainTab.More, null),
            deepLinkFrom(MainActivity.TAB_MORE, "https://evil.example/u/a/b", allowed),
        )
        assertEquals(
            DeepLink(MainTab.More, "https://peer.example/u/anna/walk"),
            deepLinkFrom(MainActivity.TAB_MORE, "https://peer.example/u/anna/walk", allowed),
        )
        assertEquals(
            DeepLink(MainTab.More, "http://plain.example/u/bo/run/"),
            deepLinkFrom(MainActivity.TAB_MORE, "http://plain.example/u/bo/run/", allowed),
        )
        assertEquals(
            DeepLink(MainTab.More, null),
            deepLinkFrom(MainActivity.TAB_MORE, "http://evil.example/u/a/b", allowed),
        )
        assertEquals(
            DeepLink(MainTab.More, null),
            deepLinkFrom(MainActivity.TAB_MORE, "https://peer.example/u/a/b"),
        )
    }

    @Test
    fun `deepLinkFrom drops other schemes`() {
        val allowed = setOf("javascript:alert(1)", "file:///data/x")
        assertEquals(DeepLink(MainTab.More, null), deepLinkFrom(MainActivity.TAB_MORE, "javascript:alert(1)", allowed))
        assertEquals(DeepLink(MainTab.More, null), deepLinkFrom(MainActivity.TAB_MORE, "file:///data/x", allowed))
        assertEquals(DeepLink(MainTab.More, null), deepLinkFrom(MainActivity.TAB_MORE, "goals"))
    }

    private fun sharedPath(text: String?): String? =
        sharedRecipeLink(Intent.ACTION_SEND, "text/plain", text)?.also { assertEquals(MainTab.More, it.tab) }?.morePath

    @Test
    fun `a shared address opens the share page with it`() {
        val buns = "/meals/share?url=https%3A%2F%2Fbyggvir.example%2Fr%2Fbuns"
        assertEquals(buns, sharedPath("https://byggvir.example/r/buns"))
        assertEquals(buns, sharedPath("Moon buns (https://byggvir.example/r/buns)."))
        assertEquals(buns, sharedPath("Moon buns\nhttps://byggvir.example/r/buns and https://other.example/x"))
        assertEquals(
            "/meals/share?url=https%3A%2F%2Fsite.example%2Fpie_%28food%29",
            sharedPath("https://site.example/pie_(food)"),
        )
    }

    @Test
    fun `a bracket opened in a shared address stays, whatever follows it`() {
        val pie = "/meals/share?url=https%3A%2F%2Fsite.example%2Fpie_%28food%29"
        assertEquals(pie, sharedPath("(see https://site.example/pie_(food).)."))
        assertEquals(pie, sharedPath("https://site.example/pie_(food)" + ").".repeat(100_000)))
    }

    @Test
    fun `only the start of a very long shared text is read`() {
        assertEquals("/meals/share", sharedPath("a ".repeat(2000) + "https://site.example/pie"))
    }

    @Test
    fun `the characters of a shared address cannot add parameters to the page`() {
        assertEquals(
            "/meals/share?url=https%3A%2F%2Fsite.example%2Fr%3Fa%3D1%26embed%3D0%23top",
            sharedPath("https://site.example/r?a=1&embed=0#top"),
        )
    }

    @Test
    fun `a share without an https address opens the share page without one`() {
        for (text in listOf(null, "", "Moon buns", "http://site.example/r", "javascript:alert(1)", "/settings")) {
            assertEquals("/meals/share", sharedPath(text))
        }
    }

    @Test
    fun `only a plain text share is a shared recipe`() {
        val text = "https://byggvir.example/r/buns"
        assertNull(sharedRecipeLink(Intent.ACTION_VIEW, "text/plain", text))
        assertNull(sharedRecipeLink(null, "text/plain", text))
        assertNull(sharedRecipeLink(Intent.ACTION_SEND, "image/png", text))
        assertNull(sharedRecipeLink(Intent.ACTION_SEND, null, text))
    }

    @Test
    fun `hidden pages start empty and a failed fetch keeps the last list`() {
        val state = appState()
        assertEquals(emptyList<String>(), state.hiddenPages)
        state.setMenuSettingsFrom(MenuSettings(listOf("/meals"), isAdmin = null))
        assertEquals(listOf("/meals"), state.hiddenPages)
        state.setMenuSettingsFrom(null)
        assertEquals(listOf("/meals"), state.hiddenPages)
        state.setMenuSettingsFrom(MenuSettings(emptyList(), isAdmin = null))
        assertEquals(emptyList<String>(), state.hiddenPages)
    }

    @Test
    fun `pinned pages start empty and a failed fetch keeps the last list`() {
        val state = appState()
        assertEquals(emptyList<String>(), state.pinnedPages)
        val settings = MenuSettings(hiddenPages = emptyList(), isAdmin = null, pinnedPages = listOf("/meals", "/feed"))
        state.setMenuSettingsFrom(settings)
        assertEquals(listOf("/meals", "/feed"), state.pinnedPages)
        state.setMenuSettingsFrom(null)
        assertEquals(listOf("/meals", "/feed"), state.pinnedPages)
    }

    @Test
    fun `admin is unknown until the server says, and a failed fetch or a server that leaves it out keeps it`() {
        val state = appState()
        assertNull(state.isAdmin)
        state.setMenuSettingsFrom(MenuSettings(emptyList(), isAdmin = true))
        assertEquals(true, state.isAdmin)
        state.setMenuSettingsFrom(null)
        assertEquals(true, state.isAdmin)
        state.setMenuSettingsFrom(MenuSettings(emptyList(), isAdmin = null))
        assertEquals(true, state.isAdmin)
        state.setMenuSettingsFrom(MenuSettings(emptyList(), isAdmin = false))
        assertEquals(false, state.isAdmin)
    }

    @Test
    fun `opening the signup shows it for the server, and back returns to the login for that server`() {
        val state = AppState(
            context = ApplicationProvider.getApplicationContext(),
            initialScreen = AppScreen.Login,
        )
        state.openSignup("https://aurboda.example")
        assertEquals(AppScreen.Signup, state.currentScreen)
        assertEquals("https://aurboda.example", state.signupServerUrl)

        state.closeSignup()
        assertEquals(AppScreen.Login, state.currentScreen)
        assertEquals("https://aurboda.example", state.pendingServerUrl)
    }

    @Test
    fun `signing up signs in`() {
        val state = AppState(
            context = ApplicationProvider.getApplicationContext(),
            initialScreen = AppScreen.Login,
        )
        state.openSignup("https://aurboda.example")
        state.onLoginSuccess()
        assertEquals(AppScreen.Main, state.currentScreen)
        assertNull(state.signupServerUrl)
        assertNull(state.pendingServerUrl)
    }

    @Test
    fun `at no moment of signing up is the signup shown without its server`() {
        val state = AppState(
            context = ApplicationProvider.getApplicationContext(),
            initialScreen = AppScreen.Login,
        )
        val moments = mutableListOf<Pair<AppScreen, String?>>()
        Snapshot.observe(writeObserver = { moments += state.currentScreen to state.signupServerUrl }) {
            state.openSignup("https://aurboda.example")
            state.onLoginSuccess()
        }
        assertFalse(moments.toString(), AppScreen.Signup to null in moments)
        assertEquals(AppScreen.Main to null, moments.last())
    }

    @Test
    fun `a replaced token keeps the screen and takes the admin flag`() {
        val state = appState()
        state.onTokenReplaced(isAdmin = true)
        assertEquals(AppScreen.Main, state.currentScreen)
        assertEquals(true, state.isAdmin)

        state.onTokenRenewed()
        assertEquals(AppScreen.Main, state.currentScreen)
        assertEquals(true, state.isAdmin)
    }
}
