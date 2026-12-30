package net.aurboda.widget

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import net.aurboda.ActivityTypeDefinition
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException
import java.util.Locale

/** A stop this soon after the start is taken for a mis-tap and nothing is saved. */
const val TIMER_MIS_TAP_MILLIS = 30_000L

/** How long a single-tap log can be undone from its widget. */
const val TIMER_UNDO_MILLIS = 10 * 60_000L

const val TIMER_MULTI_MIN_TYPES = 2
const val TIMER_MULTI_MAX_TYPES = 4

/** Grey for a type with no colour of its own. */
const val TIMER_NEUTRAL_COLOR: Int = 0xFF6B7280.toInt()

/**
 * One placed timer widget. [activity_types] has one type for the single widget, 2–4 for the multi widget.
 * [timer_ids] picks a timer with sounds per type, as the web card's `timer_ids`; single tap ignores it.
 */
@Serializable
data class TimerWidgetConfig(
    val widget_id: Int,
    val activity_types: List<String>,
    val single_tap: Boolean = false,
    val notify: Boolean = false,
    val open_after_stop: Boolean = false,
    val timer_ids: Map<String, String> = emptyMap(),
)

/** The timer with sounds a tap on [activityType] runs, by id: none with single tap. */
fun configTimerId(config: TimerWidgetConfig, activityType: String): String? =
    if (config.single_tap) null else config.timer_ids[activityType]

/**
 * One timer run or single-tap log, kept until the server has it in its final state. The field names are the
 * stored JSON. [create_attempted] is stored before the first create request goes out, so a discard after a lost
 * answer still deletes on the server. A run of a timer with sounds has its [timer_id], and [start_millis] is its
 * start sound: [count_in_from_millis] is when its count-in began, which is not logged.
 */
@Serializable
data class TimerRecord(
    val id: String,
    val widget_id: Int,
    val activity_type: String,
    val start_millis: Long,
    val end_millis: Long? = null,
    val single_tap: Boolean = false,
    val discarded: Boolean = false,
    val mis_tap: Boolean = false,
    val create_attempted: Boolean = false,
    val server_id: String? = null,
    val server_done: Boolean = false,
    val error: String? = null,
    val refused: Boolean = false,
    val fail_count: Int = 0,
    val timer_id: String? = null,
    val count_in_from_millis: Long? = null,
) {
    val isRunning: Boolean get() = !single_tap && end_millis == null && !discarded

    /** Running and still before its start sound: nothing is sent, and a tap cancels it. */
    fun isCountingIn(now: Long): Boolean = isRunning && start_millis > now

    /** The id stop, delete and the detail link use: the server's when known. */
    val sendId: String get() = server_id ?: id

    /** The server does not have it, or not its end. One it refused, or that was discarded, is not waited for. */
    val waitsToBeSent: Boolean get() = !refused && !discarded && (server_id == null || end_millis != null)

    /** On the server in its final state, so it leaves the timers list. */
    val isSettled: Boolean get() = server_done && !discarded
}

enum class TimerTapStatus { Started, Switched, Stopped, MisTap, Discarded, Cancelled, Logged, Undone, None }

/**
 * What a tap did: the new [records], what to tell the user, and the record it is about. [stopped] is the run a
 * switch stopped. [clearLast] means the widget's last result was taken back into [records] (an undone log).
 */
data class TimerTap(
    val records: List<TimerRecord>,
    val status: TimerTapStatus,
    val record: TimerRecord? = null,
    val stopped: TimerRecord? = null,
    val clearLast: Boolean = false,
)

/** The latest record of a widget by start, the list's own winning a tie against its last result. */
fun latestTimerRecord(records: List<TimerRecord>, last: TimerRecord?, widgetId: Int): TimerRecord? {
    val mine = records.filter { it.widget_id == widgetId }
    val newest = mine.maxByOrNull { it.start_millis }
    return when {
        last == null -> newest
        newest == null -> last
        last.start_millis > newest.start_millis -> last
        else -> newest
    }
}

private fun withoutRefused(records: List<TimerRecord>, widgetId: Int): List<TimerRecord> =
    records.filterNot { it.widget_id == widgetId && it.refused }

