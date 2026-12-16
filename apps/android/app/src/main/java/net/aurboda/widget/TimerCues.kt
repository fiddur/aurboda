package net.aurboda.widget

import kotlinx.serialization.Serializable
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min

/**
 * The fields of the api-spec `Timer` the app plays. Not the generated model: its sound is an enum, so a sound added
 * on the server would fail to decode the whole activity types list, and its nested types are named after the
 * generator's input/output split.
 */
@Serializable
data class TimerSpec(
    val id: String,
    val at_length: String = TIMER_AT_LENGTH_STOP,
    val bells: List<TimerBellSpec> = emptyList(),
    val count_in_s: Int = 0,
    val count_in_ticks: Boolean = false,
    val end_sound: TimerSoundSpec? = null,
    val length_s: Int? = null,
    val name: String? = null,
    val start_sound: TimerSoundSpec? = null,
    val vibrate: Boolean = false,
) {
    /** At the length the activity is stopped and logged (a stop timer with a length). */
    val stopsAtLength: Boolean get() = at_length == TIMER_AT_LENGTH_STOP && length_s != null
}

@Serializable
data class TimerBellSpec(
    val sound: TimerSoundSpec,
    val at_s: Int? = null,
    val every_s: Int? = null,
)

@Serializable
data class TimerSoundSpec(val sound: String, val strikes: Int = 1)

const val TIMER_AT_LENGTH_STOP = "stop"
const val TIMER_AT_LENGTH_KEEP_GOING = "keep_going"

/** The count-in tick, which is not one of the timer sounds. */
const val TIMER_TICK_SOUND = "tick"

/** The timer sounds the app ships, as the web's `timerSounds`, and the tick. */
val TIMER_SOUND_FILES: List<String> = listOf("bell", "gong", "bowl", "chime", "wood", "beep", TIMER_TICK_SOUND)

/** Seconds between the strikes of one sound: long rings get room to decay. As `TIMER_STRIKE_GAP_S`. */
val TIMER_STRIKE_GAP_S: Map<String, Double> =
    mapOf("beep" to 0.3, "bell" to 1.4, "bowl" to 2.6, "chime" to 1.1, "gong" to 2.4, TIMER_TICK_SOUND to 0.0, "wood" to 0.3)

const val TIMER_DEFAULT_HORIZON_S = 4 * 3600

private const val TICK_COUNT = 3

enum class TimerCueKind(val order: Int) { Tick(0), Start(1), Bell(2), End(3) }

/** One strike: [at_s] is seconds from the start sound (negative in the count-in), [strike] counts from 1. */
data class TimerCue(val at_s: Double, val kind: TimerCueKind, val sound: String, val strike: Int)

private fun strikesOf(at: Double, kind: TimerCueKind, sound: TimerSoundSpec): List<TimerCue> =
    (0 until sound.strikes).map { i -> TimerCue(at + i * (TIMER_STRIKE_GAP_S[sound.sound] ?: 0.0), kind, sound.sound, i + 1) }

/** The times a bell rings, below [limit] (the length, or the horizon plus one when open-ended). */
private fun bellTimes(bell: TimerBellSpec, limit: Int): List<Int> {
    bell.at_s?.let { return if (it < limit) listOf(it) else emptyList() }
    val every = bell.every_s ?: return emptyList()
    if (every <= 0) return emptyList()
    val count = max(0, ceil(limit.toDouble() / every).toInt() - 1)
    return (1..count).map { it * every }
}

/**
 * Every strike [timer] plays, sorted by time: count-in ticks (the last three seconds, when on), the start sound at 0,
 * the bells strictly before the length and the end sound at the length. An open-ended timer's bells run up to
 * [horizonS]. The port of api-spec's `timerCues`.
 */
fun timerCues(timer: TimerSpec, horizonS: Int = TIMER_DEFAULT_HORIZON_S): List<TimerCue> {
    val ticks =
        if (timer.count_in_ticks) {
            (0 until min(TICK_COUNT, timer.count_in_s)).map { i -> TimerCue(-(i + 1).toDouble(), TimerCueKind.Tick, TIMER_TICK_SOUND, 1) }
        } else {
            emptyList()
        }
    val limit = timer.length_s ?: (horizonS + 1)
    val bells = timer.bells.flatMap { bell -> bellTimes(bell, limit).flatMap { strikesOf(it.toDouble(), TimerCueKind.Bell, bell.sound) } }
    val start = timer.start_sound?.let { strikesOf(0.0, TimerCueKind.Start, it) } ?: emptyList()
    val length = timer.length_s
    val end = if (timer.end_sound != null && length != null) strikesOf(length.toDouble(), TimerCueKind.End, timer.end_sound) else emptyList()
    return (ticks + start + bells + end).sortedWith(compareBy<TimerCue> { it.at_s }.thenBy { it.kind.order }.thenBy { it.strike })
}

