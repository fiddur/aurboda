import {
  defaultGoalStreakReminders,
  type GoalHistoryDay,
  type GoalProgress,
  type GoalStreakEntry,
  type GoalStreakReminders,
  goalStreak,
} from '@aurboda/api-spec'

import type { GoalRangeStateRecord, NotificationRecord } from '../db/types.ts'

import {
  getNotificationPreference,
  listGoalRangeStates,
  listUnreadNotificationsByType,
  saveGoalRangeStates,
} from '../db/index.ts'
import { shiftDayKey } from './day-keys.ts'
import { goalDaysAndUnit, goalFirstDay, streakDaysFrom } from './goal-history.ts'
import {
  goalOutOfRangeDedupeKey,
  goalOutOfRangeText,
  goalRangeStep,
  goalRangeWindowDay,
  isOverMax,
  outOfRangeData,
} from './goal-out-of-range.ts'
import {
  dueStreakSlot,
  nudgeGoals,
  previousBestStreak,
  STREAK_MILESTONES,
  STREAK_NUDGE_MIN_DAYS,
  type StreakMilestone,
  type StreakNudgeGoal,
  type StreakSlot,
  streakMilestoneDedupeKey,
  streakMilestoneText,
  streakNudgeDedupeKey,
  streakNudgeText,
} from './goal-streak-nudges.ts'
import { getGoalsProgressWithStreaks } from './goal-streaks.ts'
import { getGoalsProgress, toWidgetProgress } from './goals.ts'
import { type Notifier, notifier } from './notifications.ts'
import { getEffectiveGoals, getSettings, getUserTimezone } from './settings.ts'

const PROGRESS_MAX_AGE_MS = 15 * 60 * 1000
const HISTORY_LOOKBACK_DAYS = 730

export interface GoalStreakNotificationDeps {
  now: () => Date
  getTimes: (user: string) => Promise<GoalStreakReminders>
  getTimezone: (user: string) => Promise<string>
  isEnabled: (user: string) => Promise<boolean>
  getStreaks: (user: string) => Promise<{ progress: GoalProgress[]; streaks: GoalStreakEntry[] }>
  getProgress: (user: string) => Promise<GoalProgress[]>
  getHistoryDays: (user: string, goalId: string) => Promise<GoalHistoryDay[]>
  listUnread: (user: string) => Promise<NotificationRecord[]>
  raise: Notifier['raise']
  revise: Notifier['revise']
  /** user -> `${day}:${slot}` last handled; in memory, since every raise has a dedupe key. */
  handledSlots: Map<string, string>
  /** user -> the progress last read and when; shared by the nudge settling and the range check. */
  progressCache: Map<string, { at: number; progress: GoalProgress[] }>
  /** user -> the `at` of the cached progress the range check last evaluated. */
  rangeCheckedAt: Map<string, number>
  isRangeEnabled: (user: string) => Promise<boolean>
  listUnreadRange: (user: string) => Promise<NotificationRecord[]>
  getRangeStates: (user: string) => Promise<GoalRangeStateRecord[]>
  saveRangeStates: (user: string, save: GoalRangeStateRecord[], drop: string[]) => Promise<void>
  /**
   * `${user}:${goalId}` -> the longest run before the current one, which starts on `runStart`;
   * the earlier runs cannot change while that run goes on.
   */
  bestStreaks: Map<string, { best: number; runStart: string }>
}

interface NudgeData {
  kind: 'nudge'
  day: string
  slot: StreakSlot
  goals: { id: string; completed_days: number }[]
}

const nudgeData = (row: NotificationRecord): NudgeData | null => {
  const data = row.data as Partial<NudgeData> | null
  if (data?.kind !== 'nudge' || typeof data.day !== 'string' || !Array.isArray(data.goals)) return null
  return data as NudgeData
}

const readProgress = async (
  deps: GoalStreakNotificationDeps,
  user: string,
): Promise<{ at: number; progress: GoalProgress[] }> => {
  const nowMs = deps.now().getTime()
  const cached = deps.progressCache.get(user)
  if (cached !== undefined && nowMs - cached.at < PROGRESS_MAX_AGE_MS) return cached
  const fresh = { at: nowMs, progress: await deps.getProgress(user) }
  deps.progressCache.set(user, fresh)
  return fresh
}

const markRead = async (deps: GoalStreakNotificationDeps, user: string, dedupeKey: string | null) => {
  if (dedupeKey !== null) await deps.revise(user, dedupeKey, { mark_read: true })
}

