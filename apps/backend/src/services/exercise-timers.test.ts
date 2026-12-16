import type { Timer, TimerInput } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { ExerciseTimerRow } from '../db/index.ts'
import type { ExerciseTimersStore } from './exercise-timers.ts'

import { createExerciseTimersService } from './exercise-timers.ts'

const ID = '00000000-0000-4000-8000-000000000001'

const input = (over: Partial<TimerInput> = {}): TimerInput => ({
  at_length: 'keep_going',
  bells: [],
  count_in_s: 5,
  count_in_ticks: true,
  end_sound: { sound: 'gong', strikes: 1 },
  length_s: null,
  start_sound: { sound: 'beep', strikes: 1 },
  vibrate: false,
  ...over,
})

const fakeStore = () => {
  const rows = new Map<string, ExerciseTimerRow>()
  const key = (exercise: string) => exercise.trim().toLowerCase()
  const store: ExerciseTimersStore = {
    delete: async (_user, exercise) => rows.delete(key(exercise)),
    list: async () => [...rows.values()],
    upsert: async (_user, exercise, timer: Timer) => {
      const row = { exercise, timer, updated_at: new Date('2026-12-16T08:00:00.000Z') }
      rows.set(key(exercise), row)
      return row
    },
  }
  return { rows, store }
}

describe('exercise timers service', () => {
  test('lists the stored timers without their time', async () => {
    const { store } = fakeStore()
    const service = createExerciseTimersService(store, () => ID)
    await service.set('alice', { exercise: 'Plank', timer: input() })
    expect(await service.list('alice')).toEqual([{ exercise: 'Plank', timer: { ...input(), id: ID } }])
  })

  test('fills a missing timer id and keeps a given one', async () => {
    const { store } = fakeStore()
    const service = createExerciseTimersService(store, () => ID)
    const given = '00000000-0000-4000-8000-000000000009'
    expect((await service.set('alice', { exercise: 'Plank', timer: input() })).timer.id).toBe(ID)
    expect((await service.set('alice', { exercise: 'Hang', timer: input({ id: given }) })).timer.id).toBe(
      given,
    )
  })

  test('stores the name trimmed, and length_s and at_length as given', async () => {
    const { rows, store } = fakeStore()
    const service = createExerciseTimersService(store, () => ID)
    const set = await service.set('alice', {
      exercise: ' Dead hang ',
      timer: input({ at_length: 'stop', length_s: 60 }),
    })
    expect(set.exercise).toBe('Dead hang')
    expect(rows.get('dead hang')?.timer).toMatchObject({ at_length: 'stop', length_s: 60 })
  })

  test('clear says whether the exercise had a timer of its own', async () => {
    const { store } = fakeStore()
    const service = createExerciseTimersService(store, () => ID)
    await service.set('alice', { exercise: 'Plank', timer: input() })
    expect(await service.clear('alice', 'plank')).toEqual({ cleared: true })
    expect(await service.clear('alice', 'plank')).toEqual({ cleared: false })
  })
})
