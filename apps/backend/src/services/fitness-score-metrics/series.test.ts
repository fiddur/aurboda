import type { ScorecardArea, ScorecardRow } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { MetricSample, ScorecardInputs } from '../scorecard/values.ts'

import { fitnessScorePoints } from './series.ts'

const d = (iso: string) => new Date(iso)

const row = (overrides: Partial<ScorecardRow>): ScorecardRow => ({
  better: 'higher',
  id: 'vo2',
  name: 'VO2 max',
  reference: { value: 50 },
  source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
  window_months: 1,
  ...overrides,
})

const definition = (...rows: ScorecardRow[]): { areas: ScorecardArea[] } => ({
  areas: [{ id: 'a', name: 'A', rows }],
})

const inputsOf = (metric: string, samples: [string, number][]): ScorecardInputs => ({
  metrics: new Map<string, MetricSample[]>([
    [metric, samples.map(([time, value]) => ({ source: 'manual', time: d(time), value }))],
  ]),
  records: new Map(),
})

const nobody = () => ({})

const rows = (...args: Parameters<typeof fitnessScorePoints>) =>
  fitnessScorePoints(...args).map((p) => [p.time.toISOString(), p.value])

describe('fitnessScorePoints', () => {
  test('from the day of the first result, at local noon, until the result leaves its window; today at now', () => {
    const inputs = inputsOf('vo2_max', [
      ['2026-06-03T08:00:00Z', 50],
      ['2026-07-05T09:00:00Z', 25],
    ])
    const points = fitnessScorePoints(definition(row({})), inputs, nobody, d('2026-07-05T09:30:40Z'), 'UTC')
    expect(points[0]).toEqual({
      metric: 'fitness_score',
      source: 'aurboda',
      time: d('2026-06-03T12:00:00Z'),
      unit: 'points',
      value: 100,
    })
    const byTime = points.map((p) => [p.time.toISOString(), p.value])
    expect(byTime).toHaveLength(31)
    expect(byTime.at(-2)).toEqual(['2026-07-02T12:00:00.000Z', 100])
    expect(byTime.at(-1)).toEqual(['2026-07-05T09:30:00.000Z', 50])
  })

  test('the first day is the local day of the first result', () => {
    const inputs = inputsOf('vo2_max', [['2026-06-01T23:30:00Z', 50]])
    expect(rows(definition(row({})), inputs, nobody, d('2026-06-02T15:00:00Z'), 'Europe/Stockholm')).toEqual([
      ['2026-06-02T10:00:00.000Z', 100],
    ])
    expect(rows(definition(row({})), inputs, nobody, d('2026-06-02T15:00:00Z'), 'UTC')).toEqual([
      ['2026-06-01T12:00:00.000Z', 100],
      ['2026-06-02T12:00:00.000Z', 100],
    ])
  })

  test('a newer result changes the score from its own day', () => {
    const inputs = inputsOf('vo2_max', [
      ['2026-06-01T08:00:00Z', 50],
      ['2026-06-02T20:00:00Z', 40],
    ])
    expect(rows(definition(row({})), inputs, nobody, d('2026-06-03T15:00:00Z'), 'UTC')).toEqual([
      ['2026-06-01T12:00:00.000Z', 100],
      ['2026-06-02T12:00:00.000Z', 80],
      ['2026-06-03T12:00:00.000Z', 80],
    ])
  })

  test('a reference per bodyweight follows the weight of each day', () => {
    const inputs = inputsOf('leg_extension', [['2026-06-01T08:00:00Z', 80]])
    const legs = row({
      id: 'legs',
      reference: { per: 'bodyweight', value: 1 },
      source: { metric: 'leg_extension', pick: 'best', type: 'metric' },
      window_months: 12,
    })
    const subjectAt = (at: Date) => ({ bodyweight_kg: at < d('2026-06-03T00:00:00Z') ? 80 : 100 })
    expect(rows(definition(legs), inputs, subjectAt, d('2026-06-04T15:00:00Z'), 'UTC')).toEqual([
      ['2026-06-01T12:00:00.000Z', 100],
      ['2026-06-02T12:00:00.000Z', 100],
      ['2026-06-03T12:00:00.000Z', 80],
      ['2026-06-04T12:00:00.000Z', 80],
    ])
  })

  test('no inputs means no points', () => {
    const now = d('2026-06-04T15:00:00Z')
    expect(
      fitnessScorePoints(definition(row({})), { metrics: new Map(), records: new Map() }, nobody, now, 'UTC'),
    ).toEqual([])
    expect(fitnessScorePoints(definition(row({})), inputsOf('vo2_max', []), nobody, now, 'UTC')).toEqual([])
  })
})
