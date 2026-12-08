import { describe, expect, test } from 'vitest'

import type { Activity } from '../../state/api'

import { withRunningEnd } from './runningEnd'

const START = new Date('2026-12-06T09:00:00Z')
const NOW = new Date('2026-12-06T09:40:00Z').getTime()

const activity = (overrides: Partial<Activity> = {}): Activity => ({
  activity_type: 'meditation',
  id: 'a',
  start_time: START,
  ...overrides,
})

describe('withRunningEnd', () => {
  test('a running activity ends now and is marked running', () => {
    const running = activity({ data: { in_progress: true } })

    expect(withRunningEnd(running, NOW)).toEqual({ ...running, end_time: new Date(NOW), running: true })
  })

  test('never before its start', () => {
    const later = activity({ data: { in_progress: true }, start_time: new Date(NOW + 60_000) })

    expect(withRunningEnd(later, NOW).end_time).toEqual(new Date(NOW + 60_000))
  })

  test('does not touch the activity it was given', () => {
    const running = activity({ data: { in_progress: true } })
    withRunningEnd(running, NOW)

    expect(running.end_time).toBeUndefined()
  })

  test('a finished activity is unchanged', () => {
    const finished = activity({ data: { in_progress: false }, end_time: new Date('2026-12-06T09:20:00Z') })

    expect(withRunningEnd(finished, NOW)).toBe(finished)
  })

  test('a point without in_progress is unchanged', () => {
    const point = activity({ data: {} })

    expect(withRunningEnd(point, NOW)).toBe(point)
  })
})
