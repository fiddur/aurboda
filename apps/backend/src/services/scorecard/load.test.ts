import type {
  ScorecardArea,
  ScorecardRow,
  StoredExerciseCatalogEntry,
  StoredMetricCatalog,
} from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type { ExerciseSession } from '../queries/muscle-group-history.ts'

import { loadScorecardInputs, type ScorecardLoadDeps } from './load.ts'
import { exerciseRef, recordKey } from './values.ts'

const AT = new Date('2026-06-15T12:00:00Z')
const NOW = new Date('2026-07-01T00:00:00Z')

const row = (id: string, overrides: Partial<ScorecardRow>): ScorecardRow => ({
  better: 'higher',
  id,
  name: id,
  source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
  window_months: 12,
  ...overrides,
})

const areas = (...rows: ScorecardRow[]): ScorecardArea[] => [{ id: 'a', name: 'A', rows }]

const session = (
  start: string,
  items: Record<string, unknown>[],
  activity_type = 'strength_training',
): ExerciseSession => ({
  activity_type,
  id: start,
  items,
  start_time: new Date(start),
})

const entry = (key: string) => ({ key }) as StoredExerciseCatalogEntry

const fakeDeps = (sessions: ExerciseSession[] = [], overrides: Partial<ScorecardLoadDeps> = {}) => {
  const deps: ScorecardLoadDeps = {
    getCustomMetricDefinitions: vi.fn(async () => [
      {
        aggregation: 'avg' as const,
        description: '',
        include_in_daily_summary: false,
        name: 'grip',
        unit: 'lbs',
      },
    ]),
    getTimeSeriesWithSource: vi.fn(async (_user: string, metric: string) => [
      { source: 'manual', time: new Date('2026-05-01T00:00:00Z'), value: metric === 'height' ? 1.8 : 80 },
    ]),
    getUserSettings: vi.fn(async () => ({ sex: 'male' as const })),
    loadSessions: vi.fn(async () => ({
      data: {
        key: 'exercise',
        resolverOf: () => (value: string) =>
          ['dead hang', 'hang from bar'].includes(value.toLowerCase()) ? entry('dead_hang') : undefined,
        sessions,
      },
      success: true as const,
    })),
    metricCatalog: () =>
      ({
        entries: [{ aliases: [], display_name: 'Broad jump', name: 'broad_jump', unit: 'cm' }],
      }) as unknown as StoredMetricCatalog,
    ...overrides,
  }
  return deps
}

