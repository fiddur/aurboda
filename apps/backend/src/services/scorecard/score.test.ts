import type { ScorecardArea, ScorecardRow } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { MetricSample, ScorecardInputs } from './values.ts'

import { areaScore, computeRow, computeScorecard, pointsFor, resolveLevel } from './score.ts'

const AT = new Date('2026-06-15T12:00:00Z')

const inputs = (series: Record<string, [string, number][]>): ScorecardInputs => ({
  metrics: new Map(
    Object.entries(series).map(([metric, samples]): [string, MetricSample[]] => [
      metric,
      samples.map(([time, value]) => ({ source: 'manual', time: new Date(time), value })),
    ]),
  ),
  records: new Map(),
})

const row = (overrides: Partial<ScorecardRow> = {}): ScorecardRow => ({
  better: 'higher',
  id: 'r',
  name: 'Row',
  source: { metric: 'm', pick: 'latest', type: 'metric' },
  window_months: 12,
  ...overrides,
})

describe('resolveLevel', () => {
  test('a plain value', () => {
    expect(resolveLevel({ value: 60 }, {})).toEqual({ missing: [], value: 60 })
  })

  test('by sex, falling back to value', () => {
    const level = { female: 30, male: 50, value: 40 }
    expect(resolveLevel(level, { sex: 'female' }).value).toBe(30)
    expect(resolveLevel(level, { sex: 'male' }).value).toBe(50)
    expect(resolveLevel(level, {})).toEqual({ missing: [], value: 40 })
    expect(resolveLevel({ male: 40 }, { sex: 'female' })).toEqual({ missing: [] })
  })

  test('missing sex', () => {
    expect(resolveLevel({ female: 30, male: 50 }, {})).toEqual({ missing: ['sex'] })
  })

  test('per height in cm and per bodyweight in kg', () => {
    expect(resolveLevel({ per: 'height', value: 1 }, { height_cm: 180 }).value).toBe(180)
    expect(resolveLevel({ per: 'bodyweight', value: 1.5 }, { bodyweight_kg: 80 }).value).toBe(120)
    expect(resolveLevel({ per: 'height', value: 1 }, {})).toEqual({ missing: ['height'] })
    expect(resolveLevel({ per: 'bodyweight', value: 1 }, {})).toEqual({ missing: ['bodyweight'] })
    expect(resolveLevel({ male: 1, per: 'bodyweight' }, {})).toEqual({ missing: ['sex', 'bodyweight'] })
  })
})

describe('pointsFor', () => {
  test('higher is better: value ÷ reference', () => {
    expect(pointsFor(45, 60, 'higher', undefined)).toBe(75)
    expect(pointsFor(5, 0, 'higher', undefined)).toBeUndefined()
  })

  test('lower is better: reference ÷ value, the cap at or below 0', () => {
    expect(pointsFor(75, 60, 'lower', undefined)).toBe(80)
    expect(pointsFor(0, 60, 'lower', undefined)).toBe(200)
    expect(pointsFor(-3, 60, 'lower', undefined)).toBe(200)
  })

  test('with a zero point, a line through it and the reference, either way', () => {
    expect(pointsFor(80, 60, 'lower', 100)).toBe(50)
    expect(pointsFor(110, 60, 'lower', 100)).toBe(0)
    expect(pointsFor(15, 20, 'higher', 10)).toBe(50)
    expect(pointsFor(5, 20, 'higher', 10)).toBe(0)
    expect(pointsFor(20, 20, 'higher', 20)).toBeUndefined()
  })

  test('clamped to 0..200 and rounded', () => {
    expect(pointsFor(500, 60, 'higher', undefined)).toBe(200)
    expect(pointsFor(-5, 60, 'higher', undefined)).toBe(0)
    expect(pointsFor(1, 3, 'higher', undefined)).toBe(33)
  })
})

