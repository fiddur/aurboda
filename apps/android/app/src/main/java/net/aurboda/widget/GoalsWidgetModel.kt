package net.aurboda.widget

import net.aurboda.WidgetGoalProgress
import net.aurboda.formatZoneTime
import kotlin.math.ceil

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

fun goalHint(goal: WidgetGoalProgress): GoalHint {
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
