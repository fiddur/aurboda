package net.aurboda.widget

import kotlinx.serialization.Serializable
import net.aurboda.appJson
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToLong

/** The longest a run plays and holds the CPU, as the web's open-ended horizon. */
const val TIMER_SOUND_MAX_MILLIS = TIMER_DEFAULT_HORIZON_S * 1000L

/** A cue this late is skipped rather than played, as on the web. */
const val TIMER_CUE_LATE_MILLIS = 250L

/** How long the player keeps going after its last cue, so the sound rings out. */
const val TIMER_RING_OUT_MILLIS = 8_000L

private const val WAKE_LOCK_SLACK_MILLIS = 60_000L

/**
 * One run the native player plays. [run_id] is the widget record's id, or the embedded page's run id; [start_millis]
 * is the start sound and [count_in_from_millis] when the count-in began. [record_id] is the widget record the player
 * stops at a stop timer's length; [activity_id] is an embedded page's activity, which it stops on the server then.
 */
@Serializable
data class TimerSoundRun(
    val run_id: String,
    val timer: TimerSpec,
    val count_in_from_millis: Long,
    val start_millis: Long,
    val activity_type: String? = null,
    val record_id: String? = null,
    val activity_id: String? = null,
)

/** A cue of a run at its wall-clock time. */
data class TimedCue(val atMillis: Long, val cue: TimerCue)

/** The cues of [run] still to play at [now] (one up to [TIMER_CUE_LATE_MILLIS] late still plays), in order. */
fun timerRunCues(run: TimerSoundRun, now: Long): List<TimedCue> =
    timerCues(run.timer)
        .map { TimedCue(run.start_millis + (it.at_s * 1000).roundToLong(), it) }
        .filter { it.atMillis >= now - TIMER_CUE_LATE_MILLIS }

/** When a stop timer's run ends on the server: start + length; null for a timer that keeps going. */
fun timerRunLengthEnd(run: TimerSoundRun): Long? = run.timer.length_s?.takeIf { run.timer.stopsAtLength }?.let { run.start_millis + it * 1000L }

/**
 * When the player stops by itself: a stop timer after its length and its last cue have rung out; a timer that keeps
 * going (or has no length) only when stopped, so at the cap, [TIMER_SOUND_MAX_MILLIS] after its start sound.
 */
fun timerRunEnd(run: TimerSoundRun): Long {
    val cap = run.start_millis + TIMER_SOUND_MAX_MILLIS
    val lengthEnd = timerRunLengthEnd(run) ?: return cap
    val lastCue = timerCues(run.timer).lastOrNull()?.let { run.start_millis + (it.at_s * 1000).roundToLong() } ?: lengthEnd
    return min(cap, max(lengthEnd, lastCue) + TIMER_RING_OUT_MILLIS)
}

/**
 * When the player of a run that keeps going (or has no length) lets go of the CPU: once its last cue has rung out,
 * though the run itself goes on until stopped. Null for a stop timer, whose player ends then ([timerRunEnd]).
 */
fun timerRunWakeLockReleaseAt(run: TimerSoundRun): Long? {
    if (timerRunLengthEnd(run) != null) return null
    val lastCue = timerCues(run.timer).lastOrNull()?.let { run.start_millis + (it.at_s * 1000).roundToLong() } ?: run.start_millis
    return min(run.start_millis + TIMER_SOUND_MAX_MILLIS, lastCue + TIMER_RING_OUT_MILLIS)
}

/** How long the run's wake lock is held from [now]: until it ends and a minute more, at most [TIMER_SOUND_MAX_MILLIS]. */
fun timerRunWakeLockMillis(run: TimerSoundRun, now: Long): Long =
    (timerRunEnd(run) - now + WAKE_LOCK_SLACK_MILLIS).coerceIn(WAKE_LOCK_SLACK_MILLIS, TIMER_SOUND_MAX_MILLIS)

/** The sound files a run needs, among those the app ships. */
fun timerRunSounds(run: TimerSoundRun): Set<String> = timerCues(run.timer).map { it.sound }.filter { it in TIMER_SOUND_FILES }.toSet()

/** Whether the cue buzzes: the first strike of each sound, never a tick, when the timer vibrates. */
fun timerCueVibrates(timer: TimerSpec, cue: TimerCue): Boolean = timer.vibrate && cue.kind != TimerCueKind.Tick && cue.strike == 1

