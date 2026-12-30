package net.aurboda

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SavedNavigationTest {
    private val destinations = listOf(
        MoreDestination.Web("/timeline"),
        MoreDestination.Web("/settings#notifications"),
        MoreDestination.Web("/chart?metric=steps"),
        MoreDestination.Web("https://other.example/challenges/1"),
        MoreDestination.Add,
        MoreDestination.Sync,
        MoreDestination.Live,
        MoreDestination.Account,
    )
    private val tabs = listOf<MainTab>(MainTab.Home, MainTab.More) + destinations.map { MainTab.Place(it) }

    @Test
    fun `every More destination comes back from its saved form`() {
        destinations.forEach { assertEquals(it, moreDestinationFromSaved(it.toSaved())) }
    }

    @Test
    fun `an empty or unknown saved destination is the hub`() {
        assertNull(moreDestinationFromSaved(""))
        assertNull(moreDestinationFromSaved("nonsense"))
    }

    @Test
    fun `every tab comes back without a destination`() {
        tabs.forEach { assertEquals(it to null, restoredNavigation(savedNavigation(it, null))) }
    }

    @Test
    fun `the More tab comes back with its destination`() {
        destinations.forEach {
            assertEquals(MainTab.More to it, restoredNavigation(savedNavigation(MainTab.More, it)))
        }
    }

    @Test
    fun `an unknown or missing tab is Home without a destination`() {
        assertEquals(MainTab.Home to null, restoredNavigation(listOf("Gone", "live")))
        assertEquals(MainTab.Home to null, restoredNavigation(emptyList()))
        assertEquals(MainTab.Home to null, restoredNavigation(listOf("place:nonsense", "")))
    }

    @Test
    fun `the tab names of an app from before the tabs could be chosen are Home`() {
        listOf("Add", "Feed", "Sync").forEach {
            assertEquals(MainTab.Home to null, restoredNavigation(listOf(it, "")))
        }
        assertEquals(MainTab.More to MoreDestination.Live, restoredNavigation(listOf("More", "live")))
    }

    @Test
    fun `signed out, only a shared recipe waits for the login`() {
        val goals = savedNavigation(MainTab.More, MoreDestination.Web("/goals"))
        assertEquals(MainTab.More to MoreDestination.Web("/goals"), navigationToRestore(goals, signedIn = true))
        assertEquals(MainTab.Home to null, navigationToRestore(goals, signedIn = false))
        val shared = MoreDestination.Web("/meals/share?url=https%3A%2F%2Fbyggvir.example%2Fr%2Fbuns")
        assertEquals(MainTab.More to shared, navigationToRestore(savedNavigation(MainTab.More, shared), signedIn = false))
    }

    @Test
    fun `a destination is dropped on any tab but More`() {
        val feed = MainTab.Place(MoreDestination.Web("/feed"))
        assertEquals(feed to null, restoredNavigation(savedNavigation(feed, MoreDestination.Live)))
        assertEquals(MainTab.Home to null, restoredNavigation(savedNavigation(MainTab.Home, MoreDestination.Live)))
    }
}