describe('loadScorecardInputs', () => {
  test('reads each referenced metric once, up to `at`, and no sessions without a record row', async () => {
    const deps = fakeDeps()
    const loaded = await loadScorecardInputs(
      'alice',
      areas(
        row('a', {}),
        row('b', { source: { metric: 'vo2_max', pick: 'best', type: 'metric' } }),
        row('c', {
          paired_source: { metric: 'grip_r', pick: 'best', type: 'metric' },
          source: { metric: 'grip', pick: 'best', type: 'metric' },
        }),
      ),
      AT,
      NOW,
      deps,
    )
    const metrics = vi.mocked(deps.getTimeSeriesWithSource).mock.calls.map((c) => c[1])
    expect(metrics.toSorted()).toEqual(['grip', 'grip_r', 'vo2_max'])
    for (const call of vi.mocked(deps.getTimeSeriesWithSource).mock.calls) expect(call[3]).toEqual(AT)
    expect(deps.loadSessions).not.toHaveBeenCalled()
    expect([...loaded.inputs.metrics.keys()].toSorted()).toEqual(['grip', 'grip_r', 'vo2_max'])
    expect(loaded.subjectAt(AT)).toEqual({ sex: 'male' })
  })

  test('height and weight only when a level is relative to them, height in cm', async () => {
    const deps = fakeDeps()
    const loaded = await loadScorecardInputs(
      'alice',
      areas(
        row('a', { reference: { per: 'height', value: 1 } }),
        row('b', { minimum: { per: 'bodyweight', value: 1 } }),
      ),
      AT,
      NOW,
      deps,
    )
    const calls = vi.mocked(deps.getTimeSeriesWithSource).mock.calls
    expect(calls.find((c) => c[1] === 'height')?.[3]).toEqual(NOW)
    expect(loaded.subjectAt(AT)).toEqual({ bodyweight_kg: 80, height_cm: 180, sex: 'male' })
  })

  test('height and bodyweight are the latest at or before each moment asked for', async () => {
    const deps = fakeDeps([], {
      getTimeSeriesWithSource: vi.fn(async (_user: string, metric: string) =>
        metric === 'weight'
          ? [
              { source: 'manual', time: new Date('2026-01-01T00:00:00Z'), value: 90 },
              { source: 'manual', time: new Date('2026-05-01T00:00:00Z'), value: 80 },
            ]
          : [{ source: 'manual', time: new Date('2026-01-01T00:00:00Z'), value: 1.8 }],
      ),
    })
    const { subjectAt } = await loadScorecardInputs(
      'alice',
      areas(row('a', { reference: { per: 'bodyweight', value: 1 } })),
      AT,
      NOW,
      deps,
    )
    expect(subjectAt(new Date('2026-03-01T00:00:00Z')).bodyweight_kg).toBe(90)
    expect(subjectAt(AT).bodyweight_kg).toBe(80)
  })

  test('with a start reads results from then on, and all of the heights and weights', async () => {
    const deps = fakeDeps()
    const from = new Date('2026-01-01T00:00:00Z')
    const { subjectChanges } = await loadScorecardInputs(
      'alice',
      areas(row('a', { reference: { per: 'bodyweight', value: 1 } })),
      AT,
      NOW,
      deps,
      from,
    )
    const starts = vi
      .mocked(deps.getTimeSeriesWithSource)
      .mock.calls.map(([, metric, start]) => [metric, start])
    expect(starts).toEqual([
      ['vo2_max', from],
      ['weight', new Date(0)],
    ])
    expect(subjectChanges.length).toBeGreaterThan(0)
  })

  test('units: built-in, custom, catalogue, record measure', async () => {
    const { unitOf } = await loadScorecardInputs('alice', areas(row('a', {})), AT, NOW, fakeDeps())
    const metric = (name: string) => row('x', { source: { metric: name, pick: 'latest', type: 'metric' } })
    expect(unitOf(metric('vo2_max'))).toBe('mL/kg/min')
    expect(unitOf(metric('grip'))).toBe('lbs')
    expect(unitOf(metric('broad_jump'))).toBe('cm')
    expect(unitOf(metric('nothing'))).toBeUndefined()
    expect(unitOf(row('x', { source: { exercise_key: 'plank', measure: 'max_time', type: 'record' } }))).toBe(
      's',
    )
  })

  test('record rows: one load of the strength sessions, matched by resolver or normalised name, warmups left out', async () => {
    const byKey = { exercise_key: 'dead_hang', measure: 'max_time', type: 'record' } as const
    const byName = { exercise_name: 'Ring Row', measure: 'max_reps', type: 'record' } as const
    const e1rm = { exercise_name: 'ring row', measure: 'e1rm', type: 'record' } as const
    const deps = fakeDeps([
      session('2026-03-01T00:00:00Z', [
        { exercise: 'Hang from bar', time: 45 },
        { exercise: 'Hang from bar', set_type: 'warmup', time: 90 },
        { exercise: ' RING ROW ', reps: 12, weight: 10 },
        { exercise: 'Push-up', reps: 30 },
      ]),
      session('2026-01-01T00:00:00Z', [{ exercise: 'Dead Hang', time: 30 }], 'calisthenics'),
    ])
    const loaded = await loadScorecardInputs(
      'alice',
      areas(row('a', { source: byKey }), row('b', { source: byName }), row('c', { source: e1rm })),
      AT,
      NOW,
      deps,
    )
    expect(deps.loadSessions).toHaveBeenCalledTimes(1)
    expect(deps.loadSessions).toHaveBeenCalledWith('alice', 'strength_training', 'sets.exercise', {
      end: AT,
      start: new Date(0),
    })
    const values = (source: typeof byKey | typeof byName | typeof e1rm) =>
      loaded.inputs.records.get(recordKey(exerciseRef(source), source.measure))?.map((c) => c.value)
    expect(values(byKey)).toEqual([30, 45])
    expect(values(byName)).toEqual([12])
    expect(values(e1rm)).toEqual([14])
    expect(loaded.inputs.records.size).toBe(4)
  })
})
