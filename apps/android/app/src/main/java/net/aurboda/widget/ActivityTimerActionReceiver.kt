package net.aurboda.widget

import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.widget.Toast
import java.util.UUID

/**
 * Every tap on a timer widget or its notification: changes the stored state at once, re-renders, and enqueues
 * the sync. No network here, so it needs no `goAsync`.
 */
class ActivityTimerActionReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val app = context.applicationContext
        val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val tap =
            when (intent.action) {
                ACTION_TAP -> performWidgetTap(app, widgetId, intent.getStringExtra(EXTRA_ACTIVITY_TYPE) ?: return)
                ACTION_DISCARD -> performWidgetDiscard(app, widgetId)
                ACTION_STOP_RECORD -> {
                    val id = intent.getStringExtra(EXTRA_RECORD_ID) ?: return
                    ActivityTimerStore.tap(app) { records, _ -> stopRecord(records, id, System.currentTimeMillis()) }
                }
                ACTION_DISCARD_RECORD -> {
                    val id = intent.getStringExtra(EXTRA_RECORD_ID) ?: return
                    ActivityTimerStore.tap(app) { records, _ -> discardRecord(records, id) }
                }
                else -> return
            }
        afterTimerTap(app, tap)
        if (tap.status != TimerTapStatus.None) ActivityTimerSyncWorker.enqueue(app)
    }

    companion object {
        const val ACTION_TAP = "net.aurboda.action.TIMER_TAP"
        const val ACTION_DISCARD = "net.aurboda.action.TIMER_DISCARD"
        const val ACTION_STOP_RECORD = "net.aurboda.action.TIMER_STOP_RECORD"
        const val ACTION_DISCARD_RECORD = "net.aurboda.action.TIMER_DISCARD_RECORD"
        const val EXTRA_ACTIVITY_TYPE = "net.aurboda.timer_activity_type"
        const val EXTRA_RECORD_ID = "net.aurboda.timer_record_id"
    }
}

private val noTap = TimerTap(emptyList(), TimerTapStatus.None)

/** A tap on [widgetId] for [activityType]; nothing for a widget not set up, or a type it no longer has. */
fun performWidgetTap(context: Context, widgetId: Int, activityType: String): TimerTap {
    val config = ActivityTimerStore.config(context, widgetId) ?: return noTap
    return ActivityTimerStore.tap(context) { records, _ ->
        if (isTimerTapType(config, records, activityType)) {
            tapWidget(records, config, activityType, System.currentTimeMillis(), UUID.randomUUID().toString())
        } else {
            TimerTap(records, TimerTapStatus.None)
        }
    }
}

/** ✕ on [widgetId]: discards its running timer, or on a single-tap widget undoes its recent log. */
fun performWidgetDiscard(context: Context, widgetId: Int): TimerTap {
    val config = ActivityTimerStore.config(context, widgetId) ?: return noTap
    return ActivityTimerStore.tap(context) { records, lasts ->
        val running = records.any { it.widget_id == widgetId && it.isRunning }
        if (config.single_tap && !running) {
            undoLog(records, lasts[widgetId], widgetId, System.currentTimeMillis())
        } else {
            discardRunning(records, widgetId)
        }
    }
}

/** Re-renders after a tap, schedules a log's Undo to go away, and says when a stop was a mis-tap. */
fun afterTimerTap(context: Context, tap: TimerTap) {
    renderActivityTimers(context)
    val record = tap.record
    if (tap.status == TimerTapStatus.Logged && record != null) ActivityTimerRenderWorker.scheduleUndoExpiry(context, record.widget_id)
    timerTapNotice(tap)?.let { Toast.makeText(context, it, Toast.LENGTH_SHORT).show() }
}
