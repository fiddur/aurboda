import { describe, expect, test } from 'vitest'

import type { Activity } from '../types.ts'

import { dayRowSuperseders, daysCovered } from './supersession.ts'

const HOUR = 60 * 60 * 1000
const row = (source: Activity['source'], startHour: number, hours: number): Activity => ({
  activity_type: 'menstruation',
  end_time: new Date(Date.UTC(2026, 4, 10) + (startHour + hours) * HOUR),
  source,
  start_time: new Date(Date.UTC(2026, 4, 10) + startHour * HOUR),
})

describe('dayRowSuperseders', () => {
  const withId = (id: string, r: Activity): Activity => ({ ...r, id })
  const hcDays = (from: number, count: number) =>
    Array.from({ length: count }, (_, i) =>
      withId(`hc${from + i}`, row('health_connect', (from + i) * 24, 24)),
    )
  const marks = (members: Activity[]) => {
    const superseders = dayRowSuperseders(members)
    return superseders && Object.fromEntries(members.map((r) => [r.id, superseders.get(r)?.id ?? null]))
  }

  test('whole days from one source that only touch all stay live', () => {
    expect(marks(hcDays(0, 3))).toEqual({ hc0: null, hc1: null, hc2: null })
  })

  test('a day shortened by a DST change still counts', () => {
    expect(
      marks([withId('a', row('health_connect', 0, 23)), withId('b', row('health_connect', 23, 24))]),
    ).toEqual({
      a: null,
      b: null,
    })
  })

  test('a partial period from a second source supersedes only the days it covers', () => {
    const garmin = withId('garmin', row('garmin', 48, 72))
    expect(marks([...hcDays(0, 7), garmin])).toEqual({
      garmin: null,
      hc0: null,
      hc1: null,
      hc2: 'garmin',
      hc3: 'garmin',
      hc4: 'garmin',
      hc5: null,
      hc6: null,
    })
  })

  test('the same marks from a window that holds only some of the days', () => {
    const garmin = withId('garmin', row('garmin', 48, 72))
    expect(marks([...hcDays(3, 3), garmin])).toEqual({
      garmin: null,
      hc3: 'garmin',
      hc4: 'garmin',
      hc5: null,
    })
  })

  test('an overlapping copy of a day from the same source is superseded by the earlier, longer row', () => {
    const copy = withId('copy', row('health_connect', 0, 30))
    expect(marks([...hcDays(0, 1), copy])).toEqual({ copy: null, hc0: 'copy' })
  })

  test('none for a group with a shorter row', () => {
    expect(dayRowSuperseders([...hcDays(0, 1), withId('short', row('health_connect', 2, 1))])).toBeUndefined()
  })

  test('none for a single row', () => {
    expect(dayRowSuperseders(hcDays(0, 1))).toBeUndefined()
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

  test('a sleep covers the day before it too', () => {
    const start_time = new Date('2026-12-11T00:10:00Z')
    expect(daysCovered([{ activity_type: 'sleep', start_time }])).toEqual([
      new Date('2026-12-10T00:10:00Z'),
      start_time,
    ])
    expect(daysCovered([{ activity_type: 'nap', start_time }])).toEqual([start_time])
  })
})
