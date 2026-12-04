import {
  type GoalHistoryDay,
  type GoalProgress,
  type GoalStreakEntry,
  goalStreak,
  type WidgetGoalProgress,
} from '@aurboda/api-spec'

import { goalDaysAndUnit, goalFirstDay, streakDaysFrom } from './goal-history.ts'
import { getGoalsContext, type GoalsContext, goalsProgressIn, toWidgetProgress } from './goals.ts'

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

/** Each goal's finished on-target days in a row ending yesterday, by goal id, in goal order. */
const goalCompletedDays = async (
  user: string,
  { goals, now, tz }: GoalsContext,
): Promise<Map<string, number>> => {
  const completed = await Promise.all(
    goals.map(async (goal) => {
      const firstDay = await goalFirstDay(user, goal, tz)
      if (firstDay === null) return 0
      return completedStreakDays((lookback_days) =>
        goalDaysAndUnit(user, goal, { bucket: 'day', lookback_days }, now, tz).then((r) =>
          streakDaysFrom(r.days, firstDay),
        ),
      )
    }),
  )
  return new Map(goals.map((goal, i) => [goal.id, completed[i]]))
}

export const goalStreakEntries = (
  progress: GoalProgress[],
  completed: Map<string, number>,
): GoalStreakEntry[] =>
  [...completed].map(([id, completed_days]) => {
    const goalProgress = progress.find((p) => p.id === id)
    const streak = goalProgress ? goalStreak(goalProgress, completed_days) : undefined
    return { completed_days, id, ...(streak ? { streak } : {}) }
  })

export const getGoalsProgressWithStreaks = async (
  user: string,
  now: Date = new Date(),
): Promise<{ progress: GoalProgress[]; streaks: GoalStreakEntry[] }> => {
  const context = await getGoalsContext(user, now)
  const [progress, completed] = await Promise.all([
    goalsProgressIn(user, context),
    goalCompletedDays(user, context),
  ])
  return { progress, streaks: goalStreakEntries(progress, completed) }
}

export const getGoalStreaks = async (user: string, now: Date = new Date()): Promise<GoalStreakEntry[]> =>
  (await getGoalsProgressWithStreaks(user, now)).streaks

/**
 * The widget rows from goal progress and the streak walk. A failed walk leaves the rows without
 * streak fields rather than failing the widget.
 */
export const widgetGoalsProgress = async (
  progress: Promise<GoalProgress[]>,
  completed: Promise<Map<string, number>>,
): Promise<WidgetGoalProgress[]> => {
  const [goals, completedDays] = await Promise.all([
    progress,
    completed.catch((error: unknown) => {
      console.warn('Goal streaks for the widget failed; showing progress without them', error)
      return undefined
    }),
  ])
  if (!completedDays) return goals.map((p) => toWidgetProgress(p))
  const streaks = new Map(goalStreakEntries(goals, completedDays).map((entry) => [entry.id, entry.streak]))
  return goals.map((p) => toWidgetProgress(p, streaks.get(p.id)))
}

export const getWidgetGoalsProgress = async (user: string): Promise<WidgetGoalProgress[]> => {
  const context = await getGoalsContext(user)
  return widgetGoalsProgress(goalsProgressIn(user, context), goalCompletedDays(user, context))
}
