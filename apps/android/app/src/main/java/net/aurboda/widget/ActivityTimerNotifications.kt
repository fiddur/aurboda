package net.aurboda.widget

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import net.aurboda.MainActivity
import net.aurboda.R
import java.time.ZoneId

/**
 * The ongoing notification of each running timer whose widget asks for one: the platform's own chronometer, and
 * Stop and save / Discard, which reach [ActivityTimerActionReceiver]. Not for the run [TimerSoundService] plays,
 * whose foreground notification it is. Kept in line with the records on every
 * render, so a render after a boot posts them again and a stopped, discarded or cleared timer loses its own.
 */
object ActivityTimerNotifications {
    const val CHANNEL_ID = "activity_timers"
    private const val TAG = "ActivityTimerNotify"
    private const val NOTIFICATION_TAG = "activity_timer"

    fun update(
        context: Context,
        records: List<TimerRecord>,
        configs: Map<Int, TimerWidgetConfig>,
        display: (String) -> TimerTypeDisplay,
    ) {
        // The player's foreground notification is the one of the run it plays.
        val playing = TimerSoundService.active?.record_id
        val wanted = records.filter { it.isRunning && !it.refused && it.id != playing && configs[it.widget_id]?.notify == true }
        val wantedIds = wanted.map { notificationId(it) }.toSet()
        val manager = context.getSystemService(NotificationManager::class.java)
        try {
            manager.activeNotifications
                .filter { it.tag == NOTIFICATION_TAG && it.id !in wantedIds }
                .forEach { manager.cancel(NOTIFICATION_TAG, it.id) }
        } catch (e: Exception) {
            Log.w(TAG, "Listing the shown notifications failed: ${e.message}")
        }
        if (wanted.isEmpty()) return
        val compat = NotificationManagerCompat.from(context)
        if (!compat.areNotificationsEnabled()) return
        ensureChannel(context)
        val zone = ZoneId.systemDefault()
        for (record in wanted) {
            try {
                compat.notify(NOTIFICATION_TAG, notificationId(record), build(context, record, display(record.activity_type), zone))
            } catch (e: SecurityException) {
                Log.w(TAG, "notify() denied: ${e.message}")
            }
        }
    }

    fun ensureChannel(context: Context) {
        context.getSystemService(NotificationManager::class.java)?.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, context.getString(R.string.activity_timer_channel_name), NotificationManager.IMPORTANCE_LOW)
                .apply { description = context.getString(R.string.activity_timer_channel_description) },
        )
    }

    private fun notificationId(record: TimerRecord): Int = record.id.hashCode()

    private fun build(context: Context, record: TimerRecord, type: TimerTypeDisplay, zone: ZoneId) =
        NotificationCompat.Builder(context, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(timerNotificationTitle(type))
            .setContentText(timerNotificationText(record, zone))
            .setSubText(context.getString(R.string.activity_timer_widget_name))
            .setCategory(NotificationCompat.CATEGORY_STOPWATCH)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setUsesChronometer(true)
            .setWhen(record.start_millis)
            .setShowWhen(true)
            .setColor(type.color)
            .setContentIntent(openAppIntent(context, record))
            .addAction(0, context.getString(R.string.activity_timer_stop_and_save), recordIntent(context, record, ActivityTimerActionReceiver.ACTION_STOP_RECORD))
            .addAction(0, context.getString(R.string.activity_timer_discard), recordIntent(context, record, ActivityTimerActionReceiver.ACTION_DISCARD_RECORD))
            .build()

    private fun recordIntent(context: Context, record: TimerRecord, action: String): PendingIntent =
        PendingIntent.getBroadcast(
            context,
            notificationId(record),
            Intent(context, ActivityTimerActionReceiver::class.java)
                .setAction(action)
                .putExtra(ActivityTimerActionReceiver.EXTRA_RECORD_ID, record.id),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private fun openAppIntent(context: Context, record: TimerRecord): PendingIntent =
        PendingIntent.getActivity(
            context,
            notificationId(record),
            Intent(context, MainActivity::class.java)
                .setAction(ACTION_OPEN_FROM_NOTIFICATION)
                .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )

    private const val ACTION_OPEN_FROM_NOTIFICATION = "net.aurboda.action.OPEN_FROM_TIMER_NOTIFICATION"
}
