package net.aurboda.widget

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import net.aurboda.MainActivity
import net.aurboda.R
import net.aurboda.getCachedActivityTypeCatalog
import net.aurboda.getCachedActivityTypes
import net.aurboda.resolveActivityType
import java.time.Instant
import java.time.ZoneId

private const val TAG = "ActivityTimerWidget"

private const val CODE_TAP = 0
private const val CODE_DISCARD = 1
private const val CODE_OPEN = 2
private const val CODE_TRAMPOLINE = 3

/** Unique per widget, slot (0–3) and action (0–3), so no two of the widget's PendingIntents overwrite each other. */
private fun requestCode(widgetId: Int, slot: Int, action: Int): Int = widgetId * 16 + slot * 4 + action

private const val ACTION_OPEN_ACTIVITY = "net.aurboda.action.OPEN_TIMER_ACTIVITY"

fun timerDetailPath(serverId: String): String = "/detail/activity/$serverId"

/** The placed widgets of both timer providers. */
fun timerWidgetIds(context: Context): List<Int> {
    val manager = AppWidgetManager.getInstance(context)
    return singleTimerWidgetIds(context, manager) + multiTimerWidgetIds(context, manager)
}

private fun singleTimerWidgetIds(context: Context, manager: AppWidgetManager): List<Int> =
    manager.getAppWidgetIds(ComponentName(context, ActivityTimerWidgetProvider::class.java)).toList()

private fun multiTimerWidgetIds(context: Context, manager: AppWidgetManager): List<Int> =
    manager.getAppWidgetIds(ComponentName(context, ActivityTimersWidgetProvider::class.java)).toList()

/** How each activity type looks, from the cached types and catalogue. */
fun timerTypeResolver(context: Context): (String) -> TimerTypeDisplay {
    val types = getCachedActivityTypes(context)
    val catalog = getCachedActivityTypeCatalog(context)
    return { name -> timerTypeDisplay(name, resolveActivityType(name, types, catalog)) }
}

/** Renders every timer widget from the stored state and brings the ongoing notifications in line with it. */
fun renderActivityTimers(context: Context) {
    val manager = AppWidgetManager.getInstance(context)
    val state = ActivityTimerStore.read(context)
    val resolve = timerTypeResolver(context)
    val now = System.currentTimeMillis()
    val zone = ZoneId.systemDefault()
    val singles = singleTimerWidgetIds(context, manager)
    val multis = multiTimerWidgetIds(context, manager)
    for (id in singles) {
        try {
            manager.updateAppWidget(id, singleTimerViews(context, manager, id, state, resolve, now, zone))
        } catch (e: Exception) {
            Log.e(TAG, "Rendering timer widget $id failed", e)
        }
    }
    for (id in multis) {
        try {
            manager.updateAppWidget(id, multiTimerViews(context, id, state, resolve))
        } catch (e: Exception) {
            Log.e(TAG, "Rendering timers widget $id failed", e)
        }
    }
    val placed = (singles + multis).toSet()
    TimerSoundService.followTimerRecords(context, state.records)
    ActivityTimerNotifications.update(context, state.records, state.configs.filterKeys { it in placed }, resolve)
}

private fun chronometerBase(startMillis: Long): Long = SystemClock.elapsedRealtime() - (System.currentTimeMillis() - startMillis)

private fun singleTimerViews(
    context: Context,
    manager: AppWidgetManager,
    widgetId: Int,
    state: TimerStoreState,
    resolve: (String) -> TimerTypeDisplay,
    now: Long,
    zone: ZoneId,
): RemoteViews {
    val config = state.configs[widgetId]
    val type = config?.let { singleTimerType(it, state.records) }?.let(resolve)
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    val totals = type?.let { timerTotalsFor(state.totals, it.name, today) }
    val types = getCachedActivityTypes(context)
    val timerOf = { record: TimerRecord -> typeTimer(types, record.activity_type, record.timer_id) }
    val perSize =
        widgetSizes(manager, widgetId).associateWith { size ->
            val bucket = timerBucket(size.width)
            val view = timerWidgetView(config, type, state.records, state.lasts[widgetId], totals, bucket, now, zone, timerOf)
            if (bucket == TimerBucket.Small) {
                smallViews(context, widgetId, config, type, view)
            } else {
                timerViews(context, widgetId, config, type, view, wide = bucket == TimerBucket.Wide)
            }
        }
    return if (perSize.size == 1) perSize.values.first() else RemoteViews(perSize)
}

