import { describe, expect, it } from 'vitest'

import {
  measurementFiltersOf,
  noMeasurementsText,
  untilOf,
  withMeasurementFilters,
} from './measurementFilters'

describe('measurementFiltersOf', () => {
  it('reads the filters', () => {
    expect(measurementFiltersOf({ date: '2026-05-03', source: 'oura', time: '14:30' })).toEqual({
      date: '2026-05-03',
      source: 'oura',
      time: '14:30',
    })
    expect(measurementFiltersOf({ embed: '1' })).toEqual({})
  })

  it('leaves out what is no date or time, and a time without a date', () => {
    expect(measurementFiltersOf({ date: '2026-13-45', time: '14:30' })).toEqual({})
    expect(measurementFiltersOf({ date: 'yesterday' })).toEqual({})
    expect(measurementFiltersOf({ date: '2026-05-03', time: '25:00' })).toEqual({ date: '2026-05-03' })
    expect(measurementFiltersOf({ time: '14:30' })).toEqual({})
  })
})

describe('withMeasurementFilters', () => {
  it('sets and clears the filters and keeps other parameters', () => {
    expect(withMeasurementFilters('/metric/weight?embed=1#measurements', { date: '2026-05-03' })).toBe(
      '/metric/weight?embed=1&date=2026-05-03',
    )
    expect(withMeasurementFilters('/metric/weight?date=2026-05-03&time=14%3A30&embed=1', {})).toBe(
      '/metric/weight?embed=1',
    )
    expect(withMeasurementFilters('/metric/weight?date=2026-05-03&time=14%3A30', { source: 'oura' })).toBe(
      '/metric/weight?source=oura',
    )
  })

  it('drops the time with the date', () => {
    expect(withMeasurementFilters('/metric/weight', { time: '14:30' })).toBe('/metric/weight')
  })
})

describe('untilOf', () => {
  it('is the end of the local day or minute', () => {
    expect(untilOf({ date: '2026-05-03' })).toBe(new Date(2026, 4, 3, 23, 59, 59, 999).toISOString())
    expect(untilOf({ date: '2026-05-03', time: '14:30' })).toBe(
      new Date(2026, 4, 3, 14, 30, 59, 999).toISOString(),
    )
    expect(untilOf({ source: 'oura' })).toBeUndefined()
  })
})

describe('noMeasurementsText', () => {
  it('names the filters that leave nothing', () => {
    const label = (source: string) => source.toUpperCase()
    expect(noMeasurementsText({}, label)).toBe('No measurements yet.')
    expect(noMeasurementsText({ date: '2026-05-03', source: 'oura', time: '14:30' }, label)).toBe(
      'No measurements from OURA up to 2026-05-03 14:30.',
    )
  })
})
