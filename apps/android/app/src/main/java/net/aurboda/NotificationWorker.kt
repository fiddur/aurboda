package net.aurboda

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import io.ktor.client.HttpClient
import java.time.Instant
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Periodic background poll that shows the server's push notifications
 * (`GET /notifications?push_only=true`): the server decides which kinds are pushed,
 * this worker only fetches, picks the new ones ([decideCentralNotifications]) and
 * posts them. Each run also re-reads the ones still in the shade and withdraws or
 * updates them when they were read elsewhere or revised ([reconcileShownNotifications]).
 * Against a server without `/notifications` it falls back to the timeline-based post
 * notifier ([legacyPoll], deciding with [decideNotifications]).
 */
class NotificationWorker(
    context: Context,
    params: WorkerParameters,
) : CoroutineWorker(context, params) {

    override suspend fun doWork(): Result = pollLock.withLock {
        // The system lists a notification a moment after it was posted, and a sign-out in that moment misses it.
        poll().also { if (!CredentialsManager.hasCredentials(applicationContext)) clearAccountNotifications(applicationContext) }
    }

    /**
     * Shows and marks as seen only while the app is signed in to the account it asked for: what a sign-out keeps from
     * being shown is new again at that account's next sign-in.
     */
    internal suspend fun poll(
        newClient: () -> HttpClient = { syncHttpClient(onTokenRefused = { forgetRefusedToken(applicationContext, it, notify = true) }) },
    ): Result {
        val ctx = applicationContext
        if (!isPostNotificationsEnabled(ctx)) return Result.success()

        val credentials = CredentialsManager.getCredentials(ctx) ?: return Result.success()
        val account = credentials.account
        claimUnnamedMarks(ctx, account)

        val httpClient = newClient()
        try {
            val highWater = initialCentralHighWater(getCentralNotifyHighWater(ctx, account), getNotifyHighWater(ctx, account))
            return when (val fetch = fetchPushNotifications(httpClient, credentials.apiUrl, credentials.authToken, highWater)) {
                PushFetch.Unsupported -> legacyPoll(ctx, httpClient, credentials)
                PushFetch.Failed -> Result.retry()
                is PushFetch.Ok -> {
                    reconcileShown(ctx, httpClient, credentials)
                    val decision = decideCentralNotifications(fetch.page.notifications, highWater)
                    val types = if (decision.toNotify.isEmpty()) {
                        emptyList()
                    } else {
                        fetchNotificationTypes(httpClient, credentials.apiUrl, credentials.authToken)?.types ?: emptyList()
                    }
                    val isSignedIn = CredentialsManager.whileSignedInTo(ctx, credentials) {
                        notificationsOfOnePoll(decision.toNotify, MAX_PER_RUN).forEach { notification ->
                            val channel = notificationChannelFor(notification.type, types)
                            ensureCentralChannel(ctx, channel)
                            postServerNotification(ctx, notification, channel.id, androidNotificationId(notification.id))
                        }
                        setCentralNotifyHighWater(ctx, account, decision.newHighWater)
                    }
                    if (isSignedIn) scheduleNextReminderPoll(ctx, httpClient, credentials.apiUrl, credentials.authToken)
                    Result.success()
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Notification poll failed: ${e.message}")
            return Result.retry()
        } finally {
            httpClient.close()
        }
    }

    /**
     * The periodic poll runs every 15 minutes; a reminder should arrive on time, so one extra poll
     * runs just after the next one is due, unless an earlier one still waits (see [nextReminderPoll]).
     * A failed read schedules nothing and never fails the run.
     */
    private suspend fun scheduleNextReminderPoll(ctx: Context, httpClient: HttpClient, apiUrl: String, authToken: String) {
        try {
            val nextDueAt = fetchReminders(httpClient, apiUrl, authToken)?.nextDueAt
            nextReminderPoll(nextDueAt, getReminderPollAt(ctx), Instant.now())?.let {
                scheduleReminderPoll(ctx, it.delaySeconds)
                setReminderPollAt(ctx, it.at)
            }
        } catch (e: Exception) {
            Log.w(TAG, "Reminder poll scheduling failed: ${e.message}")
        }
    }

    private suspend fun legacyPoll(ctx: Context, httpClient: HttpClient, credentials: CredentialsManager.Credentials): Result {
        val following = fetchFollowingList(httpClient, credentials.apiUrl, credentials.authToken)
            ?: return Result.retry()
        val timeline = fetchTimelinePage(httpClient, credentials.apiUrl, credentials.authToken)
            ?: return Result.retry()

        val notifyActors = following.following.filter { it.notifyOnPost }.map { it.actorUri }.toSet()
        val decision = decideNotifications(timeline.entries, notifyActors, getNotifyHighWater(ctx, credentials.account))

        CredentialsManager.whileSignedInTo(ctx, credentials) {
            if (decision.toNotify.isNotEmpty()) {
                ensureChannel(ctx)
                decision.toNotify.takeLast(MAX_PER_RUN).forEach { postNotification(ctx, it) }
            }
            decision.newHighWater?.let { setNotifyHighWater(ctx, credentials.account, it) }
        }
        return Result.success()
    }

    /** Withdraws the server notifications in the shade that were read elsewhere or deleted, and updates the revised ones. */
    private suspend fun reconcileShown(ctx: Context, httpClient: HttpClient, credentials: CredentialsManager.Credentials) {
        val shown = ctx.getSystemService(NotificationManager::class.java).activeNotifications
            .mapNotNull { sbn ->
                val extras = sbn.notification.extras
                val serverId = extras.getString(EXTRA_SERVER_ID) ?: return@mapNotNull null
                val contentKey = extras.getString(EXTRA_CONTENT_KEY) ?: return@mapNotNull null
                val channelId = sbn.notification.channelId ?: return@mapNotNull null
                if (!isValidNotificationId(serverId)) return@mapNotNull null
                ShownNotification(serverId, sbn.id, channelId, contentKey)
            }
            .distinctBy { it.serverId }
            .take(MAX_RECONCILED)
        if (shown.isEmpty()) return
        val page = fetchPushNotificationsByIds(httpClient, credentials.apiUrl, credentials.authToken, shown.map { it.serverId })
            ?: return
        val decision = reconcileShownNotifications(shown, page.notifications) ?: return
        val manager = NotificationManagerCompat.from(ctx)
        CredentialsManager.whileSignedInTo(ctx, credentials) {
            decision.cancel.forEach { manager.cancel(it) }
            decision.repost.forEach {
                postServerNotification(ctx, it.notification, it.channelId, it.androidId, alertOnce = true)
            }
        }
    }

    private fun postServerNotification(
        ctx: Context,
        notification: ServerNotification,
        channelId: String,
        notifyId: Int,
        alertOnce: Boolean = false,
    ) {
        val manager = NotificationManagerCompat.from(ctx)
        if (!manager.areNotificationsEnabled()) return

        val builder = NotificationCompat.Builder(ctx, channelId)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(notification.title)
            .setAutoCancel(true)
            .setOnlyAlertOnce(alertOnce)
            .addExtras(
                Bundle().apply {
                    putString(EXTRA_SERVER_ID, notification.id)
                    putString(EXTRA_CONTENT_KEY, notificationContentKey(notification))
                },
            )
            .setContentIntent(tapIntent(ctx, notifyId, notification.link, notification.id))
        notification.body?.let { body ->
            builder.setContentText(body).setStyle(NotificationCompat.BigTextStyle().bigText(body))
        }
        notification.actions.forEach { action ->
            val actionIntent = Intent(ctx, NotificationActionReceiver::class.java).apply {
                putExtra(NotificationActionReceiver.EXTRA_SERVER_ID, notification.id)
                putExtra(NotificationActionReceiver.EXTRA_ACTION_KEY, action.key)
                putExtra(NotificationActionReceiver.EXTRA_ANDROID_ID, notifyId)
                putExtra(NotificationActionReceiver.EXTRA_CHANNEL_ID, channelId)
                putExtra(NotificationActionReceiver.EXTRA_TITLE, notification.title)
            }
            val pendingAction = PendingIntent.getBroadcast(
                ctx,
                "${notification.id}:${action.key}".hashCode(),
                actionIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
            builder.addAction(0, action.label, pendingAction)
        }

        try {
            manager.notify(notifyId, builder.build())
        } catch (e: SecurityException) {
            Log.w(TAG, "notify() denied: ${e.message}")
        }
    }

    private fun postNotification(ctx: Context, entry: TimelineEntry) {
        // areNotificationsEnabled covers the runtime POST_NOTIFICATIONS grant on
        // 13+ and the user muting the channel/app — skip quietly if off.
        val manager = NotificationManagerCompat.from(ctx)
        if (!manager.areNotificationsEnabled()) return

        val openIntent = Intent(ctx, MainActivity::class.java).apply {
            flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
            putExtra(MainActivity.EXTRA_OPEN_TAB, MainActivity.TAB_FEED)
        }
        val pendingIntent = PendingIntent.getActivity(
            ctx,
            entry.objectUri.hashCode(),
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

        val notification = NotificationCompat.Builder(ctx, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(entry.authorLabel)
            .setContentText(htmlToSnippet(entry.content))
            .setStyle(NotificationCompat.BigTextStyle().bigText(htmlToSnippet(entry.content, maxLength = 400)))
            .setAutoCancel(true)
            .setGroup(GROUP_KEY)
            .setContentIntent(pendingIntent)
            .build()

        try {
            manager.notify(entry.objectUri.hashCode(), notification)
        } catch (e: SecurityException) {
            Log.w(TAG, "notify() denied: ${e.message}")
        }
    }

    companion object {
        private const val TAG = "NotificationWorker"
        private const val WORK_NAME = "post_notifications_poll"
        private const val CHECK_SOON_WORK_NAME = "notifications_check_soon"
        private const val REMINDER_POLL_WORK_NAME = "notifications_reminder_poll"
        private const val CHANNEL_ID = "post_notifications"
        private const val GROUP_KEY = "net.aurboda.POSTS"
        private const val MAX_PER_RUN = 8
        private const val MAX_RECONCILED = 100
        private const val EXTRA_SERVER_ID = "net.aurboda.server_notification_id"
        private const val EXTRA_CONTENT_KEY = "net.aurboda.server_notification_content"

        /** The periodic poll and [checkSoon] are separate unique works; one lock keeps them from posting the same notification twice. */
        private val pollLock = Mutex()

        fun ensureChannel(context: Context) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val channel = NotificationChannel(
                CHANNEL_ID,
                "New posts",
                NotificationManager.IMPORTANCE_DEFAULT,
            ).apply { description = "Posts from accounts you follow" }
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }

        fun ensureCentralChannel(context: Context, spec: ChannelSpec) {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
            val channel = NotificationChannel(spec.id, spec.name, NotificationManager.IMPORTANCE_DEFAULT)
            context.getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }

        /**
         * Opens [link] (see [notificationTapTarget]); with [serverId] the tap also marks that
         * notification read.
         */
        fun tapIntent(context: Context, requestCode: Int, link: String?, serverId: String?): PendingIntent {
            val target = notificationTapTarget(link)
            val openIntent = Intent(context, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP
                putExtra(MainActivity.EXTRA_OPEN_TAB, target.tab)
                target.morePath?.let { putExtra(MainActivity.EXTRA_MORE_PATH, it) }
                serverId?.let { putExtra(MainActivity.EXTRA_NOTIFICATION_ID, it) }
            }
            return PendingIntent.getActivity(
                context,
                requestCode,
                openIntent,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
            )
        }

        fun schedule(context: Context) {
            ensureChannel(context)
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val request = PeriodicWorkRequestBuilder<NotificationWorker>(15, TimeUnit.MINUTES)
                .setConstraints(constraints)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniquePeriodicWork(WORK_NAME, ExistingPeriodicWorkPolicy.UPDATE, request)
            Log.d(TAG, "Post-notification poll scheduled")
        }

        /** One extra poll shortly, e.g. after a sync that may have raised an auto-share notification. */
        fun checkSoon(context: Context, delaySeconds: Long = 60) {
            if (!isPostNotificationsEnabled(context)) return
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val request = OneTimeWorkRequestBuilder<NotificationWorker>()
                .setConstraints(constraints)
                .setInitialDelay(delaySeconds, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(CHECK_SOON_WORK_NAME, ExistingWorkPolicy.REPLACE, request)
        }

        /** One extra poll just after the next reminder is due; its own unique work, so it and [checkSoon] never cancel each other. */
        fun scheduleReminderPoll(context: Context, delaySeconds: Long) {
            val constraints = Constraints.Builder()
                .setRequiredNetworkType(NetworkType.CONNECTED)
                .build()
            val request = OneTimeWorkRequestBuilder<NotificationWorker>()
                .setConstraints(constraints)
                .setInitialDelay(delaySeconds, TimeUnit.SECONDS)
                .build()
            WorkManager.getInstance(context)
                .enqueueUniqueWork(REMINDER_POLL_WORK_NAME, ExistingWorkPolicy.REPLACE, request)
        }

        fun cancel(context: Context) {
            val workManager = WorkManager.getInstance(context)
            workManager.cancelUniqueWork(WORK_NAME)
            workManager.cancelUniqueWork(REMINDER_POLL_WORK_NAME)
            clearReminderPollAt(context)
            Log.d(TAG, "Post-notification poll cancelled")
        }
    }
}
