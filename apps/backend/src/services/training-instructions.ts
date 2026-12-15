import type { TrainingInstructions } from '@aurboda/api-spec'

import type { TrainingInstructionsRecord } from '../db/index.ts'

import { clearTrainingInstructions, getTrainingInstructions, setTrainingInstructions } from '../db/index.ts'

export interface TrainingInstructionsStore {
  clear: typeof clearTrainingInstructions
  get: typeof getTrainingInstructions
  set: typeof setTrainingInstructions
}

// Bound lazily, so a test that mocks the db module without these functions can still load this one.
export const dbTrainingInstructionsStore: TrainingInstructionsStore = {
  clear: (...args) => clearTrainingInstructions(...args),
  get: (...args) => getTrainingInstructions(...args),
  set: (...args) => setTrainingInstructions(...args),
}

const serialize = (record: TrainingInstructionsRecord | null): TrainingInstructions => ({
  text: record?.text ?? '',
  updated_at: record?.updated_at.toISOString() ?? null,
})

export const createTrainingInstructionsService = (
  store: TrainingInstructionsStore = dbTrainingInstructionsStore,
) => {
  const get = async (user: string): Promise<TrainingInstructions> => serialize(await store.get(user))

  const set = async (user: string, text: string): Promise<TrainingInstructions> => {
    if (text.trim() === '') {
      await store.clear(user)
      return serialize(null)
    }
    return serialize(await store.set(user, text))
  }

  return { get, set }
}

export type TrainingInstructionsService = ReturnType<typeof createTrainingInstructionsService>
