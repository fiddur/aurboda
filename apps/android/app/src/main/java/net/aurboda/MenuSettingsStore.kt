package net.aurboda

import android.content.Context
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString

@Serializable
private data class StoredMenuSettings(
    @SerialName(value = "server_url") val serverUrl: String,
    @SerialName(value = "username") val username: String,
    @SerialName(value = "settings") val settings: MenuSettings,
)

/**
 * The last [MenuSettings] the server gave, so the bottom bar and the menus are right from the first frame and
 * offline. They are kept with the account they belong to and read back for that one only.
 */
object MenuSettingsStore {
    private const val PREFS_NAME = "MenuSettings"
    private const val SETTINGS_KEY = "settings"

    fun load(context: Context, credentials: CredentialsManager.Credentials?): MenuSettings? {
        if (credentials == null) return null
        val saved =
            context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .getString(SETTINGS_KEY, null)
                ?: return null
        val stored = runCatching { appJson.decodeFromString<StoredMenuSettings>(saved) }.getOrNull() ?: return null
        val isSameAccount = stored.serverUrl == credentials.serverUrl && stored.username == credentials.username
        return stored.settings.takeIf { isSameAccount }
    }

    fun save(context: Context, credentials: CredentialsManager.Credentials, settings: MenuSettings) {
        val stored = StoredMenuSettings(credentials.serverUrl, credentials.username, settings)
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
            .edit()
            .putString(SETTINGS_KEY, appJson.encodeToString(stored))
            .apply()
    }

    fun clear(context: Context) {
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().clear().apply()
    }
}
