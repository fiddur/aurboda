package net.aurboda.ui.screens

import net.aurboda.MainTab
import net.aurboda.MoreDestination
import net.aurboda.api.menu.appScreens
import net.aurboda.api.menu.appTabLinks
import net.aurboda.api.menu.defaultAppTabs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class BottomBarTest {
    private val feed = MoreDestination.Web("/feed")

    private fun bar(
        vararg appTabs: String,
        hidden: List<String> = emptyList(),
        isAdmin: Boolean = false,
    ) = bottomBarItems(appTabs.toList(), hidden, isAdmin)

    private fun labels(items: List<BottomNavItem>) = items.map { it.label }

    @Test
    fun `the usual bar is Home, Add, Feed, Sync and More`() {
        val items = bottomBarItems(defaultAppTabs, emptyList(), isAdmin = false)
        assertEquals(listOf("Home", "Add", "Feed", "Sync", "More"), labels(items))
        assertEquals(
            listOf(
                MainTab.Home,
                MainTab.Place(MoreDestination.Add),
                MainTab.Place(feed),
                MainTab.Place(MoreDestination.Sync),
                MainTab.More,
            ),
            items.map { it.tab },
        )
    }

    @Test
    fun `chosen places come in their order, each with its icon`() {
        val items = bar("app:live", "/meals", "/notifications", "app:account")
        assertEquals(listOf("Home", "Live sensors", "Meals", "Notifications", "Account & server", "More"), labels(items))
        assertEquals(
            listOf(
                MoreDestination.Live,
                MoreDestination.Web("/meals"),
                MoreDestination.Web("/notifications"),
                MoreDestination.Account,
            ),
            items.places(),
        )
        items.filter { it.tab is MainTab.Place }.forEach { assertFalse(it.icon.isNullOrEmpty()) }
    }

    @Test
    fun `an empty choice leaves Home and More`() {
        assertEquals(listOf("Home", "More"), labels(bar()))
    }

    @Test
    fun `a hidden page is left off, and a page or screen that cannot be hidden stays`() {
        assertEquals(listOf("Home", "Sync", "More"), labels(bar("/add", "/feed", "app:sync", hidden = listOf("/add", "/feed"))))
        assertEquals(listOf("Home", "Settings", "More"), labels(bar("/settings", hidden = listOf("/settings"))))
    }

    @Test
    fun `an admin page shows only to admins`() {
        assertEquals(listOf("Home", "Meals", "More"), labels(bar("/admin", "/meals")))
        assertEquals(listOf("Home", "Admin", "Meals", "More"), labels(bar("/admin", "/meals", isAdmin = true)))
    }

    @Test
    fun `unknown entries, Home, repeats and a fifth place are left out`() {
        assertEquals(listOf("Home", "Meals", "More"), labels(bar("/", "/no-such-page", "app:no-such-screen", "/meals", "/meals")))
        assertEquals(6, bar("/meals", "/goals", "/chart", "/data", "/places").size)
    }

    @Test
    fun `every choosable link and app screen opens something`() {
        appTabLinks.forEach { assertTrue(it.href, destinationForHref(it.href) != null) }
        assertEquals(
            listOf(MoreDestination.Sync, MoreDestination.Live, MoreDestination.Account),
            appScreens.map { destinationForHref(it.href) },
        )
        assertEquals(MoreDestination.Add, destinationForHref("/add"))
        assertNull(destinationForHref("app:no-such-screen"))
        assertNull(destinationForHref("meals"))
    }

    @Test
    fun `the current tab is marked, and More for a place that is not on the bar`() {
        val items = bar("/meals")
        val meals = MainTab.Place(MoreDestination.Web("/meals"))
        assertEquals(MainTab.Home, selectedTab(items, MainTab.Home))
        assertEquals(meals, selectedTab(items, meals))
        assertEquals(MainTab.More, selectedTab(items, MainTab.More))
        assertEquals(MainTab.More, selectedTab(items, MainTab.Place(feed)))
    }

    @Test
    fun `the unread badge is on Notifications when it is a tab, else on More`() {
        assertEquals(MainTab.More, unreadBadgeTab(bar("/feed")))
        assertEquals(
            MainTab.Place(MoreDestination.Web("/notifications")),
            unreadBadgeTab(bar("/feed", "/notifications")),
        )
    }
}
