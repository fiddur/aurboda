import { type GoalHistoryDay, type GoalStreakEntry, goalStreak } from '@aurboda/api-spec'

import { goalDaysAndUnit, goalFirstDay, streakDaysFrom } from './goal-history.ts'
import { getGoalsProgress } from './goals.ts'
import { getEffectiveGoals, getUserTimezone } from './settings.ts'

/**
 * The run of `met` among completed days counted back from the newest; `exhausted` when every
 * completed day is `met`, so the run may continue before the list starts.
 */
export const trailingMetDays = (days: GoalHistoryDay[]): { count: number; exhausted: boolean } => {
  const completed = days.filter((d) => !d.partial)
  let count = 0
  for (let i = completed.length - 1; i >= 0 && completed[i].status === 'met'; i--) count++
  return { count, exhausted: count === completed.length }
}

/**
 * Finished on-target days in a row ending yesterday, fetching a longer history only while the
 * run reaches the start of the shorter one.
 */
export const completedStreakDays = async (
  fetchDays: (lookbackDays: number) => Promise<GoalHistoryDay[]>,
  lookbacks: number[] = [7, 30, 120, 730],
): Promise<number> => {
  let count = 0
  for (const [i, lookback] of lookbacks.entries()) {
    const days = await fetchDays(lookback)
    const run = trailingMetDays(days)
    count = run.count
    const completedLength = days.filter((d) => !d.partial).length
    if (!run.exhausted || completedLength < lookback || i === lookbacks.length - 1) return count
  }
  return count
}

export const getGoalStreaks = async (user: string): Promise<GoalStreakEntry[]> => {
  const [goals, tz] = await Promise.all([getEffectiveGoals(user), getUserTimezone(user)])
  if (goals.length === 0) return []
  const today = new Date()

  const [progress, completed] = await Promise.all([
    getGoalsProgress(user),
    Promise.all(
      goals.map(async (goal) => {
        const firstDay = await goalFirstDay(user, goal, tz)
        if (firstDay === null) return 0
        return completedStreakDays((lookback_days) =>
          goalDaysAndUnit(user, goal, { bucket: 'day', lookback_days }, today, tz).then((r) =>
            streakDaysFrom(r.days, firstDay),
          ),
        )
      }),
    ),
  ])

  return goals.map((goal, i) => {
    const completed_days = completed[i]
    const goalProgress = progress.find((p) => p.id === goal.id)
    const streak = goalProgress ? goalStreak(goalProgress, completed_days) : undefined
    return { completed_days, id: goal.id, ...(streak ? { streak } : {}) }
  })
}
