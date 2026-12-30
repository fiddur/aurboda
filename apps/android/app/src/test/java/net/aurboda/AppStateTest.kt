package net.aurboda

import org.junit.Test
import org.junit.Assert.*

/**
 * Note: Full AppState tests with Compose state and Context
 * require instrumented tests (androidTest) or Compose testing libraries.
 */
class AppStateTest {

    @Test
    fun `AppScreen has Login, Signup and Main values`() {
        val screens = AppScreen.entries
        assertEquals(3, screens.size)
        assertTrue(screens.contains(AppScreen.Login))
        assertTrue(screens.contains(AppScreen.Signup))
        assertTrue(screens.contains(AppScreen.Main))
    }

    @Test
    fun `a chosen tab is known by its destination`() {
        assertEquals(MainTab.Place(MoreDestination.Web("/feed")), MainTab.Place(MoreDestination.Web("/feed")))
        assertNotEquals(MainTab.Place(MoreDestination.Web("/feed")), MainTab.Place(MoreDestination.Web("/meals")))
        assertNotEquals(MainTab.Place(MoreDestination.Add), MainTab.Place(MoreDestination.Sync))
    }

    @Test
    fun `AppScreen ordinal values are correct`() {
        assertEquals(0, AppScreen.Login.ordinal)
        assertEquals(1, AppScreen.Signup.ordinal)
        assertEquals(2, AppScreen.Main.ordinal)
    }
}
