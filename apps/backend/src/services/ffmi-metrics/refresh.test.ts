import { ffmiMetrics } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { FfmiInputAggregates, TimeSeriesPoint } from '../../db/index.ts'
import type { SourcedSample } from './series.ts'

import { FFMI_STATE_NAME, type FfmiMetricsDeps, refreshFfmiMetrics } from './refresh.ts'

const empty = { changed_at: null, count: 0, deleted: 0 }

const aggregates: FfmiInputAggregates = {
  body_fat: { changed_at: '2026-06-01 07:00:00+00', count: 1, deleted: 0 },
  height: { changed_at: '2026-01-01 00:00:00+00', count: 1, deleted: 0 },
  lean_body_mass: empty,
  weight: { changed_at: '2026-06-01 06:00:00+00', count: 1, deleted: 0 },
}

const series: Record<string, [Date, number][]> = {
  height: [[new Date('2026-01-01T00:00:00Z'), 1.9]],
  weight: [[new Date('2026-06-01T06:00:00Z'), 96]],
}

const sourced: Record<string, SourcedSample[]> = {
  body_fat: [
    { source: 'lab_report', time: new Date('2026-06-01T07:00:00Z'), value: 20 },
    { source: 'scale', time: new Date('2026-06-01T08:00:00Z'), value: 25 },
  ],
  lean_body_mass: [],
}

const now = new Date('2026-06-02T18:00:00Z')

const fakeDeps = (overrides: Partial<FfmiMetricsDeps> = {}) => {
  const calls = {
    reconciled: [] as { metrics: readonly string[]; points: TimeSeriesPoint[]; source: string }[],
    seriesRead: [] as { end: Date; metric: string; start: Date }[],
    stamps: [] as { name: string; stamp: string }[],
  }
  let stored: string | null = null
  const deps: FfmiMetricsDeps = {
    getDerivedMetricStamp: async () => stored,
    getInputAggregates: async () => aggregates,
    getTimeSeries: async (_user, metric, start, end) => {
      calls.seriesRead.push({ end, metric, start })
      return series[metric] ?? []
    },
    getTimeSeriesWithSource: async (_user, metric, start, end) => {
      calls.seriesRead.push({ end, metric, start })
      return sourced[metric] ?? []
    },
    getUserSettings: async () => ({ ffmi_ignored_sources: ['scale'] }),
    getUserTimezone: async () => 'UTC',
    reconcileTimeSeries: async (_user, source, metrics, points) => {
      calls.reconciled.push({ metrics, points, source })
      return { removed: 0, written: points.length }
    },
    setDerivedMetricStamp: async (_user, name, stamp) => {
      calls.stamps.push({ name, stamp })
      stored = stamp
    },
    ...overrides,
  }
  return { calls, deps }
}

describe('refreshFfmiMetrics', () => {
  test('leaves out the ignored sources, stores the stamp, then skips while nothing changed', async () => {
    const { calls, deps } = fakeDeps()

    expect(await refreshFfmiMetrics('alice', deps, now)).toEqual({ removed: 0, skipped: false, written: 2 })
    expect(calls.seriesRead.map((r) => r.metric).toSorted()).toEqual([
      'body_fat',
      'height',
      'lean_body_mass',
      'weight',
    ])
    expect(calls.seriesRead.every((r) => r.start.getTime() === 0 && r.end === now)).toBe(true)
    expect(calls.reconciled).toHaveLength(1)
    expect(calls.reconciled[0]?.source).toBe('aurboda')
    expect(calls.reconciled[0]?.metrics).toEqual(ffmiMetrics)
    expect(calls.reconciled[0]?.points.map((p) => [p.metric, p.time.toISOString(), p.value])).toEqual([
      ['ffmi', '2026-06-01T07:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T07:00:00.000Z', 20.66],
    ])
    expect(calls.stamps.map((s) => s.name)).toEqual([FFMI_STATE_NAME])

    const reads = calls.seriesRead.length
    expect(await refreshFfmiMetrics('alice', deps, now)).toEqual({ skipped: true })
    expect(calls.seriesRead).toHaveLength(reads)
    expect(calls.reconciled).toHaveLength(1)
  })

  test('uses every source when no source is ignored', async () => {
    const { calls, deps } = fakeDeps({ getUserSettings: async () => null })
    await refreshFfmiMetrics('alice', deps, now)
    expect(calls.reconciled[0]?.points.map((p) => [p.metric, p.time.toISOString(), p.value])).toEqual([
      ['ffmi', '2026-06-01T08:00:00.000Z', 19.94],
      ['ffmi_normalized', '2026-06-01T08:00:00.000Z', 19.33],
    ])
  })

  test('recalculates when an input, the time zone or the ignored sources change, storing the new stamp', async () => {
    const { calls, deps } = fakeDeps()
    await refreshFfmiMetrics('alice', deps, now)
    deps.getInputAggregates = async () => ({
      ...aggregates,
      weight: { changed_at: 'x', count: 2, deleted: 0 },
    })
    await refreshFfmiMetrics('alice', deps, now)
    deps.getUserTimezone = async () => 'Europe/Stockholm'
    await refreshFfmiMetrics('alice', deps, now)
    deps.getUserSettings = async () => ({ ffmi_ignored_sources: [] })
    await refreshFfmiMetrics('alice', deps, now)
    expect(calls.reconciled).toHaveLength(4)
    expect(new Set(calls.stamps.map((s) => s.stamp)).size).toBe(4)
  })

  test('without a height it reconciles to no rows, removing earlier values', async () => {
    const { calls, deps } = fakeDeps({
      getTimeSeries: async (_user, metric) => (metric === 'height' ? [] : (series[metric] ?? [])),
      reconcileTimeSeries: async (_user, source, metrics, points) => {
        calls.reconciled.push({ metrics, points, source })
        return { removed: 2, written: 0 }
      },
    })
    expect(await refreshFfmiMetrics('alice', deps, now)).toEqual({ removed: 2, skipped: false, written: 0 })
    expect(calls.reconciled[0]?.points).toEqual([])
    expect(calls.reconciled[0]?.metrics).toEqual(ffmiMetrics)
    expect(calls.stamps).toHaveLength(1)
  })
})
