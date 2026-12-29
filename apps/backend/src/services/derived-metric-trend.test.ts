import { describe, expect, test } from 'vitest'

import { contextualHrvDailyValues, hrZoneDailyValues } from './derived-metric-trend.ts'

const secs = { 0: 10, 1: 20, 2: 30, 3: 40, 4: 50, 5: 60 }

describe('hrZoneDailyValues', () => {
  const rows = [
    { bucket_start: new Date('2026-03-27T23:00:00Z'), sample_count: 7, secs },
    { bucket_start: new Date('2026-03-29T22:00:00Z'), sample_count: 3, secs: { ...secs, 2: 0 } },
  ]

  test("gives the zone's seconds on each local day, for a sum and a mean alike", () => {
    const expected = [
      ['2026-03-28', 30],
      ['2026-03-30', 0],
    ]
    for (const aggregation of ['mean', 'sum'] as const) {
      expect([...hrZoneDailyValues(rows, 'hr_zone_2_sec', aggregation, 'Europe/Stockholm')]).toEqual(expected)
    }
    expect(hrZoneDailyValues(rows, 'hr_zone_5_sec', 'sum', 'Europe/Stockholm').get('2026-03-28')).toBe(60)
  })

  test('counts the heart-rate samples', () => {
    expect([...hrZoneDailyValues(rows, 'hr_zone_2_sec', 'count', 'Europe/Stockholm').values()]).toEqual([
      7, 3,
    ])
  })
})

describe('contextualHrvDailyValues', () => {
  const samples: [Date, number][] = [
    [new Date('2026-03-28T22:30:00Z'), 20],
    [new Date('2026-03-28T23:30:00Z'), 40],
    [new Date('2026-03-29T21:30:00Z'), 60],
  ]

  test.each([
    { aggregation: 'mean', values: [20, 50] },
    { aggregation: 'sum', values: [20, 100] },
    { aggregation: 'count', values: [1, 2] },
  ] as const)('$aggregation of the samples of each local day', ({ aggregation, values }) => {
    const daily = contextualHrvDailyValues(samples, 'hrv_sleep', aggregation, 'Europe/Stockholm')
    expect([...daily]).toEqual([
      ['2026-03-28', values[0]],
      ['2026-03-29', values[1]],
    ])
  })
})
