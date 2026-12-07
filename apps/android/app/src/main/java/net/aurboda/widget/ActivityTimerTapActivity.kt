package net.aurboda.widget

import android.appwidget.AppWidgetManager
import android.content.Intent
import android.os.Bundle
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import net.aurboda.MainActivity
import net.aurboda.R

private const val INLINE_SYNC_MILLIS = 5_000L

/**
 * The tap of a widget with "Open the activity after stopping" on, when it stops a timer or logs: makes the same
 * change as [ActivityTimerActionReceiver], sends it at once (for up to five seconds), and opens the activity's
 * page, or the app with a note that it is saved on the phone when it could not be sent. No UI of its own.
 */
class ActivityTimerTapActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        if (savedInstanceState != null) {
            finish()
            return
        }
        val app = applicationContext
        val widgetId = intent.getIntExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, AppWidgetManager.INVALID_APPWIDGET_ID)
        val type = intent.getStringExtra(ActivityTimerActionReceiver.EXTRA_ACTIVITY_TYPE)
        if (widgetId == AppWidgetManager.INVALID_APPWIDGET_ID || type == null) {
            finish()
            return
        }
        val tap = performWidgetTap(app, widgetId, type)
        afterTimerTap(app, tap)
        val record = tap.record?.takeIf { tap.status == TimerTapStatus.Stopped || tap.status == TimerTapStatus.Logged }
        if (record == null) {
            if (tap.status != TimerTapStatus.None) ActivityTimerSyncWorker.enqueue(app)
            finish()
            return
        }
        lifecycleScope.launch {
            withTimeoutOrNull(INLINE_SYNC_MILLIS) { runActivityTimerSync(app, reconcile = false) }
            val serverId = ActivityTimerStore.find(app, record.id)?.server_id
            renderActivityTimers(app)
            ActivityTimerSyncWorker.enqueue(app)
            if (serverId != null) {
                startActivity(openActivityDetailIntent(app, serverId))
            } else {
                startActivity(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
                Toast.makeText(app, R.string.activity_timer_saved_offline, Toast.LENGTH_LONG).show()
            }
            finish()
        }
    }
}
