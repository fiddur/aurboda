package net.aurboda

import java.time.Duration
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class ReminderPollTest {

    private val now = Instant.parse("2026-11-18T19:00:00Z")

    @Test
    fun `polls a minute after the next reminder`() {
        assertEquals(
            ReminderPoll(Instant.parse("2026-11-18T19:31:00Z"), 30 * 60L + 60L),
            nextReminderPoll("2026-11-18T19:30:00.000Z", null, now),
        )
    }

    @Test
    fun `a reminder due now or just past polls within the minute, never with a negative delay`() {
        assertEquals(60L, nextReminderPoll("2026-11-18T19:00:00Z", null, now)?.delaySeconds)
        assertEquals(0L, nextReminderPoll("2026-11-18T18:50:00Z", null, now)?.delaySeconds)
    }

    @Test
    fun `no next reminder or an unreadable time schedules nothing`() {
        assertNull(nextReminderPoll(null, null, now))
        assertNull(nextReminderPoll("tonight", null, now))
    }

    @Test
    fun `a poll before the tick raised today's reminder keeps today's extra poll`() {
        assertNull(
            nextReminderPoll(
                "2026-11-19T19:00:00Z",
                Instant.parse("2026-11-18T19:01:00Z"),
                Instant.parse("2026-11-18T19:00:30Z"),
            ),
        )
    }

    @Test
    fun `an earlier next reminder replaces a later extra poll`() {
        assertEquals(
            Instant.parse("2026-11-18T19:31:00Z"),
            nextReminderPoll("2026-11-18T19:30:00Z", Instant.parse("2026-11-18T20:01:00Z"), now)?.at,
        )
    }

    @Test
    fun `an extra poll already past is replaced by the next one`() {
        val tomorrow = Instant.parse("2026-11-19T19:00:00Z")
        assertEquals(
            ReminderPoll(tomorrow.plusSeconds(60), Duration.between(now, tomorrow).seconds + 60L),
            nextReminderPoll(tomorrow.toString(), Instant.parse("2026-11-18T18:01:00Z"), now),
        )
    }

    @Test
    fun `no next reminder leaves a pending extra poll alone`() {
        assertNull(nextReminderPoll(null, Instant.parse("2026-11-18T19:01:00Z"), now))
    }
}
