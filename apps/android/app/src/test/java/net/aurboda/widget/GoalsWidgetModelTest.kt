package net.aurboda.widget

import net.aurboda.WidgetGoalProgress
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class GoalsWidgetModelTest {
    private fun zone(
        losingTomorrow: Double = 540.0,
        streakDays: Int? = null,
        streakState: String? = null,
        streakNeededToday: Double? = null,
        unit: String = "sec",
        min: Double? = 6480.0,
        max: Double? = null,
    ) = WidgetGoalProgress(
        id = "a0000003-0000-4000-8000-000000000003",
        title = "Zone 2",
        current = 4500.0,
        min = min,
        max = max,
        losingTomorrow = losingTomorrow,
        unit = unit,
        streakDays = streakDays,
        streakState = streakState,
        streakNeededToday = streakNeededToday,
    )

    @Test
    fun `a max goal at zero is kept with no minimum or a minimum of zero`() {
        assertTrue(isGoalKeptAtZero(min = null, max = 2.0, current = 0.0))
        assertTrue(isGoalKeptAtZero(min = 0.0, max = 2.0, current = 0.0))
    }

    @Test
    fun `a value above zero or a minimum above zero or no maximum is not`() {
        assertFalse(isGoalKeptAtZero(min = null, max = 2.0, current = 1.0))
        assertFalse(isGoalKeptAtZero(min = 1.0, max = 2.0, current = 0.0))
        assertFalse(isGoalKeptAtZero(min = 1.0, max = null, current = 0.0))
    }

    @Test
    fun `no streak keeps the tomorrow hint`() {
        assertEquals(GoalHint(streak = null, tone = null, losing = "(-9 min tomorrow)"), goalHint(zone()))
    }

    @Test
    fun `no streak and nothing lost tomorrow is empty`() {
        assertEquals(GoalHint(streak = null, tone = null, losing = ""), goalHint(zone(losingTomorrow = 0.0)))
    }

    @Test
    fun `an open streak with an amount says how much for which day and drops the tomorrow hint`() {
        assertEquals(
            GoalHint(streak = "33 min for day 11", tone = StreakTone.OPEN, losing = ""),
            goalHint(zone(streakDays = 11, streakState = "open", streakNeededToday = 1980.0)),
        )
    }

    @Test
    fun `an open streak without an amount says today`() {
        assertEquals(
            GoalHint(streak = "today for day 12", tone = StreakTone.OPEN, losing = ""),
            goalHint(zone(streakDays = 12, streakState = "open")),
        )
    }

    @Test
    fun `a locked streak shows its day then the tomorrow hint`() {
        assertEquals(
            GoalHint(streak = "day 11", tone = StreakTone.ON_TARGET, losing = "(-9 min tomorrow)"),
            goalHint(zone(streakDays = 11, streakState = "locked")),
        )
        assertEquals(
            GoalHint(streak = "day 11", tone = StreakTone.ON_TARGET, losing = ""),
            goalHint(zone(losingTomorrow = 0.0, streakDays = 11, streakState = "locked")),
        )
    }

    @Test
    fun `an on-target streak shows its day`() {
        assertEquals(
            GoalHint(streak = "day 82", tone = StreakTone.ON_TARGET, losing = "(-9 min tomorrow)"),
            goalHint(zone(streakDays = 82, streakState = "on_target")),
        )
    }

    @Test
    fun `an unknown state or no days shows no streak`() {
        assertEquals(
            GoalHint(streak = null, tone = null, losing = "(-9 min tomorrow)"),
            goalHint(zone(streakDays = 5, streakState = "frozen")),
        )
        assertEquals(
            GoalHint(streak = null, tone = null, losing = "(-9 min tomorrow)"),
            goalHint(zone(streakState = "open", streakNeededToday = 60.0)),
        )
    }

    @Test
    fun `the amount needed rounds up so that doing it is enough`() {
        assertEquals("33 min", formatNeededAmount(1926.0, "sec"))
        assertEquals("1 h 1 min", formatNeededAmount(3601.0, "sec"))
        assertEquals("4142", formatNeededAmount(4141.2, "count"))
        assertEquals("3 km", formatNeededAmount(2001.0, "m"))
        assertEquals("9001 kg", formatNeededAmount(9000.5, "kg"))
    }

    @Test
    fun `an open count streak names the rounded-up amount`() {
        assertEquals(
            "4142 for day 3",
            goalHint(zone(unit = "count", streakDays = 3, streakState = "open", streakNeededToday = 4141.2)).streak,
        )
    }
}
