package net.aurboda

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class MenuSettingsStoreTest {
    private val context: Context = ApplicationProvider.getApplicationContext()
    private val anna = CredentialsManager.Credentials("https://aurboda.example", "anna", "token")
    private val settings =
        MenuSettings(
            hiddenPages = listOf("/meals"),
            isAdmin = true,
            pinnedPages = listOf("/goals"),
            appTabs = listOf("/strength", "app:live"),
        )

    private fun storeRaw(value: String) {
        context.getSharedPreferences("MenuSettings", Context.MODE_PRIVATE).edit().putString("settings", value).commit()
    }

    @Test
    fun `nothing is known before the first save`() {
        assertNull(MenuSettingsStore.load(context, anna))
    }

    @Test
    fun `the settings come back for their account, whatever its token is by then`() {
        MenuSettingsStore.save(context, anna, settings)
        assertEquals(settings, MenuSettingsStore.load(context, anna.copy(authToken = "renewed", tokenRenewedAt = 1)))
    }

    @Test
    fun `an empty choice of tabs and an unknown admin flag come back as they were`() {
        val none = MenuSettings(hiddenPages = emptyList(), isAdmin = null, appTabs = emptyList())
        MenuSettingsStore.save(context, anna, none)
        assertEquals(none, MenuSettingsStore.load(context, anna))
    }

    @Test
    fun `another account or server gets nothing, and neither does nobody`() {
        MenuSettingsStore.save(context, anna, settings)
        assertNull(MenuSettingsStore.load(context, anna.copy(username = "bo")))
        assertNull(MenuSettingsStore.load(context, anna.copy(serverUrl = "https://other.example")))
        assertNull(MenuSettingsStore.load(context, null))
    }

    @Test
    fun `something that does not decode is nothing`() {
        for (broken in listOf("", "not json", "{", "{\"username\":\"anna\"}")) {
            storeRaw(broken)
            assertNull(broken, MenuSettingsStore.load(context, anna))
        }
    }

    @Test
    fun `clearing forgets the settings`() {
        MenuSettingsStore.save(context, anna, settings)
        MenuSettingsStore.clear(context)
        assertNull(MenuSettingsStore.load(context, anna))
    }
}
