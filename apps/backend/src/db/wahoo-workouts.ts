import { query } from './connection.ts'

export type WahooWorkoutOutcome = 'imported' | 'no_file' | 'failed'

export interface WahooWorkoutRecord {
  workout_id: number
  outcome: WahooWorkoutOutcome
  attempts: number
  updated_at: Date
}

/** The settled rows of the given workouts, keyed by workout id; a workout never seen has none. */
export const getWahooWorkouts = async (
  user: string,
  workoutIds: number[],
): Promise<Map<number, WahooWorkoutRecord>> => {
  if (workoutIds.length === 0) return new Map()
  const result = await query<{
    workout_id: string
    outcome: WahooWorkoutOutcome
    attempts: number
    updated_at: Date
  }>(
    user,
    `SELECT workout_id, outcome, attempts, updated_at FROM wahoo_workouts WHERE workout_id = ANY($1::bigint[])`,
    [workoutIds],
  )
  return new Map(
    result.rows.map((row) => {
      const id = Number(row.workout_id)
      return [
        id,
        { attempts: row.attempts, outcome: row.outcome, updated_at: row.updated_at, workout_id: id },
      ]
    }),
  )
}

/**
 * Records a workout's outcome; a `failed` adds one attempt, any other outcome keeps the count.
 * `updated_at` moves only when the outcome changes, so it says since when a workout has had no file.
 */
export const setWahooWorkoutOutcome = async (
  user: string,
  workoutId: number,
  outcome: WahooWorkoutOutcome,
): Promise<void> => {
  await query(
    user,
    `INSERT INTO wahoo_workouts (workout_id, outcome, attempts, updated_at)
     VALUES ($1, $2, CASE WHEN $2 = 'failed' THEN 1 ELSE 0 END, NOW())
     ON CONFLICT (workout_id) DO UPDATE SET
       outcome = EXCLUDED.outcome,
       attempts = wahoo_workouts.attempts + CASE WHEN EXCLUDED.outcome = 'failed' THEN 1 ELSE 0 END,
       updated_at = CASE WHEN wahoo_workouts.outcome = EXCLUDED.outcome THEN wahoo_workouts.updated_at
                         ELSE NOW() END`,
    [workoutId, outcome],
  )
}

export interface WahooHistory {
  /** The page of the workout list the next pass goes on from while the history is not complete. */
  next_page: number
  /** Whether the whole list has been walked once. */
  complete: boolean
}

export const getWahooHistory = async (user: string): Promise<WahooHistory> => {
  const result = await query<{ next_page: number; complete: boolean }>(
    user,
    `SELECT next_page, complete FROM wahoo_history WHERE singleton`,
  )
  const row = result.rows[0]
  return row ? { complete: row.complete, next_page: row.next_page } : { complete: false, next_page: 1 }
}

export const setWahooHistory = async (user: string, history: WahooHistory): Promise<void> => {
  await query(
    user,
    `INSERT INTO wahoo_history (singleton, next_page, complete, updated_at)
     VALUES (true, $1, $2, NOW())
     ON CONFLICT (singleton) DO UPDATE SET
       next_page = EXCLUDED.next_page, complete = EXCLUDED.complete, updated_at = NOW()`,
    [history.next_page, history.complete],
  )
}

export const deleteWahooHistory = async (user: string): Promise<void> => {
  await query(user, `DELETE FROM wahoo_history`)
}
