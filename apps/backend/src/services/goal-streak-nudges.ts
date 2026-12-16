import type {
  GoalHistoryDay,
  GoalProgress,
  GoalStreak,
  GoalStreakEntry,
  GoalStreakReminders,
} from '@aurboda/api-spec'

import { formatMeasureValue } from './feed-exercises.ts'
import { toWidgetProgress } from './goals.ts'

export const STREAK_NUDGE_MIN_DAYS = 3
export const STREAK_MILESTONES = [7, 14, 30, 60, 100]
export const STREAK_SLOT_WINDOW_HOURS = 3

export type StreakSlot = 'morning' | 'last_call'

export const minutesOf = (time: string): number => {
  const [hours, minutes] = time.split(':').map(Number)
  return hours * 60 + minutes
}

/** The slot whose time passed less than STREAK_SLOT_WINDOW_HOURS ago today (local), the later one when both did. */
export const dueStreakSlot = (
  times: GoalStreakReminders,
  timezone: string,
  now: Date,
): { slot: StreakSlot; day: string } | null => {
  const local = Temporal.Instant.fromEpochMilliseconds(now.getTime()).toZonedDateTimeISO(timezone)
  const nowMinutes = local.hour * 60 + local.minute
  const passed = (time: string | null): number | null => {
    if (time === null) return null
    const since = nowMinutes - minutesOf(time)
    return since >= 0 && since < STREAK_SLOT_WINDOW_HOURS * 60 ? since : null
  }
  const due = (['morning', 'last_call'] as const).flatMap((slot) => {
    const since = passed(times[slot])
    return since === null ? [] : [{ since, slot }]
  })
  const latest = due.toSorted((a, b) => a.since - b.since).at(0)
  return latest === undefined ? null : { day: local.toPlainDate().toString(), slot: latest.slot }
}

export interface StreakMilestone {
  new_best: boolean
  /** The longest earlier run, when there was one. */
  previous_best?: number
}

export interface StreakNudgeGoal {
  progress: GoalProgress
  completed_days: number
  streak: GoalStreak
  best?: number
  /** A milestone reached yesterday, told in the nudge instead of a notification of its own. */
  milestone?: StreakMilestone
}

export const nudgeGoals = (
  progress: GoalProgress[],
  streaks: GoalStreakEntry[],
): Omit<StreakNudgeGoal, 'best' | 'milestone'>[] =>
  progress.flatMap((p) => {
    const entry = streaks.find((s) => s.id === p.id)
    if (!entry?.streak || entry.streak.state !== 'open') return []
    if (entry.completed_days < STREAK_NUDGE_MIN_DAYS) return []
    return [{ completed_days: entry.completed_days, progress: p, streak: entry.streak }]
  })

const thousands = (n: number): string => n.toLocaleString('en-US')

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

const article = (n: number): string => (n === 8 || n === 11 || n === 18 || (n >= 80 && n <= 89) ? 'an' : 'a')

/** What `amount` more of the goal reads as, rounded up so that doing it is enough. */
export const streakAmountText = (progress: GoalProgress, amount: number): string => {
  if (progress.goal_type === 'measure') {
    return `${formatMeasureValue(progress.measure, Math.ceil(amount))} more`
  }
  if (progress.goal_type === 'trend') return `${thousands(Math.ceil(amount))} more`
  switch (progress.unit) {
    case 'sec': {
      const minutes = Math.ceil(amount / 60)
      if (minutes < 60) return `${minutes} more ${minutes === 1 ? 'minute' : 'minutes'}`
      return `${Math.floor(minutes / 60)}h ${minutes % 60}m more`
    }
    case 'count':
      return `${thousands(Math.ceil(amount))} more${progress.metric === 'steps' ? ' steps' : ''}`
    case 'm':
      return `${(Math.ceil(amount / 100) / 10).toFixed(1)} km more`
    default:
      return `${thousands(Math.ceil(amount))} ${progress.unit} more`
  }
}

const labelOf = (progress: GoalProgress): string => toWidgetProgress(progress).title

