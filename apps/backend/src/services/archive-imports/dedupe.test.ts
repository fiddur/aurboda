import { describe, expect, test } from 'vitest'

import type { TimeSeriesPoint } from '../../db/index.ts'

import { groupByMetricDay, planCumulativeImport } from './dedupe.ts'

const point = (iso: string, value: number, metric = 'steps'): TimeSeriesPoint => ({
  metric,
  source: 'google_health',
  time: new Date(iso),
  value,
})

describe('groupByMetricDay', () => {
  test('groups by metric and calendar day in the timezone, with the day as window', () => {
    const days = groupByMetricDay(
      [
        point('2024-03-01T22:30:00Z', 1),
        point('2024-03-01T23:30:00Z', 2),
        point('2024-03-01T10:00:00Z', 3),
        point('2024-03-01T10:00:00Z', 4, 'distance'),
      ],
      'Europe/Stockholm',
    )

    expect(
      days.map(({ day, end, metric, points, start }) => ({
        day,
        end,
        metric,
        start,
        values: points.map((p) => p.value),
      })),
    ).toEqual([
      {
        day: '2024-03-01',
        end: new Date('2024-03-01T22:59:59.999Z'),
        metric: 'steps',
        start: new Date('2024-02-29T23:00:00Z'),
        values: [1, 3],
      },
      {
        day: '2024-03-02',
        end: new Date('2024-03-02T22:59:59.999Z'),
        metric: 'steps',
        start: new Date('2024-03-01T23:00:00Z'),
        values: [2],
      },
      {
        day: '2024-03-01',
        end: new Date('2024-03-01T22:59:59.999Z'),
        metric: 'distance',
        start: new Date('2024-02-29T23:00:00Z'),
        values: [4],
      },
    ])
  })
})

describe('planCumulativeImport', () => {
  const days = () =>
    groupByMetricDay(
      [
        point('2024-03-01T10:00:00Z', 10),
        point('2024-03-02T10:00:00Z', 20),
        point('2024-03-03T10:00:00Z', 30),
      ],
      'UTC',
    )

  test('writes a day no trusted source has', () => {
    expect(planCumulativeImport('google_health', days(), [new Set(), new Set(), new Set()])).toEqual({
      dropped: 0,
      replace: [],
      write: days().flatMap((day) => day.points),
    })
  })

  test('leaves out a day another trusted source covers, whichever import source it is', () => {
    const present = [new Set(['health_connect_aggregate']), new Set(['aurboda']), new Set<string>()]
    for (const source of ['google_health', 'polar', 'withings', 'google_fit'] as const) {
      const plan = planCumulativeImport(source, days(), present)
      expect(plan.dropped).toBe(2)
      expect(plan.write.map((p) => p.value)).toEqual([30])
      expect(plan.replace).toEqual([])
    }
  })

  test('Google Health takes over the days of Google Fit, and Google Fit leaves the days of Google Health', () => {
    const present = [
      new Set(['google_fit']),
      new Set(['google_health']),
      new Set(['google_fit', 'google_health']),
    ]

    const health = planCumulativeImport('google_health', days(), present)
    expect(health.write.map((p) => p.value)).toEqual([10, 20, 30])
    expect(health.dropped).toBe(0)
    expect(health.replace).toEqual([
      {
        source: 'google_fit',
        windows: [days()[0], days()[2]].map(({ end, metric, start }) => ({ end, metric, start })),
      },
    ])

    const fit = planCumulativeImport('google_fit', days(), present)
    expect(fit.write.map((p) => p.value)).toEqual([10])
    expect(fit.dropped).toBe(2)
    expect(fit.replace).toEqual([])
  })

  test('Polar ranks between them: it takes over the days of Google Fit and leaves those of Google Health', () => {
    const present = [new Set(['google_fit']), new Set(['google_health']), new Set(['polar'])]
    const windowsOf = (...picked: ReturnType<typeof days>) =>
      picked.map(({ end, metric, start }) => ({ end, metric, start }))

    const polar = planCumulativeImport('polar', days(), present)
    expect(polar.write.map((p) => p.value)).toEqual([10, 30])
    expect(polar.dropped).toBe(1)
    expect(polar.replace).toEqual([{ source: 'google_fit', windows: windowsOf(days()[0]) }])

    const health = planCumulativeImport('google_health', days(), present)
    expect(health.write.map((p) => p.value)).toEqual([10, 20, 30])
    expect(health.replace).toEqual([
      { source: 'google_fit', windows: windowsOf(days()[0]) },
      { source: 'polar', windows: windowsOf(days()[2]) },
    ])

    const fit = planCumulativeImport('google_fit', days(), present)
    expect(fit.write.map((p) => p.value)).toEqual([10])
    expect(fit.dropped).toBe(2)
    expect(fit.replace).toEqual([])
  })

  test('Withings ranks after Polar and before Google Fit', () => {
    const present = [new Set(['google_fit']), new Set(['polar']), new Set(['withings'])]
    const windowsOf = (...picked: ReturnType<typeof days>) =>
      picked.map(({ end, metric, start }) => ({ end, metric, start }))

    const withings = planCumulativeImport('withings', days(), present)
    expect(withings.write.map((p) => p.value)).toEqual([10, 30])
    expect(withings.dropped).toBe(1)
    expect(withings.replace).toEqual([{ source: 'google_fit', windows: windowsOf(days()[0]) }])

    const polar = planCumulativeImport('polar', days(), present)
    expect(polar.write.map((p) => p.value)).toEqual([10, 20, 30])
    expect(polar.replace).toEqual([
      { source: 'google_fit', windows: windowsOf(days()[0]) },
      { source: 'withings', windows: windowsOf(days()[2]) },
    ])
  })

  test('with replace_own_days, the own points of a whole day it writes are replaced too', () => {
    const present = [new Set<string>(), new Set(['google_health']), new Set(['google_fit'])]
    const windowsOf = (...picked: ReturnType<typeof days>) =>
      picked.map(({ end, metric, start }) => ({ end, metric, start }))

    const plan = planCumulativeImport('polar', days(), present, {
      replace_own_days: ['2024-03-01', '2024-03-02', '2024-03-03'],
    })
    expect(plan.write.map((p) => p.value)).toEqual([10, 30])
    expect(plan.replace).toEqual([
      { source: 'polar', windows: windowsOf(days()[0], days()[2]) },
      { source: 'google_fit', windows: windowsOf(days()[2]) },
    ])

    expect(
      planCumulativeImport('polar', days(), present, { replace_own_days: ['2024-03-05'] }).replace,
    ).toEqual([{ source: 'google_fit', windows: windowsOf(days()[2]) }])
  })

  test('another trusted source wins over taking over a day', () => {
    const plan = planCumulativeImport('google_health', days().slice(0, 1), [
      new Set(['google_fit', 'health_connect_aggregate']),
    ])
    expect(plan).toEqual({ dropped: 1, replace: [], write: [] })
  })
})
