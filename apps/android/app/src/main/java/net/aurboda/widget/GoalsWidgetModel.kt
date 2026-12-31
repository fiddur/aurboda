package net.aurboda.widget

import net.aurboda.WidgetGoalProgress
import net.aurboda.formatZoneTime
import kotlin.math.ceil
import kotlin.math.roundToInt

// The web's GoalProgressBar blends the same two colours; keep them in step.
internal const val COLOR_BELOW_MIN_FAR = 0xFFF97316.toInt()
internal const val COLOR_BELOW_MIN_NEAR = 0xFFEAB308.toInt()
internal const val COLOR_MET = 0xFF4CAF50.toInt()
internal const val COLOR_OVER_MAX = 0xFFF44336.toInt()

private fun blendColors(from: Int, to: Int, ratio: Double): Int =
    listOf(24, 16, 8, 0).fold(0) { color, shift ->
        val start = (from ushr shift) and 0xFF
        val end = (to ushr shift) and 0xFF
        color or ((start + (end - start) * ratio).roundToInt() shl shift)
    }

fun goalProgressColor(min: Double?, max: Double?, current: Double): Int =
    when {
        max != null && current > max -> COLOR_OVER_MAX
        min != null && current < min ->
            blendColors(
                COLOR_BELOW_MIN_FAR,
                COLOR_BELOW_MIN_NEAR,
                if (min > 0) (current / min).coerceIn(0.0, 1.0) else 0.5,
            )
        else -> COLOR_MET
    }

/** A max goal (no minimum above 0) whose value is still 0: kept, though its bar is empty. */
fun isGoalKeptAtZero(min: Double?, max: Double?, current: Double): Boolean =
    max != null && (min == null || min == 0.0) && current == 0.0

fun formatGoalValue(value: Double, unit: String): String =
    when (unit) {
        "sec", "seconds" -> formatZoneTime(value)
        "count" -> value.toLong().toString()
        "m" -> "${(value / 1000).toInt()} km"
        else -> {
            // Show decimals for small values (trend goals like "0.7 per month")
            val formatted = if (value < 100 && value != value.toLong().toDouble()) {
                "%.1f".format(value)
            } else {
                value.toLong().toString()
            }
            "$formatted $unit"
        }
    }

/** How much more today needs, rounded up so that doing what it says is enough. */
fun formatNeededAmount(value: Double, unit: String): String =
    when (unit) {
        "sec", "seconds" -> formatZoneTime(ceil(value / 60) * 60)
        "count" -> ceil(value).toLong().toString()
        "m" -> "${ceil(value / 1000).toLong()} km"
        else -> "${ceil(value).toLong()} $unit"
    }

enum class StreakTone { OPEN, ON_TARGET }

/** The row's middle hint: an optional streak part, and the grey "lost tomorrow" part. */
data class GoalHint(val streak: String?, val tone: StreakTone?, val losing: String)

private val NO_HINT = GoalHint(streak = null, tone = null, losing = "")

/** Both parts are about the day the goals were loaded: nothing unless that [isToday]. */
fun goalHint(goal: WidgetGoalProgress, isToday: Boolean = true): GoalHint {
    if (!isToday) return NO_HINT
    val losing =
        if (goal.losingTomorrow > 0) "(-${formatGoalValue(goal.losingTomorrow, goal.unit)} tomorrow)" else ""
    val days = goal.streakDays ?: return GoalHint(streak = null, tone = null, losing = losing)
    return when (goal.streakState) {
        "open" -> {
            val needed = goal.streakNeededToday
            val amount = if (needed != null && needed > 0) formatNeededAmount(needed, goal.unit) else "today"
            GoalHint(streak = "$amount for day $days", tone = StreakTone.OPEN, losing = "")
        }
        "locked", "on_target" -> GoalHint(streak = "day $days", tone = StreakTone.ON_TARGET, losing = losing)
        else -> GoalHint(streak = null, tone = null, losing = losing)
    }
}
