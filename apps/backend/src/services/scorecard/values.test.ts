import type { ScorecardSource } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  addMonths,
  exerciseRef,
  type MetricSample,
  type RecordCandidate,
  recordKey,
  type ScorecardInputs,
  sourceValue,
  windowStart,
} from './values.ts'

const d = (iso: string) => new Date(iso)
const AT = d('2026-06-15T12:00:00Z')

const metricInputs = (metric: string, samples: [string, number, string?][]): ScorecardInputs => ({
  metrics: new Map<string, MetricSample[]>([
    [metric, samples.map(([time, value, source]) => ({ source: source ?? 'manual', time: d(time), value }))],
  ]),
  records: new Map(),
})

const latest: ScorecardSource = { metric: 'vo2_max', pick: 'latest', type: 'metric' }
const best: ScorecardSource = { metric: 'vo2_max', pick: 'best', type: 'metric' }
const hang: ScorecardSource = { exercise_key: 'dead_hang', measure: 'max_time', type: 'record' }

const recordInputs = (source: ScorecardSource & { type: 'record' }, candidates: [string, number][]) => ({
  metrics: new Map(),
  records: new Map<string, RecordCandidate[]>([
    [
      recordKey(exerciseRef(source), source.measure),
      candidates.map(([time, value]) => ({ time: d(time), value })),
    ],
  ]),
})

describe('calendar months', () => {
  test('clamps to the end of a shorter month', () => {
    expect(windowStart(d('2026-03-31T10:00:00Z'), 1).toISOString()).toBe('2026-02-28T10:00:00.000Z')
    expect(addMonths(d('2024-01-31T00:00:00Z'), 1).toISOString()).toBe('2024-02-29T00:00:00.000Z')
    expect(addMonths(d('2026-01-15T00:00:00Z'), -13).toISOString()).toBe('2024-12-15T00:00:00.000Z')
  })

  test('the window excludes its start and includes `at`', () => {
    const at = d('2026-03-31T10:00:00Z')
    const inputs = metricInputs('vo2_max', [['2026-02-28T10:00:00Z', 40]])
    expect(sourceValue(latest, 'higher', 1, inputs, at)).toEqual({
      expired: { at: d('2026-02-28T10:00:00Z'), value: 40 },
    })
    const inside = metricInputs('vo2_max', [['2026-02-28T10:00:01Z', 41]])
    expect(sourceValue(latest, 'higher', 1, inside, at).value).toBe(41)
    const atAt = metricInputs('vo2_max', [['2026-03-31T10:00:00Z', 42]])
    expect(sourceValue(latest, 'higher', 1, atAt, at).value).toBe(42)
  })
})

describe('metric, latest', () => {
  test('the latest sample at or before `at` in the window, with when it expires', () => {
    const inputs = metricInputs('vo2_max', [
      ['2026-01-01T00:00:00Z', 45],
      ['2026-05-01T00:00:00Z', 44],
      ['2026-07-01T00:00:00Z', 50],
    ])
    expect(sourceValue(latest, 'higher', 12, inputs, AT)).toEqual({
      at: d('2026-05-01T00:00:00Z'),
      expires_at: d('2027-05-01T00:00:00Z'),
      value: 44,
    })
  })

  test('outside the window it is expired', () => {
    const inputs = metricInputs('vo2_max', [
      ['2024-01-01T00:00:00Z', 47],
      ['2025-01-01T00:00:00Z', 45],
    ])
    expect(sourceValue(latest, 'higher', 12, inputs, AT)).toEqual({
      expired: { at: d('2025-01-01T00:00:00Z'), value: 45 },
    })
  })

  test('nothing at all gives nothing', () => {
    expect(sourceValue(latest, 'higher', 12, { metrics: new Map(), records: new Map() }, AT)).toEqual({})
  })

  test('`sources` keeps only those sources', () => {
    const inputs = metricInputs('vo2_max', [
      ['2026-04-01T00:00:00Z', 44, 'garmin'],
      ['2026-05-01T00:00:00Z', 40, 'oura'],
    ])
    expect(sourceValue({ ...latest, sources: ['garmin'] }, 'higher', 12, inputs, AT).value).toBe(44)
  })

  test('a newest sample from a source the row does not allow is passed over for the allowed one before it', () => {
    const inputs = metricInputs('vo2_max', [
      ['2024-01-01T00:00:00Z', 40, 'garmin'],
      ['2026-04-01T00:00:00Z', 44, 'garmin'],
      ['2026-05-01T00:00:00Z', 50, 'oura'],
      ['2026-06-01T00:00:00Z', 51, 'oura'],
    ])
    expect(sourceValue({ ...latest, sources: ['garmin'] }, 'higher', 12, inputs, AT)).toEqual({
      at: d('2026-04-01T00:00:00Z'),
      expires_at: d('2027-04-01T00:00:00Z'),
      value: 44,
    })
    expect(sourceValue({ ...latest, sources: ['garmin'] }, 'higher', 1, inputs, AT)).toEqual({
      expired: { at: d('2026-04-01T00:00:00Z'), value: 44 },
    })
    expect(sourceValue({ ...latest, sources: ['polar'] }, 'higher', 12, inputs, AT)).toEqual({})
  })

  test('of samples sharing a timestamp, the one later in the list wins', () => {
    const inputs = metricInputs('vo2_max', [
      ['2026-05-01T00:00:00Z', 44, 'garmin'],
      ['2026-05-01T00:00:00Z', 46, 'oura'],
    ])
    expect(sourceValue(latest, 'higher', 12, inputs, AT).value).toBe(46)
    expect(sourceValue({ ...latest, sources: ['garmin'] }, 'higher', 12, inputs, AT).value).toBe(44)
  })

  test('`at` before the first sample gives nothing', () => {
    const inputs = metricInputs('vo2_max', [['2026-07-01T00:00:00Z', 50]])
    expect(sourceValue(latest, 'higher', 12, inputs, AT)).toEqual({})
    expect(sourceValue(best, 'higher', 12, inputs, AT)).toEqual({})
  })

  test('a sample exactly at the window start is outside it, one exactly at `at` inside', () => {
    const start = '2025-06-15T12:00:00Z'
    const onStart = metricInputs('vo2_max', [[start, 40]])
    expect(sourceValue(latest, 'higher', 12, onStart, AT)).toEqual({ expired: { at: d(start), value: 40 } })
    expect(sourceValue(best, 'higher', 12, onStart, AT)).toEqual({ expired: { at: d(start), value: 40 } })
    const both = metricInputs('vo2_max', [
      [start, 60],
      [AT.toISOString(), 41],
    ])
    expect(sourceValue(latest, 'higher', 12, both, AT).value).toBe(41)
    expect(sourceValue(best, 'higher', 12, both, AT).value).toBe(41)
  })
})

