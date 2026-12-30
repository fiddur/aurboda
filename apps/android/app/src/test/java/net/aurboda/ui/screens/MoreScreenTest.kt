package net.aurboda.ui.screens

import net.aurboda.MoreDestination
import net.aurboda.api.menu.appTabLinks
import net.aurboda.api.menu.defaultAppTabs
import net.aurboda.api.menu.menuAlwaysShown
import net.aurboda.api.menu.navSections
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class MoreScreenTest {

    private fun MoreMenu.items(): List<MoreItem> = top + sections.flatMap { it.items } + bottom

    private val allItems = moreMenu.items()
    private val webPaths = allItems.mapNotNull { (it.destination as? MoreDestination.Web)?.path }

    private fun MoreItem.path(): String? = (destination as? MoreDestination.Web)?.path

    @Test
    fun `every web path is absolute and non-empty`() {
        assertTrue(webPaths.isNotEmpty())
        webPaths.forEach { path ->
            assertTrue("path should start with '/': $path", path.startsWith("/"))
            assertTrue("path should have a segment: $path", path.length > 1)
        }
    }

    @Test
    fun `web paths are unique`() {
        assertEquals(webPaths.size, webPaths.toSet().size)
    }

    @Test
    fun `item labels are unique`() {
        val labels = allItems.map { it.label }
        assertEquals(labels.size, labels.toSet().size)
    }

    @Test
    fun `the app's own screens are present exactly once`() {
        assertEquals(1, allItems.count { it.destination == MoreDestination.Add })
        assertEquals(1, allItems.count { it.destination == MoreDestination.Sync })
        assertEquals(1, allItems.count { it.destination == MoreDestination.Live })
        assertEquals(1, allItems.count { it.destination == MoreDestination.Account })
    }

    @Test
    fun `everything the bottom bar can hold is in the hub`() {
        assertEquals(
            appTabLinks.map { destinationForHref(it.href) }.toSet(),
            allItems.map { it.destination }.toSet(),
        )
    }

    @Test
    fun `notifications open first`() {
        assertEquals("/notifications", moreMenu.top.first().path())
    }

    private val usualBar = bottomBarItems(defaultAppTabs, emptyList(), isAdmin = false).places()

    @Test
    fun `with the usual bar the hub lists neither Add nor Sync, and keeps Feed`() {
        val menu = visibleMoreMenu(moreMenu, emptyList(), onBar = usualBar)
        assertEquals(listOf("Notifications"), menu.top.map { it.label })
        assertEquals(
            listOf("Help & support", "Settings", "Audit log", "Live sensors", "Account & server"),
            menu.bottom.map { it.label },
        )
        assertTrue(menu.items().any { it.path() == "/feed" })
    }

    @Test
    fun `Add and Sync are listed while they are not on the bar, and Add not when it is hidden`() {
        val menu = visibleMoreMenu(moreMenu, emptyList(), onBar = listOf(MoreDestination.Live))
        assertEquals(listOf("Notifications", "Add"), menu.top.map { it.label })
        assertEquals(listOf("Sync", "Live sensors", "Account & server"), menu.bottom.map { it.label }.takeLast(3))
        assertEquals(
            listOf("Notifications"),
            visibleMoreMenu(moreMenu, listOf("/add")).top.map { it.label },
        )
    }

    @Test
    fun `the sections are the web menu's`() {
        assertEquals(navSections.map { it.id }, moreMenu.sections.map { it.id })
        assertEquals(navSections.map { it.label }, moreMenu.sections.map { it.label })
        assertEquals(navSections.map { it.icon }, moreMenu.sections.map { it.icon })
        navSections.zip(moreMenu.sections).forEach { (web, app) ->
            assertEquals(web.links.map { it.href }, app.items.map { it.path() })
            assertEquals(web.links.map { it.label }, app.items.map { it.label })
            assertEquals(web.links.map { it.adminOnly }, app.items.map { it.adminOnly })
            assertEquals(web.links.map { it.icon }, app.items.map { it.icon })
        }
    }

    @Test
    fun `admin-only links show only to admins`() {
        val adminHrefs = navSections.flatMap { s -> s.links.filter { it.adminOnly }.map { it.href } }
        assertTrue(adminHrefs.contains("/admin"))
        listOf(visibleMoreMenu(moreMenu, emptyList()), visibleMoreMenu(moreMenu, emptyList(), isAdmin = false))
            .forEach { menu ->
                val paths = menu.items().mapNotNull { it.path() }
                adminHrefs.forEach { assertFalse(paths.contains(it)) }
            }

        val adminMenu = visibleMoreMenu(moreMenu, emptyList(), isAdmin = true)
        assertTrue(adminMenu.sections.single { it.id == "setup" }.items.any { it.path() == "/admin" })
        navSections.zip(adminMenu.sections).forEach { (web, app) ->
            assertEquals(web.links.map { it.href }, app.items.map { it.path() })
        }
    }

    @Test
    fun `Help and Settings open the bottom, before the app-only entries`() {
        val bottomPaths = moreMenu.bottom.map { it.path() }
        assertEquals(listOf("/help", "/settings"), bottomPaths.take(2))
        assertTrue(bottomPaths.indexOf("/settings") < bottomPaths.indexOf("/audit-log"))
    }

    @Test
    fun `strength is in the Training section`() {
        val training = moreMenu.sections.single { it.label == "Training" }
        assertTrue(training.items.any { it.path() == "/strength" })
    }

    @Test
    fun `feed is in the Sharing section`() {
        val sharing = moreMenu.sections.single { it.id == "sharing" }
        assertTrue(sharing.items.any { it.path() == "/feed" })
    }

    private fun visiblePaths(hiddenPages: List<String>) =
        visibleMoreMenu(moreMenu, hiddenPages).items().mapNotNull { it.path() }

    @Test
    fun `nothing hidden keeps the whole menu for an admin`() {
        assertEquals(moreMenu, visibleMoreMenu(moreMenu, emptyList(), isAdmin = true))
    }

    @Test
    fun `a hidden web page leaves the hub`() {
        val paths = visiblePaths(listOf("/meals", "/reminders", "/check-ins", "/people", "/audit-log"))
        assertFalse(paths.contains("/meals"))
        assertFalse(paths.contains("/reminders"))
        assertFalse(paths.contains("/check-ins"))
        assertFalse(paths.contains("/people"))
        assertFalse(paths.contains("/audit-log"))
        assertTrue(paths.contains("/reports"))
    }

    private fun pinnedPaths(pinned: List<String>, hidden: List<String> = emptyList(), isAdmin: Boolean = false) =
        visibleMoreMenu(moreMenu, hidden, isAdmin, pinned).pinned.map { it.path() }

    @Test
    fun `pinned pages show in the order they were pinned, with their icons, and stay in their sections`() {
        val menu = visibleMoreMenu(moreMenu, emptyList(), pinnedPages = listOf("/strength", "/meals", "/strength"))
        assertEquals(listOf("/strength", "/meals"), menu.pinned.map { it.path() })
        assertEquals(listOf("Strength", "Meals"), menu.pinned.map { it.label })
        assertTrue(menu.pinned.all { !it.icon.isNullOrEmpty() })
        val inSections = menu.sections.flatMap { it.items }.map { it.path() }
        assertTrue(inSections.containsAll(listOf("/strength", "/meals")))
    }

    @Test
    fun `nothing is pinned until the user pins`() {
        assertTrue(moreMenu.pinned.isEmpty())
        assertTrue(visibleMoreMenu(moreMenu, emptyList()).pinned.isEmpty())
    }

    @Test
    fun `a hidden or unknown page and one outside the sections do not show pinned`() {
        val pinned = listOf("/meals", "/no-such-page", "/settings", "/audit-log", "/feed")
        assertEquals(listOf("/feed"), pinnedPaths(pinned, hidden = listOf("/meals")))
    }

    @Test
    fun `a pinned admin page shows only to admins`() {
        assertEquals(listOf("/meals"), pinnedPaths(listOf("/admin", "/meals")))
        assertEquals(listOf("/admin", "/meals"), pinnedPaths(listOf("/admin", "/meals"), isAdmin = true))
    }

    @Test
    fun `a section whose entries are all hidden disappears`() {
        val menu = visibleMoreMenu(moreMenu, listOf("/feed", "/dashboards", "/challenges"))
        assertFalse(menu.sections.any { it.id == "sharing" })
    }

    private fun entries(hidden: List<String>, isAdmin: Boolean = false, pinned: List<String> = emptyList()) =
        moreEntries(visibleMoreMenu(moreMenu, hidden, isAdmin, pinned)).map { entry ->
            when (entry) {
                is MoreEntry.Section -> entry.section.id
                is MoreEntry.Page -> entry.item.path()
            }
        }

    @Test
    fun `every section is listed as a section when nothing is hidden`() {
        assertEquals(navSections.map { it.id }, entries(emptyList()))
    }

    @Test
    fun `a section left with one page is that page's row, with its icon`() {
        val hidden = listOf("/feed", "/challenges")
        assertEquals(listOf("log", "training", "explore", "/dashboards", "setup"), entries(hidden))
        val page = moreEntries(visibleMoreMenu(moreMenu, hidden)).filterIsInstance<MoreEntry.Page>().single()
        assertEquals("Dashboards", page.item.label)
        assertFalse(page.item.icon.isNullOrEmpty())
    }

    @Test
    fun `a section left with one page is not listed when that page shows pinned`() {
        val hidden = listOf("/feed", "/challenges")
        assertEquals(listOf("log", "training", "explore", "setup"), entries(hidden, pinned = listOf("/dashboards")))
        assertEquals(navSections.map { it.id }, entries(emptyList(), pinned = listOf("/dashboards")))
    }

    @Test
    fun `a section left with only the admin page is a row for admins and nothing for others`() {
        val hidden = navSections.single { it.id == "setup" }.links.map { it.href }
        assertEquals("/admin", entries(hidden, isAdmin = true).last())
        assertEquals("sharing", entries(hidden).last())
    }

    @Test
    fun `the customize entry counts the hidden pages as the web's Settings does`() {
        assertEquals("Customize menu", customizeMenuLabel(emptyList()))
        // The same list and number as in the web's menu-settings.test.ts.
        val hidden = listOf("/add", "/meals", "/audit-log", "/admin", "/settings", "/no-such-page", "/meals")
        assertEquals("Customize menu (3 hidden)", customizeMenuLabel(hidden))
    }

    @Test
    fun `protected pages, native screens and unknown paths are never hidden`() {
        val menu = visibleMoreMenu(moreMenu, menuAlwaysShown + listOf("/no-such-page"), isAdmin = true)
        assertEquals(moreMenu, menu)
        val items = menu.items()
        assertTrue(items.any { it.destination == MoreDestination.Sync })
        assertTrue(items.any { it.destination == MoreDestination.Live })
        assertTrue(items.any { it.destination == MoreDestination.Account })
    }

    @Test
    fun `admin pages are never hidden`() {
        assertFalse(isPageHidden("/admin/users", listOf("/admin/users")))
        assertTrue(isPageHidden("/meals", listOf("/meals")))
    }
}