/** The next bell or end of [timer] after [elapsedS], or null when none is left. The port of `timerNextCue`. */
fun timerNextCue(timer: TimerSpec, elapsedS: Double): Pair<Int, TimerCueKind>? {
    val length = timer.length_s
    val limit = length?.toDouble() ?: Double.POSITIVE_INFINITY
    val nextBell =
        timer.bells
            .mapNotNull { bell ->
                val at = bell.at_s
                val every = bell.every_s
                val next =
                    when {
                        at != null -> if (at > elapsedS) at else null
                        every != null && every > 0 -> (floor(elapsedS / every).toInt() + 1) * every
                        else -> null
                    }
                next?.takeIf { it < limit }
            }.minOrNull()
    val end = length?.takeIf { it > elapsedS }
    return when {
        nextBell != null && (end == null || nextBell < end) -> nextBell to TimerCueKind.Bell
        end != null -> end to TimerCueKind.End
        else -> null
    }
}

/** Where a run stands. The port of api-spec's `TimerPhase`. */
sealed interface TimerPhase {
    data class CountIn(val remainingS: Double) : TimerPhase

    data class Running(val elapsedS: Double, val lengthS: Int?, val next: Pair<Int, TimerCueKind>?) : TimerPhase

    data class Over(val elapsedS: Double, val overS: Double) : TimerPhase
}

/**
 * Where a run of [timer] stands at [nowMillis], the start sound being at [startSoundMillis]. The port of
 * `timerPhase`, with the start sound's time always known (the widget stores it when the count-in starts).
 */
fun timerPhase(timer: TimerSpec, startSoundMillis: Long, nowMillis: Long): TimerPhase {
    val elapsed = (nowMillis - startSoundMillis) / 1000.0
    if (elapsed < 0) return TimerPhase.CountIn(-elapsed)
    val length = timer.length_s
    if (length != null && elapsed >= length) return TimerPhase.Over(elapsed, elapsed - length)
    return TimerPhase.Running(elapsed, length, timerNextCue(timer, elapsed))
}

/** "12 min", "1 h 30 min", "45 s", "2 min 30 s". The port of `formatTimerLength`. */
fun formatTimerLength(seconds: Int): String {
    val h = seconds / 3600
    val m = (seconds % 3600) / 60
    val s = seconds % 60
    return listOfNotNull(
        if (h > 0) "$h h" else null,
        if (m > 0) "$m min" else null,
        if (s > 0 || seconds == 0) "$s s" else null,
    ).joinToString(" ")
}

private fun bellSummary(bell: TimerBellSpec): String =
    if (bell.every_s != null) "${bell.sound.sound} every ${formatTimerLength(bell.every_s)}" else "${bell.sound.sound} at ${formatTimerLength(bell.at_s ?: 0)}"

/** The timer's label: its name when set, else e.g. "12 min · gong every 2 min". The port of `timerSummary`. */
fun timerSummary(timer: TimerSpec): String {
    timer.name?.trim()?.takeIf { it.isNotEmpty() }?.let { return it }
    val length = timer.length_s?.let(::formatTimerLength) ?: "Open-ended"
    val first = timer.bells.firstOrNull()
    val rest = timer.bells.size - 1
    val bells = if (first != null) listOfNotNull(bellSummary(first), if (rest > 0) "+$rest more" else null) else emptyList()
    val keepGoing = if (timer.length_s != null && timer.at_length == TIMER_AT_LENGTH_KEEP_GOING) listOf("keeps counting") else emptyList()
    return (listOf(length) + bells + keepGoing).joinToString(" · ")
}

/** "4:12", "1:02:03": as the web's `formatClock`. */
fun formatTimerClock(seconds: Double): String {
    val total = max(0L, floor(seconds).toLong())
    val h = total / 3600
    val m = (total % 3600) / 60
    val s = (total % 60).toString().padStart(2, '0')
    return if (h > 0) "$h:${m.toString().padStart(2, '0')}:$s" else "$m:$s"
}