private fun replace(records: List<TimerRecord>, updated: TimerRecord): List<TimerRecord> =
    records.map { if (it.id == updated.id) updated else it }

/** A stop at [now]: in the count-in a cancel (discarded, nothing sent), else under [TIMER_MIS_TAP_MILLIS] a mis-tap. */
private fun stoppedAt(record: TimerRecord, now: Long): TimerRecord =
    when {
        record.isCountingIn(now) -> record.copy(discarded = true)
        now - record.start_millis < TIMER_MIS_TAP_MILLIS -> record.copy(end_millis = now, discarded = true, mis_tap = true)
        else -> record.copy(end_millis = now)
    }

private fun stopStatus(before: TimerRecord, stopped: TimerRecord, now: Long): TimerTapStatus =
    when {
        before.isCountingIn(now) -> TimerTapStatus.Cancelled
        stopped.mis_tap -> TimerTapStatus.MisTap
        else -> TimerTapStatus.Stopped
    }

/** A new run at [now]; with a [timer], its start is the start sound, after the count-in. */
private fun startedRecord(widgetId: Int, activityType: String, now: Long, newId: String, timer: TimerSpec?) =
    TimerRecord(
        id = newId,
        widget_id = widgetId,
        activity_type = activityType,
        start_millis = now + (timer?.count_in_s ?: 0) * 1000L,
        timer_id = timer?.id,
        count_in_from_millis = timer?.let { now },
    )

/**
 * A tap on a timer widget, or on one slot of the multi widget. Clears the widget's refused record first. With
 * nothing running it starts [activityType], with [timer]'s count-in when it has one; on the running type it stops
 * it; on another type it stops the running one and starts [activityType]. A stop under [TIMER_MIS_TAP_MILLIS] is
 * discarded as a mis-tap, and a stop in the count-in cancels: nothing is sent.
 */
fun tapTimer(
    records: List<TimerRecord>,
    widgetId: Int,
    activityType: String,
    now: Long,
    newId: String,
    timer: TimerSpec? = null,
): TimerTap {
    val cleared = withoutRefused(records, widgetId)
    val running = cleared.firstOrNull { it.widget_id == widgetId && it.isRunning }
    if (running == null) {
        val started = startedRecord(widgetId, activityType, now, newId, timer)
        return TimerTap(cleared + started, TimerTapStatus.Started, started)
    }
    val stopped = stoppedAt(running, now)
    val afterStop = replace(cleared, stopped)
    if (running.activity_type == activityType) {
        return TimerTap(afterStop, stopStatus(running, stopped, now), stopped)
    }
    val started = startedRecord(widgetId, activityType, now, newId, timer)
    return TimerTap(afterStop + started, TimerTapStatus.Switched, started, stopped = stopped)
}

/** A tap on a single-tap widget: a point-in-time log at [now]. Clears the widget's refused record first. */
fun logSingleTap(
    records: List<TimerRecord>,
    widgetId: Int,
    activityType: String,
    now: Long,
    newId: String,
): TimerTap {
    val logged =
        TimerRecord(id = newId, widget_id = widgetId, activity_type = activityType, start_millis = now, single_tap = true)
    return TimerTap(withoutRefused(records, widgetId) + logged, TimerTapStatus.Logged, logged)
}

/**
 * A tap on [config]'s widget for [activityType]. A single-tap widget logs, unless a timer of it is still
 * running from before it was switched to single tap: that one is stopped first.
 */
fun tapWidget(
    records: List<TimerRecord>,
    config: TimerWidgetConfig,
    activityType: String,
    now: Long,
    newId: String,
    timer: TimerSpec? = null,
): TimerTap {
    return if (config.single_tap && runningTimerOf(records, config.widget_id) == null) {
        logSingleTap(records, config.widget_id, activityType, now, newId)
    } else {
        tapTimer(records, config.widget_id, activityType, now, newId, timer.takeIf { !config.single_tap })
    }
}

private fun runningTimerOf(records: List<TimerRecord>, widgetId: Int): TimerRecord? =
    records.firstOrNull { it.widget_id == widgetId && it.isRunning && !it.refused }

