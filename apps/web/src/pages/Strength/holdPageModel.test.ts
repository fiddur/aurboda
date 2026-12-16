import { describe, expect, test } from 'vitest'

import { holdActivity, holdExerciseName, holdTarget } from './holdPageModel'

describe('holdTarget', () => {
  test('reads the catalogue key, else the name, and a whole goal', () => {
    expect(holdTarget({ exercise: 'Hang', exercise_key: 'dead_hang', goal: '59.6' })).toEqual({
      exercise_key: 'dead_hang',
      goal: 60,
    })
    expect(holdTarget({ exercise: ' Wall sit ' })).toEqual({ exercise: 'Wall sit' })
    expect(holdTarget({ exercise: ' ', goal: 'x' })).toEqual({})
    expect(holdTarget({ exercise_key: 'plank', goal: '0' })).toEqual({ exercise_key: 'plank' })
  })
})

describe('holdExerciseName', () => {
  const values = [
    { catalog_key: 'dead_hang', last_used: '2026-11-01T08:00:00Z', value: 'Hang' },
    { catalog_key: 'dead_hang', last_used: '2026-12-01T08:00:00Z', value: 'Dead hang' },
    { catalog_key: 'plank', last_used: '2026-12-10T08:00:00Z', value: 'Plank' },
  ]

  test("takes the user's most recent name for the entry", () => {
    expect(holdExerciseName({ exercise_key: 'dead_hang' }, values, 'Dead Hang (bar)')).toBe('Dead hang')
  })

  test("falls back to the entry's name, and keeps a name given", () => {
    expect(holdExerciseName({ exercise_key: 'side_plank' }, values, 'Side plank')).toBe('Side plank')
    expect(holdExerciseName({ exercise_key: 'side_plank' }, values, undefined)).toBeUndefined()
    expect(holdExerciseName({ exercise: 'Wall sit' }, values, undefined)).toBe('Wall sit')
  })
})

describe('holdActivity', () => {
  const result = { end_time: '2026-12-16T08:01:00.000Z', held_s: 52, start_time: '2026-12-16T08:00:05.000Z' }

  test('logs a strength session of the one hold, from the start sound to Done', () => {
    expect(holdActivity('Dead hang', 'dead_hang', result)).toEqual({
      activity_type: 'strength_training',
      data: { sets: [{ exercise: 'Dead hang', exercise_key: 'dead_hang', time: 52 }] },
      end_time: '2026-12-16T08:01:00.000Z',
      start_time: '2026-12-16T08:00:05.000Z',
    })
    expect(holdActivity('Wall sit', undefined, result).data).toEqual({
      sets: [{ exercise: 'Wall sit', time: 52 }],
    })
  })
})