/** Marks read the nudges of earlier days, and today's once none of their goals is open any more. */
const settle = async (
  deps: GoalStreakNotificationDeps,
  user: string,
  rows: NotificationRecord[],
  today: string,
): Promise<void> => {
  const nudges = rows.flatMap((row) => {
    const data = nudgeData(row)
    return data ? [{ data, row }] : []
  })
  const current: typeof nudges = []
  for (const nudge of nudges) {
    if (nudge.data.day < today) await markRead(deps, user, nudge.row.dedupe_key)
    else current.push(nudge)
  }
  if (current.length === 0) return
  const { progress } = await readProgress(deps, user)
  for (const { data, row } of current) {
    const stillOpen = data.goals.some((goal) => {
      const p = progress.find((candidate) => candidate.id === goal.id)
      return p !== undefined && goalStreak(p, goal.completed_days)?.state === 'open'
    })
    if (!stillOpen) await markRead(deps, user, row.dedupe_key)
  }
}

const goalLink = (id: string): string => `/goals?history=${id}`

/** Undefined when the history fails: one goal's failure must not cost the whole slot. */
const previousBest = async (
  deps: GoalStreakNotificationDeps,
  user: string,
  entry: GoalStreakEntry,
  day: string,
  fresh: boolean,
): Promise<number | undefined> => {
  const key = `${user}:${entry.id}`
  const runStart = shiftDayKey(day, -entry.completed_days)
  const remembered = deps.bestStreaks.get(key)
  if (!fresh && remembered?.runStart === runStart) return remembered.best
  try {
    const best = previousBestStreak(await deps.getHistoryDays(user, entry.id), entry.completed_days)
    deps.bestStreaks.set(key, { best, runStart })
    return best
  } catch (error) {
    console.warn(`Goal streak history of ${entry.id} failed; going on without its best`, error)
    return undefined
  }
}

/**
 * Finds the milestones reached yesterday and the earlier bests. A goal in `told` gets its milestone
 * back to be told in the nudge, so that one goal makes one notification; any other gets its own.
 */
const celebrate = async (
  deps: GoalStreakNotificationDeps,
  user: string,
  progress: GoalProgress[],
  streaks: GoalStreakEntry[],
  nudged: Set<string>,
  told: Set<string>,
  day: string,
): Promise<{ bests: Map<string, number>; milestones: Map<string, StreakMilestone> }> => {
  const bests = new Map<string, number>()
  const milestones = new Map<string, StreakMilestone>()
  const candidates = streaks.filter(
    (entry) => entry.completed_days >= STREAK_NUDGE_MIN_DAYS + 1 || nudged.has(entry.id),
  )
  for (const entry of candidates) {
    const days = entry.completed_days
    const milestone = STREAK_MILESTONES.includes(days)
    const best = await previousBest(deps, user, entry, day, milestone || nudged.has(entry.id))
    if (best !== undefined) bests.set(entry.id, best)
    const goalProgress = progress.find((p) => p.id === entry.id)
    if (!goalProgress) continue
    const newBest = best !== undefined && best >= STREAK_NUDGE_MIN_DAYS && days === best + 1
    if (!newBest && !milestone) continue
    const previous = best !== undefined && best > 0 ? best : undefined
    if (told.has(entry.id)) {
      milestones.set(entry.id, {
        new_best: newBest,
        ...(previous !== undefined ? { previous_best: previous } : {}),
      })
      continue
    }
    await deps.raise(user, {
      ...streakMilestoneText(toWidgetProgress(goalProgress).title, days, previous, newBest),
      data: { days, goal_id: entry.id, kind: 'milestone' },
      dedupe_key: streakMilestoneDedupeKey(entry.id, shiftDayKey(day, -1)),
      link: goalLink(entry.id),
      type: 'goal_streak',
    })
  }
  return { bests, milestones }
}

/** One call per user per scheduler tick: settles today's nudges and raises the slot that is due. */
export const raiseGoalStreakNotifications = async (
  deps: GoalStreakNotificationDeps,
  user: string,
): Promise<void> => {
  const [rows, timezone, times] = await Promise.all([
    deps.listUnread(user),
    deps.getTimezone(user),
    deps.getTimes(user),
  ])
  const now = deps.now()
  const today = Temporal.Instant.fromEpochMilliseconds(now.getTime())
    .toZonedDateTimeISO(timezone)
    .toPlainDate()
    .toString()
  await settle(deps, user, rows, today)

  const due = dueStreakSlot(times, timezone, now)
  if (due === null) return
  const { day, slot } = due
  const handled = `${day}:${slot}`
  if (deps.handledSlots.get(user) === handled) return
  if (!(await deps.isEnabled(user))) {
    deps.handledSlots.set(user, handled)
    return
  }

  const { progress, streaks } = await deps.getStreaks(user)
  deps.progressCache.set(user, { at: now.getTime(), progress })
  const goals = nudgeGoals(progress, streaks)
  // The milestones come with the morning plan, or with the last call when no morning plan went out
  // today: off, missed, or before a restart (the dedupe keys keep a recompute from raising twice).
  // A nudged goal's milestone is told in the nudge. Only the morning text shows a nudged goal's best.
  const morningRow =
    slot === 'last_call'
      ? await deps.revise(user, streakNudgeDedupeKey(day, 'morning'), { mark_read: true })
      : null
  const morningHandled = morningRow !== null || deps.handledSlots.get(user) === `${day}:morning`
  const nudged = new Set(slot === 'morning' ? goals.map((g) => g.progress.id) : [])
  const { bests, milestones } = morningHandled
    ? { bests: new Map<string, number>(), milestones: new Map<string, StreakMilestone>() }
    : await celebrate(deps, user, progress, streaks, nudged, new Set(goals.map((g) => g.progress.id)), day)

  if (goals.length > 0) {
    const withBest: StreakNudgeGoal[] = goals.map((goal) => {
      const best = bests.get(goal.progress.id)
      const milestone = milestones.get(goal.progress.id)
      return {
        ...goal,
        ...(best !== undefined && best > 0 ? { best } : {}),
        ...(milestone !== undefined ? { milestone } : {}),
      }
    })
    await deps.raise(user, {
      ...streakNudgeText(withBest, slot),
      data: {
        day,
        goals: goals.map((goal) => ({ completed_days: goal.completed_days, id: goal.progress.id })),
        kind: 'nudge',
        slot,
      },
      dedupe_key: streakNudgeDedupeKey(day, slot),
      link: goals.length === 1 ? goalLink(goals[0].progress.id) : '/goals',
      type: 'goal_streak',
    })
  }
  deps.handledSlots.set(user, handled)
}

