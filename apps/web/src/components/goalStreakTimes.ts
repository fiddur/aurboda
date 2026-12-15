import { defaultGoalStreakReminders, type GoalStreakReminders } from '@aurboda/api-spec'

export type StreakTimeSlot = keyof GoalStreakReminders

export const streakTimeSlots: readonly StreakTimeSlot[] = ['morning', 'last_call']

export const defaultStreakTimes: Record<StreakTimeSlot, string> = defaultGoalStreakReminders

export interface StreakTimeRow {
  on: boolean
  time: string
}

/** A row's form state: the stored time when on, else the last time shown on this page or the default. */
export const streakTimeRow = (
  stored: GoalStreakReminders | undefined,
  remembered: Partial<Record<StreakTimeSlot, string>>,
  slot: StreakTimeSlot,
): StreakTimeRow => {
  const time = stored?.[slot] ?? null
  return time === null
    ? { on: false, time: remembered[slot] ?? defaultStreakTimes[slot] }
    : { on: true, time }
}

/** The whole setting with one slot changed: its time when on, null when off. */
export const streakTimesUpdate = (
  stored: GoalStreakReminders | undefined,
  slot: StreakTimeSlot,
  row: StreakTimeRow,
): GoalStreakReminders => ({
  ...defaultStreakTimes,
  ...stored,
  [slot]: row.on ? row.time : null,
})
