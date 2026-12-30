package net.aurboda

import android.app.NotificationManager
import android.content.Context
import android.util.Log

private const val TAG = "AccountNotifications"

/** Not the account's: what is still running (a timer, the sensors), which is ongoing, and "Signed out of Aurboda". */
fun isAccountNotification(id: Int, isOngoing: Boolean): Boolean = !isOngoing && id != SIGNED_OUT_NOTIFICATION_ID

/**
 * Takes what the app has shown for an account out of the shade. By what stays rather than by a mark on what goes,
 * so it also takes what an older version of the app posted.
 */
fun clearAccountNotifications(context: Context) {
    try {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.activeNotifications
            .filter { isAccountNotification(it.id, it.isOngoing) }
            .forEach { manager.cancel(it.tag, it.id) }
    } catch (e: Exception) {
        Log.w(TAG, "Clearing the shade failed: ${e.message}")
    }
}