/**
 * The type [config]'s single widget shows and taps. A timer still running from before the widget was switched to
 * another type keeps its own, so that a tap stops it rather than starting the new type.
 */
fun singleTimerType(config: TimerWidgetConfig, records: List<TimerRecord>): String? =
    runningTimerOf(records, config.widget_id)?.activity_type ?: config.activity_types.firstOrNull()

/** Whether a tap on [activityType] still belongs to [config]'s widget: one of its types, or the one it runs. */
fun isTimerTapType(config: TimerWidgetConfig, records: List<TimerRecord>, activityType: String): Boolean =
    activityType in config.activity_types || runningTimerOf(records, config.widget_id)?.activity_type == activityType

/** ✕ on a running timer: discarded, never saved. */
fun discardRunning(records: List<TimerRecord>, widgetId: Int): TimerTap {
    val running = records.firstOrNull { it.widget_id == widgetId && it.isRunning } ?: return TimerTap(records, TimerTapStatus.None)
    val discarded = running.copy(discarded = true)
    return TimerTap(replace(records, discarded), TimerTapStatus.Discarded, discarded)
}

/** The notification's Stop and save, on the running record [recordId], with the mis-tap rule; a cancel in the count-in. */
fun stopRecord(records: List<TimerRecord>, recordId: String, now: Long): TimerTap {
    val running = records.firstOrNull { it.id == recordId && it.isRunning } ?: return TimerTap(records, TimerTapStatus.None)
    val stopped = stoppedAt(running, now)
    return TimerTap(replace(records, stopped), stopStatus(running, stopped, now), stopped)
}

/**
 * The player's stop at a timer's length: the running record [recordId] ends at exactly [endMillis], its start +
 * length. No mis-tap rule: the length was chosen.
 */
fun stopRecordAt(records: List<TimerRecord>, recordId: String, endMillis: Long): TimerTap {
    val running = records.firstOrNull { it.id == recordId && it.isRunning } ?: return TimerTap(records, TimerTapStatus.None)
    val stopped = running.copy(end_millis = endMillis)
    return TimerTap(replace(records, stopped), TimerTapStatus.Stopped, stopped)
}

/** The notification's Discard, on the running record [recordId]. */
fun discardRecord(records: List<TimerRecord>, recordId: String): TimerTap {
    val running = records.firstOrNull { it.id == recordId && it.isRunning } ?: return TimerTap(records, TimerTapStatus.None)
    val discarded = running.copy(discarded = true)
    return TimerTap(replace(records, discarded), TimerTapStatus.Discarded, discarded)
}

/**
 * Undo ✕ on a single-tap widget: discards its latest log when that is under [TIMER_UNDO_MILLIS] old. A log the
 * server already has comes back from [last] into the list, discarded, so the sync deletes it.
 */
fun undoLog(records: List<TimerRecord>, last: TimerRecord?, widgetId: Int, now: Long): TimerTap {
    val latest = latestTimerRecord(records, last, widgetId)
    if (latest == null || !latest.single_tap || latest.discarded || now - latest.start_millis >= TIMER_UNDO_MILLIS) {
        return TimerTap(records, TimerTapStatus.None)
    }
    val discarded = latest.copy(discarded = true)
    return if (records.any { it.id == latest.id }) {
        TimerTap(replace(records, discarded), TimerTapStatus.Undone, discarded)
    } else {
        TimerTap(records + discarded, TimerTapStatus.Undone, discarded, clearLast = true)
    }
}

/** What the user sees of a tap's outcome when the widget cannot show it (a toast), or null. */
fun timerTapNotice(tap: TimerTap): String? =
    when {
        tap.status == TimerTapStatus.MisTap || tap.stopped?.mis_tap == true -> MIS_TAP_TEXT
        else -> null
    }

const val MIS_TAP_TEXT = "Under 30 s, not saved"

/** The widget's last result after [finished] left the list: the newest by start wins. */
fun newerLast(current: TimerRecord?, finished: TimerRecord): TimerRecord =
    if (current == null || finished.start_millis >= current.start_millis) finished else current

// --- Totals -----------------------------------------------------------------------------------------------

