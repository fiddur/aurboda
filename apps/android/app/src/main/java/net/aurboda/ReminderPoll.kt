package net.aurboda

import java.time.Duration
import java.time.Instant
import java.time.format.DateTimeParseException

/** How long after a reminder's time the extra poll runs, so the server's five-minute tick has raised it. */
const val REMINDER_POLL_GRACE_SECONDS = 60L

/** One extra notification poll: when it runs, and the delay from now until then. */
data class ReminderPoll(val at: Instant, val delaySeconds: Long)

/**
 * The extra notification poll just after [nextDueAt] (`next_due_at` from `GET /reminders`), with a
 * delay from [now] that is never negative; null when there is no next reminder or the time cannot be
 * read. Null also when the extra poll already [scheduled] is still ahead and no later than the new
 * one: a poll between a reminder's time and the server tick that raises it already reads the next
 * day's time, and must not push that reminder's poll away.
 */
fun nextReminderPoll(nextDueAt: String?, scheduled: Instant?, now: Instant): ReminderPoll? {
    if (nextDueAt == null) return null
    val due = try {
        Instant.parse(nextDueAt)
    } catch (e: DateTimeParseException) {
        return null
    }
    val at = due.plusSeconds(REMINDER_POLL_GRACE_SECONDS)
    if (scheduled != null && scheduled.isAfter(now) && !scheduled.isAfter(at)) return null
    return ReminderPoll(at, maxOf(0L, Duration.between(now, at).seconds))
}