const whatToday = (goal: StreakNudgeGoal): string =>
  goal.streak.needed_today !== undefined
    ? streakAmountText(goal.progress, goal.streak.needed_today)
    : 'back on target'

const capitalized = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

const goalLine = (goal: StreakNudgeGoal): string => {
  const label = labelOf(goal.progress)
  const today = `for day ${goal.streak.days}`
  if (goal.milestone === undefined) return `${label}: ${whatToday(goal)} ${today}`
  const best = goal.milestone.new_best ? ', a new best' : ''
  return `${label}: ${goal.completed_days} days in a row${best}. ${capitalized(whatToday(goal))} ${today}`
}

const inARow = (days: number): string => `On target ${plural(days, 'day')} in a row.`

const bestText = (best: number | undefined, days: number): string => {
  if (best === undefined) return ''
  if (best > days) return ` Best: ${best}.`
  if (best === days) return ` Today ties your best of ${best}.`
  return days === best + 1 ? ' Today makes it your longest.' : ''
}

export const streakNudgeText = (
  goals: StreakNudgeGoal[],
  slot: StreakSlot,
): { title: string; body?: string } => {
  if (goals.length === 1) {
    const [goal] = goals
    const { days } = goal.streak
    const label = labelOf(goal.progress)
    if (goal.milestone !== undefined) return milestoneNudgeText(goal, label, slot)
    if (slot === 'morning') {
      return {
        body: `${inARow(goal.completed_days)}${bestText(goal.best, days)}`,
        title: `${label}: ${whatToday(goal)} today for ${article(days)} ${days}-day streak`,
      }
    }
    return {
      body: inARow(goal.completed_days),
      title: `${label}: ${whatToday(goal)} before midnight for day ${days}`,
    }
  }
  return {
    body: goals.map(goalLine).join('\n'),
    title:
      slot === 'morning'
        ? `${goals.length} streaks to keep today`
        : `${goals.length} streaks still open today`,
  }
}

const milestoneNudgeText = (
  goal: StreakNudgeGoal,
  label: string,
  slot: StreakSlot,
): { title: string; body: string } => {
  const { days } = goal.streak
  const milestone = goal.milestone ?? { new_best: false }
  const { title } = streakMilestoneText(
    label,
    goal.completed_days,
    milestone.previous_best,
    milestone.new_best,
  )
  const when =
    slot === 'morning' ? `today for ${article(days)} ${days}-day streak` : `before midnight for day ${days}`
  const best =
    milestone.new_best && milestone.previous_best !== undefined
      ? ` Your previous best was ${milestone.previous_best}.`
      : bestText(goal.best, days)
  return { body: `${capitalized(whatToday(goal))} ${when}.${best}`, title }
}

export const streakMilestoneText = (
  label: string,
  days: number,
  previousBest: number | undefined,
  newBest: boolean,
): { title: string; body?: string } => {
  if (newBest) {
    return {
      title: `${label}: ${days} days on target in a row, a new best`,
      ...(previousBest !== undefined ? { body: `Your previous best was ${previousBest}.` } : {}),
    }
  }
  const title = `${label}: ${days} days on target in a row`
  if (previousBest === undefined) return { title }
  if (days + 1 === previousBest) return { body: `One more day ties your best of ${previousBest}.`, title }
  if (previousBest > days + 1) return { body: `Best: ${previousBest}.`, title }
  return { title }
}

/** Longest run of `met` among completed days before the current trailing run of `completedDays`. */
export const previousBestStreak = (days: GoalHistoryDay[], completedDays: number): number => {
  const completed = days.filter((d) => !d.partial)
  const earlier = completed.slice(0, Math.max(0, completed.length - completedDays))
  let best = 0
  let run = 0
  for (const d of earlier) {
    run = d.status === 'met' ? run + 1 : 0
    best = Math.max(best, run)
  }
  return best
}

export const streakNudgeDedupeKey = (day: string, slot: StreakSlot): string => `goal_streak:${day}:${slot}`

export const streakMilestoneDedupeKey = (goalId: string, day: string): string =>
  `goal_streak:milestone:${goalId}:${day}`