/** Finished time of one type on the local day of [TimerTotals.date] and the day before. */
@Serializable
data class TimerDayTotals(val today_millis: Long = 0, val yesterday_millis: Long = 0)

/** Today's and yesterday's totals per type, as of the local day [date] (ISO). */
@Serializable
data class TimerTotals(val date: String, val by_type: Map<String, TimerDayTotals> = emptyMap())

/** A finished stretch of one type, in epoch millis. */
data class TimerSpan(val activityType: String, val startMillis: Long, val endMillis: Long)

/** Sums finished [spans] per type, clipped to today (up to [now]) and yesterday in [zone]. */
fun sumTimerTotals(spans: List<TimerSpan>, zone: ZoneId, now: Long): TimerTotals {
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    val todayStart = today.atStartOfDay(zone).toInstant().toEpochMilli()
    val yesterdayStart = today.minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()
    fun overlap(span: TimerSpan, from: Long, to: Long): Long =
        (minOf(span.endMillis, to) - maxOf(span.startMillis, from)).coerceAtLeast(0)
    val byType =
        spans.groupBy { it.activityType }.mapValues { (_, list) ->
            TimerDayTotals(
                today_millis = list.sumOf { overlap(it, todayStart, now) },
                yesterday_millis = list.sumOf { overlap(it, yesterdayStart, todayStart) },
            )
        }
    return TimerTotals(date = today.toString(), by_type = byType)
}

/** The local day before [today]'s start, which the totals query starts from. */
fun timerTotalsWindowStart(zone: ZoneId, now: Long): Long =
    Instant.ofEpochMilli(now).atZone(zone).toLocalDate().minusDays(1).atStartOfDay(zone).toInstant().toEpochMilli()

/**
 * [type]'s totals for [today]: as cached when the cache is from today, rolled over (today becomes yesterday)
 * when it is from yesterday, else unknown.
 */
fun timerTotalsFor(totals: TimerTotals?, type: String, today: LocalDate): TimerDayTotals? {
    if (totals == null) return null
    val cachedDay = runCatching { LocalDate.parse(totals.date) }.getOrNull() ?: return null
    val cached = totals.by_type[type] ?: TimerDayTotals()
    return when (cachedDay) {
        today -> cached
        today.minusDays(1) -> TimerDayTotals(today_millis = 0, yesterday_millis = cached.today_millis)
        else -> null
    }
}

/** Epoch millis of an ISO 8601 date-time with a zone or offset, or null. */
fun parseTimerInstant(iso: String): Long? =
    try {
        OffsetDateTime.parse(iso).toInstant().toEpochMilli()
    } catch (e: DateTimeParseException) {
        runCatching { Instant.parse(iso).toEpochMilli() }.getOrNull()
    }

fun timerIso(millis: Long): String = Instant.ofEpochMilli(millis).toString()

// --- Display ----------------------------------------------------------------------------------------------

/** How an activity type looks on a widget: its icon (an emoji, else its initial) on a circle of [color]. */
data class TimerTypeDisplay(val name: String, val displayName: String, val icon: String, val color: Int)

fun timerTypeDisplay(name: String, definition: ActivityTypeDefinition?): TimerTypeDisplay {
    val displayName = definition?.displayName?.takeIf { it.isNotBlank() } ?: name
    val icon = definition?.icon?.takeIf { it.isNotBlank() && !isImageIcon(it) } ?: displayName.take(1).uppercase(Locale.ROOT)
    return TimerTypeDisplay(name, displayName, icon, parseHexColor(definition?.color) ?: TIMER_NEUTRAL_COLOR)
}

/** An icon that is a picture's address rather than an emoji or text, which a widget can't draw as text. */
fun isImageIcon(icon: String): Boolean {
    val trimmed = icon.trim()
    return trimmed.contains("://") || trimmed.startsWith("/") || trimmed.startsWith("data:")
}

/** `#RGB`, `#RRGGBB` or `#AARRGGBB` as an ARGB int, or null. */
fun parseHexColor(hex: String?): Int? {
    val digits = hex?.trim()?.removePrefix("#") ?: return null
    if (digits.any { it.digitToIntOrNull(16) == null }) return null
    val argb =
        when (digits.length) {
            3 -> "FF" + digits.map { "$it$it" }.joinToString("")
            6 -> "FF$digits"
            8 -> digits
            else -> return null
        }
    return argb.toLong(16).toInt()
}

