import type { QueryMetricsBucketedResponse } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { metricsToItems } from './metricsToItems'

type Metrics = NonNullable<QueryMetricsBucketedResponse['buckets']>[number]['metrics']

const at = (hour: number, minute: number) => new Date(2026, 11, 28, hour, minute).toISOString()

const dayOf = (metrics: Metrics): QueryMetricsBucketedResponse => ({
  buckets: [{ end: at(23, 59), metrics, start: at(0, 0) }],
  success: true,
})

const options = { multiDay: false, timeFiltered: false }

const one = (metrics: Metrics, extra: Partial<Parameters<typeof metricsToItems>[1]> = {}) =>
  metricsToItems(dayOf(metrics), { ...options, ...extra })[0]

describe('metricsToItems', () => {
  test('several measurements show their span, range and count, and open the day', () => {
    const item = one({
      hrv_rmssd: {
        avg: 45.2,
        count: 24,
        first_time: at(0, 0),
        last_time: at(23, 0),
        max: 51.9,
        min: 42.5,
      },
    })
    expect(item).toMatchObject({
      detail: '00:00 – 23:00 · 42.5–51.9 ms · 24 measurements',
      href: '/metric/hrv_rmssd?date=2026-12-28',
      label: 'HRV (RMSSD)',
    })
    expect(item.end).toEqual(new Date(at(23, 0)))
  })

  test('a single measurement shows its time and value', () => {
    const item = one({
      weight: { avg: 78.46, count: 1, first_time: at(7, 12), last_time: at(7, 12), max: 78.46, min: 78.46 },
    })
    expect(item.detail).toBe('07:12 · 78.46 kg')
    expect(item.end).toBeUndefined()
  })

  test('equal measurements show the value once', () => {
    expect(
      one({ weight: { avg: 78, count: 2, first_time: at(7, 0), last_time: at(8, 0), max: 78, min: 78 } })
        .detail,
    ).toBe('07:00 – 08:00 · 78 kg · 2 measurements')
  })

  test('a metric that adds up shows the total', () => {
    expect(
      one({
        steps: {
          avg: 10315,
          count: 1,
          first_time: at(1, 0),
          last_time: at(1, 0),
          max: 10315,
          min: 10315,
          sum: 10315,
        },
      }).detail,
    ).toBe('01:00 · 10315 · 1 measurement')
  })

  test('a custom metric has its unit, and a name of the catalogue is used', () => {
    const stats = { avg: 7, count: 1, first_time: at(14, 32), last_time: at(14, 32), max: 7, min: 7 }
    const customMetrics = [{ name: 'mood', unit: 'score' }]
    expect(one({ mood: stats }, { customMetrics })).toMatchObject({
      detail: '14:32 · 7 score',
      label: 'Mood',
    })
    const catalogEntries = [{ display_name: 'LDL cholesterol', name: 'ldl_cholesterol' }]
    expect(one({ ldl_cholesterol: stats }, { catalogEntries }).label).toBe('LDL cholesterol')
  })

  test('with a time filter the link goes to the minute', () => {
    const stats = { avg: 7, count: 1, first_time: at(14, 32), last_time: at(14, 32), max: 7, min: 7 }
    expect(one({ weight: stats }, { timeFiltered: true }).href).toBe(
      '/metric/weight?date=2026-12-28&time=14%3A32',
    )
  })
})