/**
 * Whether the widget run the player plays has ended under it: its record stopped, discarded or gone. A run of an
 * embedded page has no record and is ended by the page.
 */
fun timerSoundRunEnded(run: TimerSoundRun?, records: List<TimerRecord>): Boolean {
    val recordId = run?.record_id ?: return false
    return records.none { it.id == recordId && it.isRunning }
}

/** The run of the widget [record] with [timer]: its sounds and its stop at the length. */
fun timerSoundRunOf(record: TimerRecord, timer: TimerSpec): TimerSoundRun =
    TimerSoundRun(
        run_id = record.id,
        timer = timer,
        count_in_from_millis = record.count_in_from_millis ?: record.start_millis,
        start_millis = record.start_millis,
        activity_type = record.activity_type,
        record_id = record.id,
    )

/** What the embedded web page asks the player for through `AurbodaTimer.play(json)`. */
@Serializable
private data class TimerPlayRequest(
    val run_id: String,
    val timer: TimerSpec,
    val count_in_from_ms: Long,
    val start_sound_at_ms: Long,
    val activity_type: String? = null,
)

/** The run in a page's `play` JSON, or null when it is not one. */
fun parseTimerPlayRequest(json: String): TimerSoundRun? =
    runCatching { appJson.decodeFromString(TimerPlayRequest.serializer(), json) }
        .getOrNull()
        ?.takeIf { it.run_id.isNotBlank() }
        ?.let { TimerSoundRun(it.run_id, it.timer, it.count_in_from_ms, it.start_sound_at_ms, it.activity_type) }

private val SOUND_LABELS = mapOf("bowl" to "singing bowl", "wood" to "wood block")

private fun soundLabel(sound: String): String = SOUND_LABELS[sound] ?: sound

private fun bellSoundAt(timer: TimerSpec, atS: Int): String? =
    timer.bells.firstOrNull { bell ->
        val every = bell.every_s
        if (every != null && every > 0) atS % every == 0 else bell.at_s == atS
    }?.sound?.sound

/**
 * The player's notification: [title] and [text], and the chronometer, which counts down to [chronometerMillis] in
 * the count-in ([countDown]) and up from it afterwards.
 */
data class TimerSoundNotice(
    val title: String,
    val text: String,
    val chronometerMillis: Long,
    val countDown: Boolean,
    val countingIn: Boolean,
)

/**
 * What the notification says at [now]: "Get ready" in the count-in; then the type "of 12:00" and the next bell or end
 * by its place on the chronometer ("Next gong at 4:00", "Ends at 12:00"); past the length of a timer that keeps
 * going, "Keeps counting until you stop".
 */
fun timerSoundNotice(run: TimerSoundRun, typeName: String, now: Long): TimerSoundNotice {
    val timer = run.timer
    val name = typeName.ifBlank { "Timer" }
    return when (val phase = timerPhase(timer, run.start_millis, now)) {
        is TimerPhase.CountIn -> TimerSoundNotice(GET_READY_TEXT, "$name starts at the sound", run.start_millis, countDown = true, countingIn = true)
        is TimerPhase.Running -> {
            val title = listOfNotNull(name, phase.lengthS?.let { "of ${formatTimerClock(it.toDouble())}" }).joinToString(" ")
            val next = phase.next
            val text =
                when {
                    next == null -> "Until you stop"
                    next.second == TimerCueKind.End ->
                        if (timer.stopsAtLength) "Ends at ${formatTimerClock(next.first.toDouble())}" else "Length reached at ${formatTimerClock(next.first.toDouble())}"
                    else -> "Next ${bellSoundAt(timer, next.first)?.let(::soundLabel) ?: "bell"} at ${formatTimerClock(next.first.toDouble())}"
                }
            TimerSoundNotice(title, text, run.start_millis, countDown = false, countingIn = false)
        }
        is TimerPhase.Over -> {
            val title = listOfNotNull(name, timer.length_s?.let { "of ${formatTimerClock(it.toDouble())}" }).joinToString(" ")
            val text = if (timer.stopsAtLength) "Stopped at the length" else "Keeps counting until you stop"
            TimerSoundNotice(title, text, run.start_millis, countDown = false, countingIn = false)
        }
    }
}