describe('computeRow', () => {
  test('no reference: the value and no points', () => {
    const computed = computeRow(row(), inputs({ m: [['2026-05-01T00:00:00Z', 42]] }), {}, AT, () => 'kg')
    expect(computed).toMatchObject({ unit: 'kg', value: 42 })
    expect(computed.points).toBeUndefined()
    expect(computed.reference_value).toBeUndefined()
  })

  test('reference, minimum and below_minimum, rounded to 2 decimals', () => {
    const computed = computeRow(
      row({ minimum: { per: 'height', value: 0.3333 }, reference: { per: 'height', value: 1.00001 } }),
      inputs({ m: [['2026-05-01T00:00:00Z', 50]] }),
      { height_cm: 180 },
      AT,
    )
    expect(computed).toMatchObject({
      below_minimum: true,
      minimum_value: 59.99,
      points: 28,
      reference_value: 180,
    })
  })

  test('below_minimum with lower is better', () => {
    const r = row({ better: 'lower', minimum: { value: 70 }, reference: { value: 60 } })
    expect(computeRow(r, inputs({ m: [['2026-05-01T00:00:00Z', 75]] }), {}, AT).below_minimum).toBe(true)
    expect(computeRow(r, inputs({ m: [['2026-05-01T00:00:00Z', 65]] }), {}, AT).below_minimum).toBeUndefined()
  })

  describe('minimum_points', () => {
    const at = (r: ScorecardRow) => computeRow(r, inputs({ m: [['2026-05-01T00:00:00Z', 50]] }), {}, AT)

    test('higher is better: minimum ÷ reference', () => {
      expect(at(row({ minimum: { value: 40 }, reference: { value: 60 } })).minimum_points).toBe(67)
    })

    test('lower is better: reference ÷ minimum', () => {
      const r = row({ better: 'lower', minimum: { value: 75 }, reference: { value: 60 } })
      expect(at(r).minimum_points).toBe(80)
    })

    test('with zero_at, on the line through it and the reference', () => {
      const r = row({ better: 'lower', minimum: { value: 80 }, reference: { value: 60 }, zero_at: 100 })
      expect(at(r).minimum_points).toBe(50)
    })

    test('absent without a reference, present even without a value', () => {
      expect(at(row({ minimum: { value: 40 } })).minimum_points).toBeUndefined()
      const noValue = computeRow(
        row({ minimum: { value: 40 }, reference: { value: 60 } }),
        inputs({}),
        {},
        AT,
      )
      expect(noValue.minimum_points).toBe(67)
    })
  })

  test('reports what the levels lack', () => {
    const computed = computeRow(
      row({ minimum: { male: 40 }, reference: { per: 'bodyweight', value: 1 } }),
      inputs({ m: [['2026-05-01T00:00:00Z', 50]] }),
      {},
      AT,
    )
    expect(computed.missing).toEqual(['bodyweight', 'sex'])
    expect(computed.points).toBeUndefined()
  })

  test('an expired result has no value and no points', () => {
    const computed = computeRow(
      row({ reference: { value: 50 } }),
      inputs({ m: [['2024-01-01T00:00:00Z', 50]] }),
      {},
      AT,
    )
    expect(computed.value).toBeUndefined()
    expect(computed.points).toBeUndefined()
    expect(computed.expired).toEqual({ at: '2024-01-01T00:00:00.000Z', value: 50 })
  })

  describe('pairing', () => {
    const paired = row({
      paired_source: { metric: 'right', pick: 'best', type: 'metric' },
      reference: { value: 50 },
      source: { metric: 'left', pick: 'best', type: 'metric' },
    })

    test('the weaker side, both sides and their difference', () => {
      const computed = computeRow(
        paired,
        inputs({ left: [['2026-05-01T00:00:00Z', 40]], right: [['2026-04-01T00:00:00Z', 50]] }),
        {},
        AT,
      )
      expect(computed).toMatchObject({
        at: '2026-05-01T00:00:00.000Z',
        points: 80,
        side_difference_percent: 20,
        sides: [
          { side: 'left', value: 40 },
          { side: 'right', value: 50 },
        ],
        value: 40,
      })
    })

    test('the higher side when lower is better', () => {
      const computed = computeRow(
        { ...paired, better: 'lower' },
        inputs({ left: [['2026-05-01T00:00:00Z', 40]], right: [['2026-04-01T00:00:00Z', 50]] }),
        {},
        AT,
      )
      expect(computed.value).toBe(50)
    })

    test('one side only', () => {
      const computed = computeRow(paired, inputs({ right: [['2026-04-01T00:00:00Z', 30]] }), {}, AT)
      expect(computed.value).toBe(30)
      expect(computed.sides).toEqual([
        { at: '2026-04-01T00:00:00.000Z', expires_at: '2027-04-01T00:00:00.000Z', side: 'right', value: 30 },
      ])
      expect(computed.side_difference_percent).toBeUndefined()
    })

    test('no difference when both are 0', () => {
      const computed = computeRow(
        paired,
        inputs({ left: [['2026-05-01T00:00:00Z', 0]], right: [['2026-04-01T00:00:00Z', 0]] }),
        {},
        AT,
      )
      expect(computed.side_difference_percent).toBeUndefined()
      expect(computed.sides).toHaveLength(2)
    })

    test('the difference rounds to 1 decimal', () => {
      const computed = computeRow(
        paired,
        inputs({ left: [['2026-05-01T00:00:00Z', 2]], right: [['2026-04-01T00:00:00Z', 3]] }),
        {},
        AT,
      )
      expect(computed.side_difference_percent).toBe(33.3)
    })
  })
})

describe('scores', () => {
  test('an area is the mean of its rows with points, each capped at 125', () => {
    expect(areaScore([{ ...row(), points: 200 }, { ...row(), points: 75 }, row()])).toBe(100)
    expect(areaScore([row()])).toBeUndefined()
  })

  test('the fitness score is the mean of the unrounded area scores, both rounded', () => {
    const areas: ScorecardArea[] = [
      {
        id: 'a',
        name: 'A',
        rows: [
          row({ id: 'a1', reference: { value: 3 }, source: { metric: 'x', pick: 'latest', type: 'metric' } }),
          row({
            id: 'a2',
            reference: { value: 100 },
            source: { metric: 'y', pick: 'latest', type: 'metric' },
          }),
        ],
      },
      {
        id: 'b',
        name: 'B',
        rows: [
          row({
            id: 'b1',
            reference: { value: 100 },
            source: { metric: 'z', pick: 'latest', type: 'metric' },
          }),
        ],
      },
      {
        id: 'c',
        name: 'No points',
        rows: [row({ id: 'c1', source: { metric: 'z', pick: 'latest', type: 'metric' } })],
      },
      { id: 'd', name: 'Empty', rows: [] },
    ]
    const computed = computeScorecard(
      { areas },
      inputs({
        x: [['2026-05-01T00:00:00Z', 1]],
        y: [['2026-05-01T00:00:00Z', 100]],
        z: [['2026-05-01T00:00:00Z', 60]],
      }),
      {},
      AT,
    )
    expect(computed.areas.map((a) => a.score)).toEqual([67, 60, undefined, undefined])
    expect(computed.score).toBe(63)
    expect(computed.areas_scored).toBe(2)
    expect(computed.areas_total).toBe(3)
  })

  test('no area score gives a null score', () => {
    const computed = computeScorecard({ areas: [{ id: 'a', name: 'A', rows: [row()] }] }, inputs({}), {}, AT)
    expect(computed).toMatchObject({ areas_scored: 0, areas_total: 1, score: null })
  })
})
