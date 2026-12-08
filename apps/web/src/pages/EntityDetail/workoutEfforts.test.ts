import { describe, expect, test } from 'vitest'

import { workoutEffortRows } from './workoutEfforts'

const start = new Date('2026-12-01T10:00:00Z')
const point = (metric: string, value: number, overrides: { source?: string; time?: Date } = {}) => ({
  metric,
  source: overrides.source ?? 'workout_heart_rate',
  time: overrides.time ?? start,
  value,
})

describe('workoutEffortRows', () => {
  test('a row per effort stored at the workout start, in bpm and min', () => {
    expect(
      workoutEffortRows([point('longest_steady_effort', 42), point('heart_rate_recovery', 31)], [start]),
    ).toEqual([
      { label: 'Heart rate recovery', value: '31 bpm' },
      { label: 'Longest steady effort', value: '42 min' },
    ])
  })

  test('no rows without a point', () => {
    expect(workoutEffortRows([], [start])).toEqual([])
  })

  test('only the workout_heart_rate source at one of the starts counts', () => {
    expect(
      workoutEffortRows(
        [
          point('heart_rate_recovery', 25, { source: 'manual' }),
          point('longest_steady_effort', 30, { time: new Date('2026-12-01T10:05:00Z') }),
        ],
        [start],
      ),
    ).toEqual([])
    const merged = new Date('2026-12-01T09:58:00Z')
    expect(workoutEffortRows([point('heart_rate_recovery', 28, { time: merged })], [start, merged])).toEqual([
      { label: 'Heart rate recovery', value: '28 bpm' },
    ])
  })
})
