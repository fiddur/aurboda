import type { Timer } from '@aurboda/api-spec'

import { query } from './connection.ts'

export interface ExerciseTimerRow {
  exercise: string
  timer: Timer
  updated_at: Date
}

const COLUMNS = 'exercise, timer, updated_at'

export const listExerciseTimers = async (user: string): Promise<ExerciseTimerRow[]> => {
  const result = await query<ExerciseTimerRow>(
    user,
    `SELECT ${COLUMNS} FROM exercise_timers ORDER BY lower(exercise), exercise`,
  )
  return result.rows
}

/** Stores the timer of `exercise`, replacing the one stored under any spelling of it, under this spelling. */
export const upsertExerciseTimer = async (
  user: string,
  exercise: string,
  timer: Timer,
): Promise<ExerciseTimerRow> => {
  const result = await query<ExerciseTimerRow>(
    user,
    `INSERT INTO exercise_timers (exercise, timer) VALUES ($1, $2::jsonb)
     ON CONFLICT (lower(btrim(exercise))) DO UPDATE
       SET exercise = EXCLUDED.exercise, timer = EXCLUDED.timer, updated_at = NOW()
     RETURNING ${COLUMNS}`,
    [exercise, JSON.stringify(timer)],
  )
  return result.rows[0]
}

export const deleteExerciseTimer = async (user: string, exercise: string): Promise<boolean> => {
  const result = await query(
    user,
    `DELETE FROM exercise_timers WHERE lower(btrim(exercise)) = lower(btrim($1))`,
    [exercise],
  )
  return (result.rowCount ?? 0) > 0
}

export type MoveExerciseTimerOutcome = 'dropped' | 'moved' | 'none'

/**
 * Follow a merge of `fromExercise` into `toExercise`: the timer of `fromExercise` moves to `toExercise`
 * unless `toExercise` has its own, in which case it is dropped. A spelling-only merge keeps the timer
 * under the new spelling.
 */
export const moveExerciseTimer = async (
  user: string,
  fromExercise: string,
  toExercise: string,
): Promise<MoveExerciseTimerOutcome> => {
  const moved = await query(
    user,
    `UPDATE exercise_timers SET exercise = $2, updated_at = NOW()
      WHERE lower(btrim(exercise)) = lower(btrim($1))
        AND (lower(btrim($1)) = lower(btrim($2)) OR NOT EXISTS (
          SELECT 1 FROM exercise_timers WHERE lower(btrim(exercise)) = lower(btrim($2))))`,
    [fromExercise, toExercise],
  )
  if ((moved.rowCount ?? 0) > 0) return 'moved'
  const dropped = await query(
    user,
    `DELETE FROM exercise_timers
      WHERE lower(btrim(exercise)) = lower(btrim($1)) AND lower(btrim($1)) <> lower(btrim($2))`,
    [fromExercise, toExercise],
  )
  return (dropped.rowCount ?? 0) > 0 ? 'dropped' : 'none'
}