private fun RemoteViews.paintIcon(circleId: Int, iconId: Int, type: TimerTypeDisplay?) {
    setInt(circleId, "setColorFilter", type?.color ?: TIMER_NEUTRAL_COLOR)
    setTextViewText(iconId, type?.icon ?: "+")
}

private fun RemoteViews.paintRunning(tintId: Int, outlineId: Int, color: Int?) {
    val visibility = if (color != null) View.VISIBLE else View.GONE
    setViewVisibility(tintId, visibility)
    setViewVisibility(outlineId, visibility)
    if (color != null) {
        setInt(tintId, "setColorFilter", color)
        setInt(outlineId, "setColorFilter", color)
    }
}

private fun rootIntent(context: Context, widgetId: Int, config: TimerWidgetConfig?, view: TimerWidgetView): PendingIntent =
    when {
        config == null -> configureIntent(context, widgetId)
        else ->
            tapIntent(
                context, widgetId, 0, view.activityType,
                trampoline = (config.open_after_stop && view.tapFinishes) || tapStartsTimerSound(config, view.activityType),
            )
    }

private fun smallViews(
    context: Context,
    widgetId: Int,
    config: TimerWidgetConfig?,
    type: TimerTypeDisplay?,
    view: TimerWidgetView,
): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_activity_timer_small).apply {
        paintIcon(R.id.timer_icon_bg, R.id.timer_icon, type)
        val running = view.runningSince
        paintRunning(R.id.timer_tint, R.id.timer_outline, if (running != null) type?.color else null)
        setTextViewText(R.id.timer_name, type?.displayName ?: view.title)
        setViewVisibility(R.id.timer_name, if (running == null) View.VISIBLE else View.GONE)
        setViewVisibility(R.id.timer_chrono, if (running != null) View.VISIBLE else View.GONE)
        setChronometer(R.id.timer_chrono, chronometerBase(running ?: System.currentTimeMillis()), null, running != null)
        setChronometerCountDown(R.id.timer_chrono, view.countDown)
        setOnClickPendingIntent(R.id.widget_root, rootIntent(context, widgetId, config, view))
    }

private fun timerViews(
    context: Context,
    widgetId: Int,
    config: TimerWidgetConfig?,
    type: TimerTypeDisplay?,
    view: TimerWidgetView,
    wide: Boolean,
): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_activity_timer).apply {
        paintIcon(R.id.timer_icon_bg, R.id.timer_icon, type)
        val running = view.runningSince
        paintRunning(R.id.timer_tint, R.id.timer_outline, if (running != null) type?.color else null)
        setTextViewText(R.id.timer_title, view.title)
        setViewVisibility(R.id.timer_title, if (running == null) View.VISIBLE else View.GONE)
        setViewVisibility(R.id.timer_chrono, if (running != null) View.VISIBLE else View.GONE)
        setChronometer(R.id.timer_chrono, chronometerBase(running ?: System.currentTimeMillis()), null, running != null)
        setChronometerCountDown(R.id.timer_chrono, view.countDown)
        setTextViewText(R.id.timer_subtitle, view.subtitle)

        setViewVisibility(R.id.timer_discard, if (view.showDiscard) View.VISIBLE else View.GONE)
        if (view.showDiscard) setOnClickPendingIntent(R.id.timer_discard, discardIntent(context, widgetId))

        val details = view.detailsId
        setViewVisibility(R.id.timer_pills, if (details != null || view.showUndo) View.VISIBLE else View.GONE)
        setViewVisibility(R.id.timer_details, if (details != null) View.VISIBLE else View.GONE)
        if (details != null) setOnClickPendingIntent(R.id.timer_details, openDetailIntent(context, widgetId, details))
        setViewVisibility(R.id.timer_undo, if (view.showUndo) View.VISIBLE else View.GONE)
        if (view.showUndo) setOnClickPendingIntent(R.id.timer_undo, discardIntent(context, widgetId))

        val showButton = wide && config != null
        setViewVisibility(R.id.timer_button, if (showButton) View.VISIBLE else View.GONE)
        if (showButton) {
            val stop = view.button == TimerButton.Stop
            setImageViewResource(R.id.timer_button_bg, if (stop) R.drawable.widget_timer_button_filled else R.drawable.widget_timer_button_outline)
            setTextViewText(R.id.timer_button_glyph, view.button.glyph)
            setTextColor(R.id.timer_button_glyph, if (stop) STOP_RED else WHITE)
        }
        setOnClickPendingIntent(R.id.widget_root, rootIntent(context, widgetId, config, view))
    }

private const val STOP_RED: Int = 0xFFE53935.toInt()
private const val WHITE: Int = 0xFFFFFFFF.toInt()

