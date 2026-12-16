import type { Timer } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  deleteExerciseTimer,
  listExerciseTimers,
  moveExerciseTimer,
  upsertExerciseTimer,
} from './exercise-timers.ts'

const CONTAINER_TIMEOUT = 120_000

const timer = (id: string, count_in_s = 5): Timer => ({
  at_length: 'keep_going',
  bells: [{ every_s: 15, sound: { sound: 'wood', strikes: 1 } }],
  count_in_s,
  count_in_ticks: true,
  end_sound: { sound: 'gong', strikes: 1 },
  id,
  length_s: null,
  start_sound: { sound: 'beep', strikes: 1 },
  vibrate: false,
})

const HANG = '00000000-0000-4000-8000-000000000001'
const PLANK = '00000000-0000-4000-8000-000000000002'

const stored = async () =>
  (await listExerciseTimers(getTestUser())).map((r) => [r.exercise, r.timer.id, r.timer.count_in_s])

describe('exercise timers integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('upsert stores the timer as JSON and lists by name', async () => {
    const user = getTestUser()
    const hang = await upsertExerciseTimer(user, 'Dead hang', timer(HANG))
    await upsertExerciseTimer(user, 'Plank', timer(PLANK, 10))

    expect(hang.exercise).toBe('Dead hang')
    expect(hang.timer).toEqual(timer(HANG))
    expect(hang.updated_at).toBeInstanceOf(Date)
    expect(await stored()).toEqual([
      ['Dead hang', HANG, 5],
      ['Plank', PLANK, 10],
    ])
  })

  test('upsert replaces the timer of the same name, trimmed and case-insensitively, under the new spelling', async () => {
    const user = getTestUser()
    await upsertExerciseTimer(user, 'dead hang', timer(HANG))
    await upsertExerciseTimer(user, ' Dead Hang ', timer(HANG, 8))

    expect(await stored()).toEqual([[' Dead Hang ', HANG, 8]])
  })

  test('delete by normalised name reports whether a timer went', async () => {
    const user = getTestUser()
    await upsertExerciseTimer(user, 'Plank', timer(PLANK))

    expect(await deleteExerciseTimer(user, 'Dead hang')).toBe(false)
    expect(await deleteExerciseTimer(user, ' PLANK ')).toBe(true)
    expect(await stored()).toEqual([])
  })

  describe('moveExerciseTimer', () => {
    test('moves the timer to a target without one', async () => {
      const user = getTestUser()
      await upsertExerciseTimer(user, 'Hang', timer(HANG))

      expect(await moveExerciseTimer(user, 'hang', 'Dead hang')).toBe('moved')
      expect(await stored()).toEqual([['Dead hang', HANG, 5]])
    })

    test("drops the source's timer when the target has its own", async () => {
      const user = getTestUser()
      await upsertExerciseTimer(user, 'Hang', timer(HANG))
      await upsertExerciseTimer(user, 'Dead hang', timer(PLANK, 10))

      expect(await moveExerciseTimer(user, 'Hang', 'Dead hang')).toBe('dropped')
      expect(await stored()).toEqual([['Dead hang', PLANK, 10]])
    })

    test('a spelling-only merge keeps the timer under the new spelling', async () => {
      const user = getTestUser()
      await upsertExerciseTimer(user, 'dead hang', timer(HANG))

      expect(await moveExerciseTimer(user, 'dead hang', 'Dead hang')).toBe('moved')
      expect(await stored()).toEqual([['Dead hang', HANG, 5]])
    })

    test('does nothing without a source timer', async () => {
      const user = getTestUser()
      await upsertExerciseTimer(user, 'Dead hang', timer(HANG))

      expect(await moveExerciseTimer(user, 'Hang', 'Dead hang')).toBe('none')
      expect(await stored()).toEqual([['Dead hang', HANG, 5]])
    })
  })
})
