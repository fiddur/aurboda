import { describe, expect, test } from 'vitest'

import { type MediaPeriod, toLocalDate, windowOf } from './mediaPeriod'
import { summaryZone, todayIn, zonedWindow } from './mediaZone'

const now = new Date(2026, 11, 16, 15, 30)

const daysOf = (period: MediaPeriod, today: Date) => {
  const window = windowOf(period, today)
  if (!window) throw new Error('no window')
  return window
}

describe('in the user zone', () => {
  test('today is the date where the zone is', () => {
    const lateEvening = new Date('2026-12-16T23:30:00Z')
    expect(toLocalDate(todayIn(lateEvening, 'Europe/Stockholm'))).toBe('2026-12-17')
    expect(toLocalDate(todayIn(lateEvening, 'America/New_York'))).toBe('2026-12-16')
  })

  test('the days of a preset count from the zone date', () => {
    const today = todayIn(new Date('2026-12-16T23:30:00Z'), 'Europe/Stockholm')
    expect(zonedWindow(daysOf({ preset: '7d' }, today), 'Europe/Stockholm')).toEqual({
      end: '2026-12-17T23:00:00.000Z',
      start: '2026-12-10T23:00:00.000Z',
    })
  })

  test('a custom range starts and ends at midnight in the zone', () => {
    expect(zonedWindow(daysOf({ from: '2026-03-01', to: '2026-03-31' }, now), 'America/New_York')).toEqual({
      end: '2026-04-01T04:00:00.000Z',
      start: '2026-03-01T05:00:00.000Z',
    })
  })

  test('all time still starts at the epoch', () => {
    expect(zonedWindow(daysOf({ preset: 'all' }, now), 'Europe/Stockholm')).toEqual({
      end: '2026-12-16T23:00:00.000Z',
      start: '1970-01-01T00:00:00.000Z',
    })
  })

  test('the zone is the stored one, else UTC as on the server', () => {
    expect(summaryZone('Europe/Stockholm')).toBe('Europe/Stockholm')
    expect(summaryZone(null)).toBe('UTC')
    expect(summaryZone(undefined)).toBe('UTC')
    expect(summaryZone('Not/A_Zone')).toBe('UTC')
  })
})