/** The size the launcher gives a single timer widget. */
enum class TimerBucket { Small, Medium, Wide }

fun timerBucket(widthDp: Float): TimerBucket =
    when {
        widthDp < 120f -> TimerBucket.Small
        widthDp < 260f -> TimerBucket.Medium
        else -> TimerBucket.Wide
    }

enum class TimerWidgetKind { Unconfigured, Idle, Running, Saved, Pending, MisTap, NotSaved, Logged }

/** The round button on the right of the wide widget, and the glyph on it. */
enum class TimerButton(val glyph: String) { Play("▶"), Stop("■"), Plus("+") }

/**
 * Everything a single timer widget shows, decided here so the renderer only copies it. [title] and [subtitle]
 * are the two lines; [runningSince] starts the chronometer in place of the title; [detailsId] is the server id
 * the Add details pill opens.
 */
data class TimerWidgetView(
    val kind: TimerWidgetKind,
    val activityType: String,
    val title: String,
    val subtitle: String,
    val runningSince: Long? = null,
    val showDiscard: Boolean = false,
    val showUndo: Boolean = false,
    val detailsId: String? = null,
    val button: TimerButton = TimerButton.Play,
    /** A tap stops a timer or logs: with open-after-stop it goes through the trampoline. */
    val tapFinishes: Boolean = false,
    /** The chronometer counts down to [runningSince], the start sound: the count-in. */
    val countDown: Boolean = false,
)

private val HOURS_MINUTES: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm", Locale.ROOT)
private val DAY_MONTH: DateTimeFormatter = DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH)

fun timerClock(millis: Long, zone: ZoneId): String = HOURS_MINUTES.format(Instant.ofEpochMilli(millis).atZone(zone))

/** A duration in whole minutes, as "35 min" or "1 h 20 min"; under a minute in seconds. */
fun timerDuration(millis: Long): String {
    val seconds = (millis / 1000).coerceAtLeast(0)
    if (seconds < 60) return "$seconds s"
    val minutes = seconds / 60
    val hours = minutes / 60
    val rest = minutes % 60
    return when {
        hours == 0L -> "$minutes min"
        rest == 0L -> "$hours h"
        else -> "$hours h $rest min"
    }
}

private fun minutesText(millis: Long): String = if (millis < 60_000) "0 min" else timerDuration(millis)

private fun lastLogText(millis: Long, now: Long, zone: ZoneId): String {
    val day = Instant.ofEpochMilli(millis).atZone(zone).toLocalDate()
    val today = Instant.ofEpochMilli(now).atZone(zone).toLocalDate()
    return when (day) {
        today -> "Last ${timerClock(millis, zone)}"
        today.minusDays(1) -> "Last yesterday ${timerClock(millis, zone)}"
        else -> "Last ${DAY_MONTH.format(day)}"
    }
}

const val PENDING_TEXT = "⟳ sends when online"

const val GET_READY_TEXT = "Get ready"

/** The totals line: "Today 12 min", with "· yesterday 45 min" when [withYesterday]. */
fun timerTotalsText(totals: TimerDayTotals, withYesterday: Boolean): String =
    if (withYesterday) {
        "Today ${minutesText(totals.today_millis)} · yesterday ${minutesText(totals.yesterday_millis)}"
    } else {
        "Today ${minutesText(totals.today_millis)}"
    }

/**
 * What [config]'s single widget shows at [bucket]: running first, then the newest of its records and last
 * result — refused, mis-tap, a finished run (saved or waiting to be sent), a recent log — else idle.
 */