private fun multiTimerViews(
    context: Context,
    widgetId: Int,
    state: TimerStoreState,
    resolve: (String) -> TimerTypeDisplay,
): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_activity_timers).apply {
        removeAllViews(R.id.timer_slots)
        val config = state.configs[widgetId]
        if (config == null) {
            setViewVisibility(R.id.timer_status, View.VISIBLE)
            setOnClickPendingIntent(R.id.widget_root, configureIntent(context, widgetId))
            return@apply
        }
        setViewVisibility(R.id.timer_status, View.GONE)
        val slots = timerSlotViews(config, config.activity_types.map(resolve), state.records, System.currentTimeMillis())
        slots.forEachIndexed { index, slot -> addView(R.id.timer_slots, slotViews(context, widgetId, index, config, slot)) }
    }

private fun slotViews(
    context: Context,
    widgetId: Int,
    slot: Int,
    config: TimerWidgetConfig,
    view: TimerSlotView,
): RemoteViews =
    RemoteViews(context.packageName, R.layout.widget_activity_timers_slot).apply {
        paintIcon(R.id.slot_icon_bg, R.id.slot_icon, view.type)
        val running = view.runningSince
        paintRunning(R.id.slot_tint, R.id.slot_outline, if (running != null) view.type.color else null)
        setTextViewText(R.id.slot_name, view.type.displayName)
        setViewVisibility(R.id.slot_name, if (running == null) View.VISIBLE else View.GONE)
        setViewVisibility(R.id.slot_chrono, if (running != null) View.VISIBLE else View.GONE)
        setChronometer(R.id.slot_chrono, chronometerBase(running ?: System.currentTimeMillis()), null, running != null)
        setChronometerCountDown(R.id.slot_chrono, view.countDown)
        setViewVisibility(R.id.slot_discard, if (running != null) View.VISIBLE else View.GONE)
        if (running != null) setOnClickPendingIntent(R.id.slot_discard, discardIntent(context, widgetId))
        setOnClickPendingIntent(
            R.id.slot_root,
            tapIntent(
                context, widgetId, slot, view.type.name,
                trampoline = (config.open_after_stop && running != null && !view.countDown) || tapStartsTimerSound(config, view.type.name),
            ),
        )
    }

private fun tapIntent(context: Context, widgetId: Int, slot: Int, activityType: String, trampoline: Boolean): PendingIntent =
    if (trampoline) {
        PendingIntent.getActivity(
            context,
            requestCode(widgetId, slot, CODE_TRAMPOLINE),
            Intent(context, ActivityTimerTapActivity::class.java)
                .setAction(ActivityTimerActionReceiver.ACTION_TAP)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_ANIMATION)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
                .putExtra(ActivityTimerActionReceiver.EXTRA_ACTIVITY_TYPE, activityType),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    } else {
        PendingIntent.getBroadcast(
            context,
            requestCode(widgetId, slot, CODE_TAP),
            Intent(context, ActivityTimerActionReceiver::class.java)
                .setAction(ActivityTimerActionReceiver.ACTION_TAP)
                .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId)
                .putExtra(ActivityTimerActionReceiver.EXTRA_ACTIVITY_TYPE, activityType),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
    }

private fun discardIntent(context: Context, widgetId: Int): PendingIntent =
    PendingIntent.getBroadcast(
        context,
        requestCode(widgetId, 0, CODE_DISCARD),
        Intent(context, ActivityTimerActionReceiver::class.java)
            .setAction(ActivityTimerActionReceiver.ACTION_DISCARD)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

/** The activity's page in the More tab. The action keeps it apart from other widgets' MainActivity intents. */
fun openActivityDetailIntent(context: Context, serverId: String): Intent =
    Intent(context, MainActivity::class.java)
        .setAction(ACTION_OPEN_ACTIVITY)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
        .putExtra(MainActivity.EXTRA_OPEN_TAB, MainActivity.TAB_MORE)
        .putExtra(MainActivity.EXTRA_MORE_PATH, timerDetailPath(serverId))

private fun openDetailIntent(context: Context, widgetId: Int, serverId: String): PendingIntent =
    PendingIntent.getActivity(
        context,
        requestCode(widgetId, 0, CODE_OPEN),
        openActivityDetailIntent(context, serverId),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )

private fun configureIntent(context: Context, widgetId: Int): PendingIntent =
    PendingIntent.getActivity(
        context,
        requestCode(widgetId, 1, CODE_OPEN),
        Intent(context, ActivityTimerConfigActivity::class.java)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(AppWidgetManager.EXTRA_APPWIDGET_ID, widgetId),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
