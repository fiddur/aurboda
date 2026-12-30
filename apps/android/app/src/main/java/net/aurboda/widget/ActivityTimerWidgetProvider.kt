package net.aurboda.widget

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.os.Bundle
import net.aurboda.AccountName

/**
 * Activity timer: one type per widget, 1×1 to 4×1 and wider. A tap starts a timer and the next stops it and saves
 * the activity, or with single tap logs a point at once. See [renderActivityTimers] and [ActivityTimerActionReceiver].
 */
class ActivityTimerWidgetProvider : AppWidgetProvider() {
    override fun onReceive(context: Context, intent: Intent) {
        super.onReceive(context, intent)
        if (intent.action == ACTION_UPDATE_WIDGETS) refreshActivityTimers(context)
    }

    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        refreshActivityTimers(context)
    }

    override fun onAppWidgetOptionsChanged(context: Context, appWidgetManager: AppWidgetManager, appWidgetId: Int, newOptions: Bundle) {
        renderActivityTimers(context)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        removeActivityTimerWidgets(context, appWidgetIds)
    }

    companion object {
        const val ACTION_UPDATE_WIDGETS = "net.aurboda.ACTION_UPDATE_TIMER_WIDGETS"

        /** Draws every widget of both timer providers, and their notifications, without making the caller wait for it. */
        fun triggerUpdate(context: Context) {
            context.sendBroadcast(Intent(context, ActivityTimerWidgetProvider::class.java).setAction(ACTION_UPDATE_WIDGETS))
        }
    }
}

/** Activity timers: 2–4 types in one row; tapping another type switches the timer to it. */
class ActivityTimersWidgetProvider : AppWidgetProvider() {
    override fun onUpdate(context: Context, appWidgetManager: AppWidgetManager, appWidgetIds: IntArray) {
        refreshActivityTimers(context)
    }

    override fun onDeleted(context: Context, appWidgetIds: IntArray) {
        removeActivityTimerWidgets(context, appWidgetIds)
    }
}

/**
 * Also what runs after a reboot: the render rebuilds each chronometer's base and posts the running timers'
 * notifications again from the stored records.
 */
private fun refreshActivityTimers(context: Context) {
    renderActivityTimers(context)
    ActivityTimerSyncWorker.enqueue(context)
}

/** After a sign-in: with another account, its timers take the last one's place, whose sounds stop. */
fun changeTimerAccount(context: Context, account: AccountName) {
    if (!ActivityTimerStore.showAccount(context, account)) return
    TimerSoundService.cancel(context, runId = null)
    ActivityTimerWidgetProvider.triggerUpdate(context)
}

private fun removeActivityTimerWidgets(context: Context, appWidgetIds: IntArray) {
    for (id in appWidgetIds) ActivityTimerStore.clearWidget(context, id)
    renderActivityTimers(context)
    ActivityTimerSyncWorker.enqueue(context)
}
