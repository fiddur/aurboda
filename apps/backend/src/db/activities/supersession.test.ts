import { describe, expect, test } from 'vitest'

import type { Activity } from '../types.ts'

import { daysCovered, isDayRowSequence } from './supersession.ts'

const HOUR = 60 * 60 * 1000
const row = (source: Activity['source'], startHour: number, hours: number): Activity => ({
  activity_type: 'menstruation',
  end_time: new Date(Date.UTC(2026, 4, 10) + (startHour + hours) * HOUR),
  source,
  start_time: new Date(Date.UTC(2026, 4, 10) + startHour * HOUR),
})

describe('isDayRowSequence', () => {
  test('whole days from one source that only touch', () => {
    expect(isDayRowSequence([row('health_connect', 24, 24), row('health_connect', 0, 24)])).toBe(true)
  })

  test('a day shortened by a DST change still counts', () => {
    expect(isDayRowSequence([row('health_connect', 0, 23), row('health_connect', 23, 24)])).toBe(true)
  })

  test('not when the days come from two sources', () => {
    expect(isDayRowSequence([row('garmin', 0, 24), row('health_connect', 24, 24)])).toBe(false)
  })

  test('not when the rows overlap', () => {
    expect(isDayRowSequence([row('health_connect', 0, 48), row('health_connect', 24, 24)])).toBe(false)
  })

  test('not for shorter sessions that touch', () => {
    expect(isDayRowSequence([row('health_connect', 0, 1), row('health_connect', 1, 1)])).toBe(false)
  })

  test('not for a single row', () => {
    expect(isDayRowSequence([row('health_connect', 0, 24)])).toBe(false)
  })
})

describe('daysCovered', () => {
  test('a short row gives its start', () => {
    expect(daysCovered([row('garmin', 0, 1)])).toEqual([row('garmin', 0, 1).start_time])
  })

  test('a five-day row gives a time on each of its days', () => {
    const times = daysCovered([row('garmin', 0, 5 * 24)])
    expect(times.map((t) => (t.getTime() - times[0].getTime()) / HOUR)).toEqual([0, 24, 48, 72, 96])
  })

  test('a row without an end gives its start', () => {
    expect(daysCovered([{ start_time: new Date(0) }])).toEqual([new Date(0)])
  })
})
