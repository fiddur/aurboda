import { describe, expect, it } from 'vitest'

import {
  formatMeasurementTime,
  formatMeasurementValue,
  measurementDay,
  measurementHref,
  measurementText,
  metricMeasurementsHref,
} from './measurement'

describe('measurementHref', () => {
  it('escapes the id', () => {
    expect(measurementHref('2026-05-03T14:30:00.000Z|weight|withings')).toBe(
      '/detail/metric/2026-05-03T14%3A30%3A00.000Z%7Cweight%7Cwithings',
    )
  })
})

describe('metricMeasurementsHref', () => {
  const time = new Date(2026, 4, 3, 7, 5, 41)

  it('opens the local day of the time', () => {
    expect(metricMeasurementsHref('weight', time)).toBe('/metric/weight?date=2026-05-03')
  })

  it('opens the minute of the time', () => {
    const query = metricMeasurementsHref('weight', time, { toTheMinute: true }).split('?')[1]
    expect(Object.fromEntries(new URLSearchParams(query))).toEqual({ date: '2026-05-03', time: '07:05' })
  })
})

describe('measurement texts', () => {
  it('rounds to two decimals without trailing zeros', () => {
    expect([72, 72.5, 72.456, 0, -3.14159, 0.25].map(formatMeasurementValue)).toEqual([
      '72',
      '72.5',
      '72.46',
      '0',
      '-3.14',
      '0.25',
    ])
  })

  it('does not round a small value to nothing', () => {
    expect(formatMeasurementValue(0.00432)).toBe('0.0043')
  })

  it('adds the unit when there is one', () => {
    expect(measurementText(72.4, 'kg')).toBe('72.4 kg')
    expect(measurementText(4, '')).toBe('4')
    expect(measurementText(8000, 'count')).toBe('8000')
  })

  it('shows seconds only when there are some', () => {
    expect(formatMeasurementTime(new Date(2026, 4, 3, 7, 5))).toBe('2026-05-03 07:05')
    expect(formatMeasurementTime(new Date(2026, 4, 3, 7, 5, 9))).toBe('2026-05-03 07:05:09')
  })
})

describe('measurementDay', () => {
  const now = new Date(2026, 4, 10, 9, 0)

  it('is relative for the last week', () => {
    expect(measurementDay(new Date(2026, 4, 10, 1, 0), now)).toBe('today')
    expect(measurementDay(new Date(2026, 4, 9, 23, 59), now)).toBe('yesterday')
    expect(measurementDay(new Date(2026, 4, 3, 12, 0), now)).toBe('7 days ago')
  })

  it('is a date before that and for a time ahead', () => {
    expect(measurementDay(new Date(2026, 4, 2, 12, 0), now)).toBe('2026-05-02')
    expect(measurementDay(new Date(2026, 4, 12, 12, 0), now)).toBe('2026-05-12')
  })
})