/**
 * One call per user per scheduler tick: marks read the notifications of goals back in range and
 * raises one for each goal gone from in range to over its max since the progress last evaluated.
 */
export const raiseGoalOutOfRangeNotifications = async (
  deps: GoalStreakNotificationDeps,
  user: string,
): Promise<void> => {
  if (!(await deps.isRangeEnabled(user))) return
  const { at, progress } = await readProgress(deps, user)
  if (deps.rangeCheckedAt.get(user) === at) return
  const [unread, stored, timezone] = await Promise.all([
    deps.listUnreadRange(user),
    deps.getRangeStates(user),
    deps.getTimezone(user),
  ])
  for (const row of unread) {
    const data = outOfRangeData(row)
    if (data === null) continue
    const p = progress.find((candidate) => candidate.id === data.goal_id)
    if (p === undefined || !isOverMax(p)) await markRead(deps, user, row.dedupe_key)
  }
  const step = goalRangeStep(progress, stored)
  // Raised before the state is saved: a failed raise saves nothing, so the next tick tries again
  // and the dedupe key keeps it from raising twice.
  for (const p of step.raise) {
    const day = goalRangeWindowDay(p, new Date(at), timezone)
    await deps.raise(user, {
      ...goalOutOfRangeText(p),
      data: { goal_id: p.id, kind: 'over', max: p.max, value: p.current, window_start: day },
      dedupe_key: goalOutOfRangeDedupeKey(p.id, day),
      link: goalLink(p.id),
      type: 'goal_out_of_range',
    })
  }
  if (step.save.length > 0 || step.drop.length > 0) await deps.saveRangeStates(user, step.save, step.drop)
  deps.rangeCheckedAt.set(user, at)
}

const historyDays = async (user: string, goalId: string): Promise<GoalHistoryDay[]> => {
  const [goals, tz] = await Promise.all([getEffectiveGoals(user), getUserTimezone(user)])
  const goal = goals.find((g) => g.id === goalId)
  if (!goal) return []
  const [{ days }, firstDay] = await Promise.all([
    goalDaysAndUnit(user, goal, { bucket: 'day', lookback_days: HISTORY_LOOKBACK_DAYS }, new Date(), tz),
    goalFirstDay(user, goal, tz),
  ])
  return streakDaysFrom(days, firstDay)
}

export const defaultGoalStreakNotificationDeps = (): GoalStreakNotificationDeps => ({
  bestStreaks: new Map(),
  getHistoryDays: historyDays,
  getProgress: (user) => getGoalsProgress(user),
  getRangeStates: listGoalRangeStates,
  getStreaks: (user) => getGoalsProgressWithStreaks(user),
  getTimes: async (user) => (await getSettings(user)).goal_streak_reminders ?? defaultGoalStreakReminders,
  getTimezone: (user) => getUserTimezone(user),
  handledSlots: new Map(),
  isEnabled: async (user) => {
    const preference = await getNotificationPreference(user, 'goal_streak')
    return preference === null || preference.in_app || preference.push
  },
  isRangeEnabled: async (user) => {
    const preference = await getNotificationPreference(user, 'goal_out_of_range')
    return preference === null || preference.in_app || preference.push
  },
  listUnread: (user) => listUnreadNotificationsByType(user, 'goal_streak'),
  listUnreadRange: (user) => listUnreadNotificationsByType(user, 'goal_out_of_range'),
  now: () => new Date(),
  progressCache: new Map(),
  raise: (user, input) => notifier.raise(user, input),
  rangeCheckedAt: new Map(),
  revise: (user, dedupeKey, patch) => notifier.revise(user, dedupeKey, patch),
  saveRangeStates: saveGoalRangeStates,
})