fun timerWidgetView(
    config: TimerWidgetConfig?,
    type: TimerTypeDisplay?,
    records: List<TimerRecord>,
    last: TimerRecord?,
    totals: TimerDayTotals?,
    bucket: TimerBucket,
    now: Long,
    zone: ZoneId,
    timerOf: (TimerRecord) -> TimerSpec? = { null },
): TimerWidgetView {
    if (config == null || type == null) {
        return TimerWidgetView(TimerWidgetKind.Unconfigured, "", "Activity timer", "Tap to choose an activity")
    }
    val wide = bucket == TimerBucket.Wide
    val mine = records.filter { it.widget_id == config.widget_id }
    val latest = latestTimerRecord(mine, last, config.widget_id)
    val running = mine.firstOrNull { it.isRunning && !it.refused }
    if (latest?.refused == true) {
        return TimerWidgetView(
            TimerWidgetKind.NotSaved, type.name, "Not saved", latest.error ?: "The server refused it",
            button = if (config.single_tap) TimerButton.Plus else TimerButton.Play,
            tapFinishes = config.single_tap,
        )
    }
    if (running != null && running.isCountingIn(now)) {
        return TimerWidgetView(
            TimerWidgetKind.Running, type.name, type.displayName,
            if (wide) "$GET_READY_TEXT · ${type.displayName}" else GET_READY_TEXT,
            runningSince = running.start_millis, showDiscard = true, button = TimerButton.Stop, countDown = true,
        )
    }
    if (running != null) {
        val since = "since ${timerClock(running.start_millis, zone)}"
        val ofLength = timerOf(running)?.length_s?.let { "of ${formatTimerClock(it.toDouble())}" }
        val subtitle =
            if (wide) {
                listOfNotNull(
                    listOfNotNull(type.displayName, ofLength).joinToString(" "),
                    since,
                    totals?.let { "today ${minutesText(it.today_millis)}" },
                ).joinToString(" · ")
            } else {
                listOfNotNull(ofLength, since).joinToString(" · ")
            }
        return TimerWidgetView(
            TimerWidgetKind.Running, type.name, type.displayName, subtitle,
            runningSince = running.start_millis, showDiscard = true, button = TimerButton.Stop, tapFinishes = true,
        )
    }
    val idleSubtitle =
        when {
            config.single_tap ->
                latest?.takeIf { it.single_tap && !it.discarded }?.let { lastLogText(it.start_millis, now, zone) } ?: "Tap to log"
            totals != null -> timerTotalsText(totals, withYesterday = wide)
            else -> "Tap to start"
        }
    val idle =
        TimerWidgetView(
            TimerWidgetKind.Idle, type.name, type.displayName, idleSubtitle,
            button = if (config.single_tap) TimerButton.Plus else TimerButton.Play,
            tapFinishes = config.single_tap,
        )
    if (latest == null) return idle
    return when {
        latest.single_tap && !latest.discarded && now - latest.start_millis < TIMER_UNDO_MILLIS ->
            TimerWidgetView(
                TimerWidgetKind.Logged, type.name, "Logged ${timerClock(latest.start_millis, zone)}",
                if (latest.server_done) type.displayName else PENDING_TEXT,
                showUndo = true, detailsId = latest.server_id?.takeIf { latest.server_done },
                button = TimerButton.Plus, tapFinishes = config.single_tap,
            )
        latest.mis_tap && !latest.single_tap ->
            idle.copy(kind = TimerWidgetKind.MisTap, subtitle = MIS_TAP_TEXT)
        latest.single_tap || latest.discarded || latest.end_millis == null -> idle
        else -> {
            val end = latest.end_millis
            val saved = "Saved · ${timerDuration(end - latest.start_millis)}"
            if (latest.server_done) {
                idle.copy(
                    kind = TimerWidgetKind.Saved, title = saved,
                    subtitle = "${timerClock(latest.start_millis, zone)}–${timerClock(end, zone)}",
                    detailsId = latest.server_id,
                )
            } else {
                idle.copy(kind = TimerWidgetKind.Pending, title = saved, subtitle = PENDING_TEXT)
            }
        }
    }
}

/** One slot of the multi widget: the type's name, or its chronometer while it runs, counting down in the count-in. */
data class TimerSlotView(
    val type: TimerTypeDisplay,
    val runningSince: Long? = null,
    val countDown: Boolean = false,
)

