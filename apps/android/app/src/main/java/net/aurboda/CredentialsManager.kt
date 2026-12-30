package net.aurboda

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey

object CredentialsManager {
    private const val TAG = "CredentialsManager"
    private const val PREFS_NAME = "AurbodaSecurePrefs"
    private const val KEY_SERVER_URL = "serverUrl"
    private const val KEY_USERNAME = "username"
    private const val KEY_AUTH_TOKEN = "authToken"
    private const val KEY_TOKEN_RENEWED_AT = "tokenRenewedAt"

    private fun getEncryptedPrefs(context: Context, name: String = PREFS_NAME): SharedPreferences {
        val masterKey = MasterKey.Builder(context)
            .setKeyScheme(MasterKey.KeyScheme.AES256_GCM)
            .build()

        return EncryptedSharedPreferences.create(
            context,
            name,
            masterKey,
            EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
            EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM
        )
    }

    data class Credentials(
        val serverUrl: String,
        val username: String,
        val authToken: String,
        /** When the app renewed the token; null for one from a sign-in or an embedded page. */
        val tokenRenewedAt: Long? = null,
    ) {
        val apiUrl: String get() = "${serverUrl.trimEnd('/')}/api"

        /** Whatever the token: a renewed or replaced one is for the same account. */
        fun isSameAccount(other: Credentials?): Boolean = serverUrl == other?.serverUrl && username == other.username
    }

    @Synchronized
    fun saveCredentials(context: Context, serverUrl: String, username: String, token: String) {
        Log.d(TAG, "Saving credentials for user: $username, server: $serverUrl")
        val isSameAccount = Credentials(serverUrl, username, token).isSameAccount(getCredentials(context))
        getEncryptedPrefs(context).edit().apply {
            putString(KEY_SERVER_URL, serverUrl)
            putString(KEY_USERNAME, username)
            putString(KEY_AUTH_TOKEN, token)
            remove(KEY_TOKEN_RENEWED_AT)
            apply()
        }
        if (!isSameAccount) clearAccountNotifications(context)
    }

    /**
     * Stores a renewed token, only while the credentials still are [expected]: a sign-out, another
     * sign-in or a handed-back token since then stays.
     */
    @Synchronized
    fun replaceToken(context: Context, expected: Credentials, token: String, renewedAt: Long): Boolean {
        if (getCredentials(context) != expected) return false
        getEncryptedPrefs(context).edit().apply {
            putString(KEY_AUTH_TOKEN, token)
            putLong(KEY_TOKEN_RENEWED_AT, renewedAt)
            apply()
        }
        return true
    }

    /**
     * Runs [show] while the app is signed in to [account]; false, without running it, when it no longer is. Signing out
     * waits for [show] and then clears the shade, so work that was under way for an account leaves nothing behind.
     */
    @Synchronized
    fun whileSignedInTo(context: Context, account: Credentials, show: () -> Unit): Boolean {
        if (!account.isSameAccount(getCredentials(context))) return false
        show()
        return true
    }

    fun getCredentials(context: Context): Credentials? {
        val prefs = getEncryptedPrefs(context)
        val serverUrl = prefs.getString(KEY_SERVER_URL, null)
        val username = prefs.getString(KEY_USERNAME, null)
        val token = prefs.getString(KEY_AUTH_TOKEN, null)

        return if (serverUrl != null && username != null && token != null) {
            Log.d(TAG, "Loaded credentials for user: $username")
            val renewedAt = if (prefs.contains(KEY_TOKEN_RENEWED_AT)) prefs.getLong(KEY_TOKEN_RENEWED_AT, 0) else null
            Credentials(serverUrl, username, token, renewedAt)
        } else {
            Log.d(TAG, "No credentials found")
            null
        }
    }

    fun getActivityWatchKey(context: Context): String? =
        getEncryptedPrefs(context, "ActivityWatchLocalSecrets").getString("key", null)

    fun saveActivityWatchKey(context: Context, key: String?) {
        getEncryptedPrefs(context, "ActivityWatchLocalSecrets").edit().putString("key", key).apply()
    }

    @Synchronized
    fun clearCredentials(context: Context) {
        Log.d(TAG, "Clearing credentials")
        getEncryptedPrefs(context).edit().clear().apply()
        clearAccountNotifications(context)
    }

    fun hasCredentials(context: Context): Boolean {
        return getCredentials(context) != null
    }
}
