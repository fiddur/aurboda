import { describe, expect, test } from 'vitest'

import type { TrainingInstructionsRecord } from '../db/index.ts'
import type { TrainingInstructionsStore } from './training-instructions.ts'

import { createTrainingInstructionsService } from './training-instructions.ts'

const fakeStore = (initial: TrainingInstructionsRecord | null = null) => {
  const state = { calls: [] as string[], row: initial }
  const store: TrainingInstructionsStore = {
    clear: async () => {
      state.calls.push('clear')
      state.row = null
    },
    get: async () => state.row,
    set: async (_user, text) => {
      state.calls.push('set')
      state.row = { text, updated_at: new Date('2026-12-15T08:00:00.000Z') }
      return state.row
    },
  }
  return { state, store }
}

describe('training instructions service', () => {
  test('reads an empty text and a null time when none are written', async () => {
    const { store } = fakeStore()
    expect(await createTrainingInstructionsService(store).get('alice')).toEqual({
      text: '',
      updated_at: null,
    })
  })

  test('reads the stored text with its time as an ISO string', async () => {
    const { store } = fakeStore({ text: 'Upper/lower', updated_at: new Date('2026-12-01T10:00:00.000Z') })
    expect(await createTrainingInstructionsService(store).get('alice')).toEqual({
      text: 'Upper/lower',
      updated_at: '2026-12-01T10:00:00.000Z',
    })
  })

  test('stores the text as given', async () => {
    const { state, store } = fakeStore()
    const text = '  Knee: no deep lunges.\n\nThree days a week.  '

    expect(await createTrainingInstructionsService(store).set('alice', text)).toEqual({
      text,
      updated_at: '2026-12-15T08:00:00.000Z',
    })
    expect(state.calls).toEqual(['set'])
  })

  test.each(['', '   \n\t '])('a blank text (%j) clears them', async (text) => {
    const { state, store } = fakeStore({ text: 'Old', updated_at: new Date('2026-12-01T10:00:00.000Z') })

    expect(await createTrainingInstructionsService(store).set('alice', text)).toEqual({
      text: '',
      updated_at: null,
    })
    expect(state.calls).toEqual(['clear'])
    expect(state.row).toBeNull()
  })
})
