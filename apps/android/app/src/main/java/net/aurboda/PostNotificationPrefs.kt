package net.aurboda

import android.content.Context
import java.time.Instant

/**
 * Persistent settings for the home-timeline post notifier: the user's global
 * on/off toggle and, per account, the high-water marks (latest one already notified
 * about, ISO string). Stored in the shared app prefs alongside the background-sync flag.
 */
private const val POST_NOTIF_PREFS = "AurbodaAppPrefs"
private const val POST_NOTIF_ENABLED_KEY = "postNotificationsEnabled"
private const val POST_NOTIF_HIGH_WATER_KEY = "postNotificationsHighWater"
private const val CENTRAL_NOTIF_HIGH_WATER_KEY = "centralNotificationsHighWater"
private const val REMINDER_POLL_AT_KEY = "reminderPollAt"

private fun postNotifPrefs(context: Context) =
    context.getSharedPreferences(POST_NOTIF_PREFS, Context.MODE_PRIVATE)

fun isPostNotificationsEnabled(context: Context): Boolean =
    postNotifPrefs(context).getBoolean(POST_NOTIF_ENABLED_KEY, false)

/**
 * Whether an on/off choice has ever been recorded (by the user's toggle or a
 * completed auto-enable). Guards the launch-time auto-enable so it never
 * overrides an explicit "off".
 */
fun isPostNotificationsChoiceMade(context: Context): Boolean =
    postNotifPrefs(context).contains(POST_NOTIF_ENABLED_KEY)

fun setPostNotificationsEnabled(context: Context, enabled: Boolean) {
    postNotifPrefs(context).edit().putBoolean(POST_NOTIF_ENABLED_KEY, enabled).apply()
}

private fun markKey(mark: String, account: AccountName): String = "$mark/${account.server_url}/${account.username}"

private fun getMark(context: Context, mark: String, account: AccountName): Instant? {
    val raw = postNotifPrefs(context).getString(markKey(mark, account), null) ?: return null
    return runCatching { Instant.parse(raw) }.getOrNull()
}

private fun setMark(context: Context, mark: String, account: AccountName, highWater: Instant) {
    postNotifPrefs(context).edit().putString(markKey(mark, account), highWater.toString()).apply()
}

/** Latest post [account] was already notified about, or null if the notifier hasn't run for it yet. */
fun getNotifyHighWater(context: Context, account: AccountName): Instant? =
    getMark(context, POST_NOTIF_HIGH_WATER_KEY, account)

fun setNotifyHighWater(context: Context, account: AccountName, highWater: Instant) =
    setMark(context, POST_NOTIF_HIGH_WATER_KEY, account, highWater)

/** Newest central notification of [account] already seen by the push poll, or null before its first run. */
fun getCentralNotifyHighWater(context: Context, account: AccountName): Instant? =
    getMark(context, CENTRAL_NOTIF_HIGH_WATER_KEY, account)

fun setCentralNotifyHighWater(context: Context, account: AccountName, highWater: Instant) =
    setMark(context, CENTRAL_NOTIF_HIGH_WATER_KEY, account, highWater)

/** Gives the marks of a version that kept one per phone to [account]. */
fun claimUnnamedMarks(context: Context, account: AccountName) {
    val prefs = postNotifPrefs(context)
    // Read once: a poll and a sign-in may claim at the same moment.
    val unnamed = listOf(POST_NOTIF_HIGH_WATER_KEY, CENTRAL_NOTIF_HIGH_WATER_KEY)
        .mapNotNull { mark -> prefs.getString(mark, null)?.let { mark to it } }
    if (unnamed.isEmpty()) return
    prefs.edit().apply {
        unnamed.forEach { (mark, highWater) ->
            putString(markKey(mark, account), highWater)
            remove(mark)
        }
        apply()
    }
}

/** When the extra reminder poll last scheduled runs, or null before the first one. */
fun getReminderPollAt(context: Context): Instant? {
    val raw = postNotifPrefs(context).getString(REMINDER_POLL_AT_KEY, null) ?: return null
    return runCatching { Instant.parse(raw) }.getOrNull()
}

fun setReminderPollAt(context: Context, at: Instant) {
    postNotifPrefs(context).edit().putString(REMINDER_POLL_AT_KEY, at.toString()).apply()
}

fun clearReminderPollAt(context: Context) {
    postNotifPrefs(context).edit().remove(REMINDER_POLL_AT_KEY).apply()
}
