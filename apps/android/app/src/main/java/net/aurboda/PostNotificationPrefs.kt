package net.aurboda

import android.content.Context
import java.time.Instant

/**
 * Persistent settings for the home-timeline post notifier: the user's global
 * on/off toggle and the high-water mark (latest post already notified about, ISO
 * string). Stored in the shared app prefs alongside the background-sync flag.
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

/** Latest post already notified about, or null if the notifier hasn't run yet. */
fun getNotifyHighWater(context: Context): Instant? {
    val raw = postNotifPrefs(context).getString(POST_NOTIF_HIGH_WATER_KEY, null) ?: return null
    return runCatching { Instant.parse(raw) }.getOrNull()
}

fun setNotifyHighWater(context: Context, highWater: Instant) {
    postNotifPrefs(context).edit().putString(POST_NOTIF_HIGH_WATER_KEY, highWater.toString()).apply()
}

/** Newest central notification already seen by the push poll, or null before its first run. */
fun getCentralNotifyHighWater(context: Context): Instant? {
    val raw = postNotifPrefs(context).getString(CENTRAL_NOTIF_HIGH_WATER_KEY, null) ?: return null
    return runCatching { Instant.parse(raw) }.getOrNull()
}

fun setCentralNotifyHighWater(context: Context, highWater: Instant) {
    postNotifPrefs(context).edit().putString(CENTRAL_NOTIF_HIGH_WATER_KEY, highWater.toString()).apply()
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
