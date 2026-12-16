import type { ActivityFieldValue, AddActivityBody } from '@aurboda/api-spec'

import type { HoldResult } from '../../components/HoldTimer/holdRun'

import { STRENGTH_TYPE } from './constants'

/** What the hold page is asked to time: a catalogue entry or a logged name, and the goal when given. */
export interface HoldTarget {
  exercise_key?: string
  exercise?: string
  goal?: number
}

const text = (value: string | undefined): string | undefined => {
  const trimmed = value?.trim()
  return trimmed ? trimmed : undefined
}

/** The page's query: `exercise_key` or `exercise`, and `goal` in whole seconds. */
export const holdTarget = (query: Record<string, string | undefined>): HoldTarget => {
  const goal = Number(query.goal)
  const key = text(query.exercise_key)
  return {
    ...(key ? { exercise_key: key } : text(query.exercise) ? { exercise: text(query.exercise) } : {}),
    ...(Number.isFinite(goal) && goal >= 1 ? { goal: Math.round(goal) } : {}),
  }
}

/**
 * The name the hold is logged under: the given name, else the user's own most recently used name for the
 * catalogue entry, else the entry's name; undefined while none is known.
 */
export const holdExerciseName = (
  target: HoldTarget,
  values: readonly Pick<ActivityFieldValue, 'catalog_key' | 'last_used' | 'value'>[],
  entryName: string | undefined,
): string | undefined => {
  if (target.exercise) return target.exercise
  const own = values
    .filter((v) => v.catalog_key === target.exercise_key)
    .sort((a, b) => b.last_used.localeCompare(a.last_used))[0]
  return own?.value ?? entryName
}

/** The strength session of one hold: from the start sound to Done, with the one set of the seconds held. */
export const holdActivity = (
  exercise: string,
  exerciseKey: string | undefined,
  result: HoldResult,
): AddActivityBody => ({
  activity_type: STRENGTH_TYPE,
  data: { sets: [{ exercise, ...(exerciseKey ? { exercise_key: exerciseKey } : {}), time: result.held_s }] },
  end_time: result.end_time,
  start_time: result.start_time,
})
