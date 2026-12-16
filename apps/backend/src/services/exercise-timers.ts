import type { ExerciseTimer, SetExerciseTimerBody } from '@aurboda/api-spec'

import {
  deleteExerciseTimer,
  type ExerciseTimerRow,
  listExerciseTimers,
  upsertExerciseTimer,
} from '../db/index.ts'

/** The item path whose values are the exercise names a timer is kept by. */
export const EXERCISE_TIMER_PATH = 'sets.exercise'

export interface ExerciseTimersStore {
  delete: typeof deleteExerciseTimer
  list: typeof listExerciseTimers
  upsert: typeof upsertExerciseTimer
}

// Bound lazily, so a test that mocks the db module without these functions can still load this one.
export const dbExerciseTimersStore: ExerciseTimersStore = {
  delete: (...args) => deleteExerciseTimer(...args),
  list: (...args) => listExerciseTimers(...args),
  upsert: (...args) => upsertExerciseTimer(...args),
}

const serialize = (row: ExerciseTimerRow): ExerciseTimer => ({ exercise: row.exercise, timer: row.timer })

export const createExerciseTimersService = (
  store: ExerciseTimersStore = dbExerciseTimersStore,
  newId: () => string = () => crypto.randomUUID(),
) => {
  const list = async (user: string): Promise<ExerciseTimer[]> => (await store.list(user)).map(serialize)

  const set = async (user: string, body: SetExerciseTimerBody): Promise<ExerciseTimer> => {
    const timer = { ...body.timer, id: body.timer.id ?? newId() }
    return serialize(await store.upsert(user, body.exercise.trim(), timer))
  }

  const clear = async (user: string, exercise: string): Promise<{ cleared: boolean }> => ({
    cleared: await store.delete(user, exercise),
  })

  return { clear, list, set }
}

export type ExerciseTimersService = ReturnType<typeof createExerciseTimersService>
