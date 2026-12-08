import type { ScorecardArea } from '@aurboda/api-spec'

import { fitnessScoreMetrics } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { ScorecardRecord, StrengthScoreInputAggregates, TimeSeriesPoint } from '../../db/index.ts'

import {
  FITNESS_SCORE_STATE_NAME,
  type FitnessScoreMetricDeps,
  refreshFitnessScoreMetric,
} from './refresh.ts'

const empty = { changed_at: null, count: 0 }

const strengthAggregates: StrengthScoreInputAggregates = {
  activities: { changed_at: '2026-06-01 07:00:00+00', count: 3 },
  item_value_aliases: empty,
  item_value_identities: empty,
  shared_exercises: empty,
  weight: { ...empty, deleted: 0 },
}

const vo2Area: ScorecardArea = {
  id: 'aerobic',
  name: 'Aerobic',
  rows: [
    {
      better: 'higher',
      id: 'vo2',
      name: 'VO2 max',
      reference: { per: 'bodyweight', value: 0.5 },
      source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
      window_months: 12,
    },
  ],
}

const hangArea: ScorecardArea = {
  id: 'strength',
  name: 'Strength',
  rows: [
    {
      better: 'higher',
      id: 'hang',
      name: 'Dead hang',
      reference: { value: 60 },
      source: { exercise_key: 'dead_hang', measure: 'max_time', type: 'record' },
      window_months: 12,
    },
  ],
}

const card = (areas: ScorecardArea[]): ScorecardRecord => ({
  areas,
  created_at: new Date('2026-05-01T00:00:00Z'),
  id: 'card',
  name: 'Mine',
  updated_at: new Date('2026-05-01T00:00:00Z'),
})

const now = new Date('2026-06-02T18:00:00Z')

const fakeDeps = (scorecard: ScorecardRecord | null, overrides: Partial<FitnessScoreMetricDeps> = {}) => {
  const calls = {
    aggregatesRead: [] as (readonly string[])[],
    loaded: [] as [Date, Date][],
    order: [] as string[],
    reconciled: [] as { metrics: readonly string[]; points: TimeSeriesPoint[]; source: string }[],
    strengthRead: 0,
  }
  let stored: string | null = null
  const deps: FitnessScoreMetricDeps = {
    catalogVersion: () => 'c1',
    expandActivityTypes: async (_user, types) => [...types, 'calisthenics'],
    getDerivedMetricStamp: async () => stored,
    getMetricChangeAggregates: async (_user, metrics) => {
      calls.aggregatesRead.push(metrics)
      return Object.fromEntries(metrics.map((m) => [m, { ...empty, deleted: 0 }]))
    },
    getScorecard: async () => scorecard,
    getStrengthScoreInputAggregates: async () => {
      calls.strengthRead += 1
      return strengthAggregates
    },
    getUserSettings: async () => ({ sex: 'male' }),
    getUserTimezone: async () => 'UTC',
    load: async (_user, _areas, at, loadNow) => {
      calls.loaded.push([at, loadNow])
      return {
        inputs: {
          metrics: new Map([
            ['vo2_max', [{ source: 'manual', time: new Date('2026-06-01T08:00:00Z'), value: 40 }]],
          ]),
          records: new Map(),
        },
        subjectAt: () => ({ bodyweight_kg: 80, sex: 'male' }),
        unitOf: () => undefined,
      }
    },
    reconcileTimeSeries: async (_user, source, metrics, points) => {
      calls.order.push('reconcile')
      calls.reconciled.push({ metrics, points, source })
      return { removed: 1, written: points.length }
    },
    setDerivedMetricStamp: async (_user, name, stamp) => {
      expect(name).toBe(FITNESS_SCORE_STATE_NAME)
      calls.order.push('stamp')
      stored = stamp
    },
    ...overrides,
  }
  return { calls, deps }
}

describe('refreshFitnessScoreMetric', () => {
  test('writes a point per day, stores the stamp after the reconcile, then skips without loading', async () => {
    const { calls, deps } = fakeDeps(card([vo2Area]))

    expect(await refreshFitnessScoreMetric('alice', deps, now)).toEqual({
      removed: 1,
      skipped: false,
      written: 2,
    })
    expect(calls.aggregatesRead).toEqual([['vo2_max', 'weight']])
    expect(calls.reconciled).toHaveLength(1)
    expect(calls.reconciled[0]?.source).toBe('aurboda')
    expect(calls.reconciled[0]?.metrics).toEqual(fitnessScoreMetrics)
    expect(calls.reconciled[0]?.points.map((p) => [p.metric, p.time.toISOString(), p.value])).toEqual([
      ['fitness_score', '2026-06-01T12:00:00.000Z', 100],
      ['fitness_score', '2026-06-02T12:00:00.000Z', 100],
    ])
    expect(calls.order).toEqual(['reconcile', 'stamp'])

    expect(await refreshFitnessScoreMetric('alice', deps, now)).toEqual({ skipped: true })
    expect(calls.loaded).toEqual([[now, now]])
    expect(calls.reconciled).toHaveLength(1)
  })

  test('without a scorecard it reconciles to no points and stores the stamp, reading no inputs', async () => {
    const { calls, deps } = fakeDeps(null)
    expect(await refreshFitnessScoreMetric('alice', deps, now)).toEqual({
      removed: 1,
      skipped: false,
      written: 0,
    })
    expect(calls.reconciled[0]?.points).toEqual([])
    expect(calls.reconciled[0]?.metrics).toEqual(fitnessScoreMetrics)
    expect(calls.order).toEqual(['reconcile', 'stamp'])
    expect(calls.loaded).toEqual([])
    expect(calls.aggregatesRead).toEqual([])
    expect(calls.strengthRead).toBe(0)
    expect(await refreshFitnessScoreMetric('alice', deps, now)).toEqual({ skipped: true })
  })

  test('the strength aggregates are read only when a row reads a record', async () => {
    const withoutRecords = fakeDeps(card([vo2Area]))
    await refreshFitnessScoreMetric('alice', withoutRecords.deps, now)
    expect(withoutRecords.calls.strengthRead).toBe(0)

    const withRecords = fakeDeps(card([vo2Area, hangArea]))
    await refreshFitnessScoreMetric('alice', withRecords.deps, now)
    expect(withRecords.calls.strengthRead).toBe(1)
  })

  test('recalculates when the scorecard changes, or on a new day', async () => {
    let scorecard = card([vo2Area])
    const { calls, deps } = fakeDeps(null, { getScorecard: async () => scorecard })
    await refreshFitnessScoreMetric('alice', deps, now)
    scorecard = { ...scorecard, updated_at: new Date('2026-06-02T10:00:00Z') }
    expect((await refreshFitnessScoreMetric('alice', deps, now)).skipped).toBe(false)
    expect((await refreshFitnessScoreMetric('alice', deps, new Date('2026-06-03T01:00:00Z'))).skipped).toBe(
      false,
    )
    expect(calls.reconciled).toHaveLength(3)
  })
})
