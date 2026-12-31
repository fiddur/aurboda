package net.aurboda

import android.content.Context
import android.content.SharedPreferences
import android.util.Log
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import net.aurboda.ble.SensorService
import net.aurboda.ble.TreadmillAutoLogPrefs
import net.aurboda.phonesensors.movePhoneSensorReadings
import net.aurboda.widget.changeWidgetAccount
import net.aurboda.widget.forgetWidgetData
import net.aurboda.widget.refreshDataWidgets
import net.aurboda.widget.showWidgetsOf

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

        val account: AccountName get() = accountName(serverUrl, username)

        /** Whatever the token: a renewed or replaced one is for the same account. */
        fun isSameAccount(other: Credentials?): Boolean = account == other?.account
    }

    @Synchronized
    fun saveCredentials(context: Context, serverUrl: String, username: String, token: String) {
        Log.d(TAG, "Saving credentials for user: $username, server: $serverUrl")
        // First, since it throws when the store cannot be read, and nothing may have changed then.
        val signedIn = getCredentials(context)
        val account = accountName(serverUrl, username)
        val before = lastAccount(context)
        claimUnnamedMarks(context, before ?: account)
        movePhoneSensorReadings(context, from = null, to = before ?: account)
        TreadmillAutoLogPrefs.moveOutcomes(context, from = null, to = before ?: account)
        before?.let { showWidgetsOf(context, it) }
        getEncryptedPrefs(context).edit().apply {
            putString(KEY_SERVER_URL, serverUrl)
            putString(KEY_USERNAME, username)
            putString(KEY_AUTH_TOKEN, token)
            remove(KEY_TOKEN_RENEWED_AT)
            apply()
        }
        if (account != signedIn?.account) clearAccountNotifications(context)
        if (account != before) {
            clearCachedLists(context)
            forgetWidgetData(context)
            before?.let { WebKept.forget(context, it.server_url) }
            SensorService.restart(context)
        }
        changeWidgetAccount(context, account)
        claimUnnamedEntries(context) { account }
        if (account != signedIn?.account) refreshDataWidgets(context, atOnce = true)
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
     * waits for [show] and then clears the shade and has the widgets drawn anew, and another sign-in clears the cached
     * lists, so work that was under way for an account leaves nothing behind.
     */
    @Synchronized
    fun whileSignedInTo(context: Context, account: Credentials, show: () -> Unit): Boolean {
        if (!account.isSameAccount(getCredentials(context))) return false
        show()
        return true
    }

    /** Waits for a sign-in under way: without that, the name could be one account's and the token the next one's. */
    @Synchronized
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

    /**
     * The account signed in now, or that last was: what the app keeps while signed out is still that one's.
     * Null as well when the store cannot be read, since the app's start asks for it. Waits for a sign-in under way.
     */
    @Synchronized
    fun lastAccount(context: Context): AccountName? =
        accountOrNull {
            val prefs = getEncryptedPrefs(context)
            val serverUrl = prefs.getString(KEY_SERVER_URL, null)
            val username = prefs.getString(KEY_USERNAME, null)
            if (serverUrl != null && username != null) accountName(serverUrl, username) else null
        }

    /** Null with nobody signed in, and when the store cannot be read. */
    fun signedInAccount(context: Context): AccountName? = accountOrNull { getCredentials(context)?.account }

    private inline fun accountOrNull(read: () -> AccountName?): AccountName? =
        try {
            read()
        } catch (e: Exception) {
            Log.w(TAG, "Reading the account failed", e)
            null
        }

    fun getActivityWatchKey(context: Context): String? =
        getEncryptedPrefs(context, "ActivityWatchLocalSecrets").getString("key", null)

    fun saveActivityWatchKey(context: Context, key: String?) {
        getEncryptedPrefs(context, "ActivityWatchLocalSecrets").edit().putString("key", key).apply()
    }

    /** Signs out. The server and the user name stay, for [lastAccount]. */
    @Synchronized
    fun clearCredentials(context: Context) {
        Log.d(TAG, "Clearing credentials")
        getEncryptedPrefs(context).edit().remove(KEY_AUTH_TOKEN).remove(KEY_TOKEN_RENEWED_AT).apply()
        clearAccountNotifications(context)
        forgetWidgetData(context)
        lastAccount(context)?.let { WebKept.forget(context, it.server_url) }
        refreshDataWidgets(context, atOnce = true)
    }

    fun hasCredentials(context: Context): Boolean {
        return getCredentials(context) != null
    }
}