describe('metric, best', () => {
  test('the highest in the window, the later one on a tie', () => {
    const inputs = metricInputs('vo2_max', [
      ['2024-05-01T00:00:00Z', 60],
      ['2026-02-01T00:00:00Z', 48],
      ['2026-03-01T00:00:00Z', 48],
      ['2026-05-01T00:00:00Z', 44],
    ])
    expect(sourceValue(best, 'higher', 12, inputs, AT)).toMatchObject({
      at: d('2026-03-01T00:00:00Z'),
      value: 48,
    })
  })

  test('the lowest when lower is better', () => {
    const inputs = metricInputs('vo2_max', [
      ['2026-02-01T00:00:00Z', 58],
      ['2026-03-01T00:00:00Z', 55],
      ['2026-05-01T00:00:00Z', 61],
    ])
    expect(sourceValue(best, 'lower', 12, inputs, AT).value).toBe(55)
  })

  test('expired is the best before the window, the later on a tie', () => {
    const inputs = metricInputs('vo2_max', [
      ['2024-01-01T00:00:00Z', 50],
      ['2024-06-01T00:00:00Z', 50],
      ['2025-01-01T00:00:00Z', 45],
    ])
    expect(sourceValue(best, 'higher', 12, inputs, AT)).toEqual({
      expired: { at: d('2024-06-01T00:00:00Z'), value: 50 },
    })
  })
})

describe('record', () => {
  test('the best in the window, the later session on a tie, whatever `better` says', () => {
    const inputs = recordInputs(hang, [
      ['2026-02-01T00:00:00Z', 50],
      ['2026-03-01T00:00:00Z', 62],
      ['2026-04-01T00:00:00Z', 62],
      ['2026-05-01T00:00:00Z', 30],
    ])
    expect(sourceValue(hang, 'lower', 12, inputs, AT)).toEqual({
      at: d('2026-04-01T00:00:00Z'),
      expires_at: d('2027-04-01T00:00:00Z'),
      value: 62,
    })
  })

  test('expired is the best before the window', () => {
    const inputs = recordInputs(hang, [
      ['2024-02-01T00:00:00Z', 70],
      ['2025-03-01T00:00:00Z', 40],
    ])
    expect(sourceValue(hang, 'higher', 12, inputs, AT)).toEqual({
      expired: { at: d('2024-02-01T00:00:00Z'), value: 70 },
    })
  })

  test('a candidate exactly at the window start is outside it, one exactly at `at` inside', () => {
    const start = '2025-06-15T12:00:00Z'
    const inputs = recordInputs(hang, [
      [start, 90],
      [AT.toISOString(), 30],
    ])
    expect(sourceValue(hang, 'higher', 12, inputs, AT).value).toBe(30)
    expect(sourceValue(hang, 'higher', 12, recordInputs(hang, [[start, 90]]), AT)).toEqual({
      expired: { at: d(start), value: 90 },
    })
  })

  test('a name source reads the normalised name', () => {
    const source = { exercise_name: '  Ring Hang ', measure: 'max_time', type: 'record' } as const
    expect(exerciseRef(source)).toBe('name:ring hang')
  })
})
