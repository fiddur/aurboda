package net.aurboda

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import io.ktor.client.HttpClient
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull

/** An action button of the notification shown as [notifyId]. */
internal data class TappedAction(
    val serverId: String,
    val key: String,
    val notifyId: Int,
    val channelId: String?,
    val title: String,
)

/** Runs a notification's action button on the server (`POST /notifications/{id}/actions/{key}`). */
class NotificationActionReceiver : BroadcastReceiver() {
    override fun onReceive(
        context: Context,
        intent: Intent,
    ) {
        val serverId = intent.getStringExtra(EXTRA_SERVER_ID)
        val key = intent.getStringExtra(EXTRA_ACTION_KEY)
        if (serverId == null || key == null || !isValidNotificationId(serverId) || !isValidActionKey(key)) {
            Log.w(TAG, "Ignoring an action with an invalid id or key")
            return
        }
        val tapped = TappedAction(
            serverId = serverId,
            key = key,
            notifyId = intent.getIntExtra(EXTRA_ANDROID_ID, androidNotificationId(serverId)),
            channelId = intent.getStringExtra(EXTRA_CHANNEL_ID),
            title = intent.getStringExtra(EXTRA_TITLE) ?: "Aurboda",
        )
        val appContext = context.applicationContext
        val pending = goAsync()
        CoroutineScope(Dispatchers.IO).launch {
            val httpClient = syncHttpClient()
            try {
                runAction(appContext, httpClient, tapped)
            } catch (e: Exception) {
                Log.w(TAG, "Notification action failed: ${e.message}")
            } finally {
                httpClient.close()
                pending.finish()
            }
        }
    }

    /**
     * The notification goes away once its action has run; a failure takes its place, unless the app is no longer
     * signed in to the account whose action it was.
     */
    internal suspend fun runAction(context: Context, httpClient: HttpClient, tapped: TappedAction) {
        val credentials = CredentialsManager.getCredentials(context) ?: return clearAccountNotifications(context)
        // A receiver kept alive by goAsync has about ten seconds before the system gives up on it.
        val ok = withTimeoutOrNull(ACTION_TIMEOUT_MS) {
            runNotificationAction(httpClient, credentials.apiUrl, credentials.authToken, tapped.serverId, tapped.key)
        } == true
        if (ok) {
            NotificationManagerCompat.from(context).cancel(tapped.notifyId)
        } else {
            CredentialsManager.whileSignedInTo(context, credentials) { showFailure(context, tapped) }
        }
    }

    private fun showFailure(context: Context, tapped: TappedAction) {
        val manager = NotificationManagerCompat.from(context)
        if (!manager.areNotificationsEnabled()) return
        val channel = tapped.channelId ?: OTHER_NOTIFICATION_CHANNEL.id
        if (tapped.channelId == null) NotificationWorker.ensureCentralChannel(context, OTHER_NOTIFICATION_CHANNEL)
        val text = "Could not do that. Open Aurboda to try again."
        val notification = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(tapped.title)
            .setContentText(text)
            .setAutoCancel(true)
            .setContentIntent(NotificationWorker.tapIntent(context, tapped.notifyId, null, null))
            .build()
        try {
            manager.notify(tapped.notifyId, notification)
        } catch (e: SecurityException) {
            Log.w(TAG, "notify() denied: ${e.message}")
        }
    }

    companion object {
        private const val TAG = "NotificationAction"
        private const val ACTION_TIMEOUT_MS = 8_000L
        const val EXTRA_SERVER_ID = "net.aurboda.notification_server_id"
        const val EXTRA_ACTION_KEY = "net.aurboda.notification_action_key"
        const val EXTRA_ANDROID_ID = "net.aurboda.notification_android_id"
        const val EXTRA_CHANNEL_ID = "net.aurboda.notification_channel_id"
        const val EXTRA_TITLE = "net.aurboda.notification_title"
    }
}