fun timerSlotViews(
    config: TimerWidgetConfig,
    types: List<TimerTypeDisplay>,
    records: List<TimerRecord>,
    now: Long,
): List<TimerSlotView> {
    val running = runningTimerOf(records, config.widget_id)
    return types.take(TIMER_MULTI_MAX_TYPES).map { type ->
        val mine = running?.takeIf { it.activity_type == type.name }
        TimerSlotView(type, mine?.start_millis, countDown = mine?.isCountingIn(now) == true)
    }
}

/**
 * Whether a tap on [activityType] can start a timer with sounds, so it goes through [ActivityTimerTapActivity]:
 * an activity may start the player's foreground service where a broadcast might not.
 */
fun tapStartsTimerSound(config: TimerWidgetConfig, activityType: String): Boolean = configTimerId(config, activityType) != null

/** The timer [timerId] of [activityType] among the cached [types], or null when it is gone. */
fun typeTimer(types: List<ActivityTypeDefinition>, activityType: String, timerId: String?): TimerSpec? =
    timerId?.let { id -> types.firstOrNull { it.name == activityType }?.timers?.firstOrNull { it.id == id } }

/**
 * The timer facts the server writes into an activity started with a timer (`timerActivityData` in api-spec), for a
 * timer sent as one finished activity: its start never reached the server. [timer] is null for a timer since
 * deleted, which keeps its id only. Null without a timer.
 */
fun timerCreateData(timerId: String?, timer: TimerSpec?): JsonObject? =
    timerId?.let { id ->
        buildJsonObject {
            put("timer_id", id)
            timer?.length_s?.let { put("planned_length_s", it) }
            put("stops_at_length", timer?.stopsAtLength ?: false)
        }
    }

/** The ongoing notification's text for a running record. */
fun timerNotificationText(record: TimerRecord, zone: ZoneId): String = "Started ${timerClock(record.start_millis, zone)}"

fun timerNotificationTitle(type: TimerTypeDisplay): String = "${type.icon} ${type.displayName}".trim()

/** Whether a config the picker built can be saved: one type, or 2–4 for the multi widget. */
fun isValidTimerSelection(types: List<String>, multi: Boolean): Boolean =
    if (multi) types.size in TIMER_MULTI_MIN_TYPES..TIMER_MULTI_MAX_TYPES else types.size == 1

/** The picker's timer per type, kept for the [picked] types whose timer still exists. */
fun pickedTimerIds(chosen: Map<String, String>, picked: List<String>, timersByType: Map<String, List<TimerSpec>>): Map<String, String> =
    chosen.filter { (type, id) -> type in picked && timersByType[type].orEmpty().any { it.id == id } }

/** One of the user's timers, listed at the top of the widget picker. */
data class TimerPickerRow(val type: TimerTypeDisplay, val timer: TimerSpec)

/** Every timer of [types], in the order of the types and of their timers. */
fun timerPickerRows(types: List<TimerTypeDisplay>, timersByType: Map<String, List<TimerSpec>>): List<TimerPickerRow> =
    types.flatMap { type -> timersByType[type.name].orEmpty().map { TimerPickerRow(type, it) } }

data class TimerPick(val picked: List<String>, val timerIds: Map<String, String>)

/**
 * Tapping a timer row: picks its type with that timer. In the multi picker a second tap on the chosen timer drops
 * the type, and a type that is not picked yet is added only while there is room.
 */
fun pickTimerRow(picked: List<String>, timerIds: Map<String, String>, type: String, timerId: String, multi: Boolean): TimerPick =
    when {
        !multi -> TimerPick(listOf(type), timerIds + (type to timerId))
        type in picked && timerIds[type] == timerId -> TimerPick(picked - type, timerIds - type)
        type in picked -> TimerPick(picked, timerIds + (type to timerId))
        picked.size >= TIMER_MULTI_MAX_TYPES -> TimerPick(picked, timerIds)
        else -> TimerPick(picked + type, timerIds + (type to timerId))
    }

/** Tapping [type] in the multi picker: removes it when picked, else adds it last while there is room. */
fun toggleTimerPick(picked: List<String>, type: String, multi: Boolean): List<String> =
    when {
        !multi -> listOf(type)
        type in picked -> picked - type
        picked.size >= TIMER_MULTI_MAX_TYPES -> picked
        else -> picked + type
    }
