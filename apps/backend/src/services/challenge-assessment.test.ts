import type { ScorecardDefinition, ScorecardRow } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { ScorecardSubject } from './scorecard/score.ts'
import type { RecordCandidate, ScorecardInputs } from './scorecard/values.ts'

import { assessmentMilestoneRows, assessmentSeries } from './challenge-assessment.ts'
import { recordKey } from './scorecard/values.ts'

const start = new Date('2026-03-01T00:00:00Z')
const end = new Date('2026-06-01T00:00:00Z')

const at = (day: string, time = '12:00') => new Date(`${day}T${time}:00Z`)

const row = (id: string, extra: Partial<ScorecardRow> = {}): ScorecardRow => ({
  better: 'higher',
  id,
  name: id,
  reference: { value: 100 },
  source: { metric: id, pick: 'latest', type: 'metric' },
  window_months: 12,
  ...extra,
})

const record = (id: string, extra: Partial<ScorecardRow> = {}): ScorecardRow =>
  row(id, { source: { exercise_key: id, measure: 'max_reps', type: 'record' }, ...extra })

const cardOf = (...areas: ScorecardRow[][]): ScorecardDefinition => ({
  areas: areas.map((rows, i) => ({ id: `area${i}`, name: `Area ${i}`, rows })),
  name: 'Card',
})

type Values = [day: string, value: number, time?: string][]

const inputsOf = (
  metrics: Record<string, Values>,
  records: Record<string, Values> = {},
): ScorecardInputs => ({
  metrics: new Map(
    Object.entries(metrics).map(([metric, values]) => [
      metric,
      values.map(([day, value, time]) => ({ source: 'manual', time: at(day, time), value })),
    ]),
  ),
  records: new Map(
    Object.entries(records).map(([exercise, values]) => [
      recordKey(`key:${exercise}`, 'max_reps'),
      values.map(([day, value, time]): RecordCandidate => ({ time: at(day, time), value })),
    ]),
  ),
})

const run = (
  definition: ScorecardDefinition,
  inputs: ScorecardInputs,
  extra: Partial<Parameters<typeof assessmentSeries>[0]> = {},
) =>
  assessmentSeries({
    bucketOf: (time) => time.toISOString().slice(0, 10),
    dayOf: (time) => time.toISOString().slice(0, 10),
    definition,
    end,
    inputs,
    start,
    subjectAt: () => ({ sex: 'male' }),
    subjectChanges: [],
    ...extra,
  })

const bucketSum = ({ buckets }: { buckets: { value: number }[] }) =>
  Math.round(buckets.reduce((sum, { value }) => sum + value, 0) * 100) / 100

describe('assessmentSeries', () => {
  test('is the change in points since the start, in buckets that add up to it', () => {
    const result = run(
      cardOf([row('a'), row('b')], [row('c')]),
      inputsOf({
        a: [
          ['2026-02-01', 60],
          ['2026-03-10', 70],
          ['2026-04-10', 80],
        ],
        b: [['2026-02-01', 50]],
        c: [
          ['2026-02-01', 40],
          ['2026-04-10', 45],
        ],
      }),
    )
    expect(result).toEqual({
      baseline: 47.5,
      breakdown: [
        { baseline: 60, current: 80, id: 'a' },
        { baseline: 50, current: 50, id: 'b' },
        { baseline: 40, current: 45, id: 'c' },
      ],
      buckets: [
        { bucket_start: '2026-03-10', value: 2.5 },
        { bucket_start: '2026-04-10', value: 5 },
      ],
      current: 55,
      total: 7.5,
    })
  })

  test('a first VO2 max test at 60 points lowers nobody', () => {
    const card = cardOf([row('vo2_max'), row('b')])
    const before = inputsOf({
      b: [
        ['2026-02-01', 90],
        ['2026-03-05', 100],
      ],
    })
    const after = inputsOf({
      b: [
        ['2026-02-01', 90],
        ['2026-03-05', 100],
      ],
      vo2_max: [['2026-04-01', 60]],
    })
    expect(run(card, before).total).toBe(5)
    expect(run(card, after).total).toBe(5)
    expect(run(card, after).breakdown[0]).toEqual({ baseline: 60, current: 60, id: 'vo2_max' })
  })

  test('a test first taken in week 3 and improved in week 6 counts from week 3', () => {
    const result = run(
      cardOf([row('a')]),
      inputsOf({
        a: [
          ['2026-03-17', 60],
          ['2026-04-07', 75],
        ],
      }),
    )
    expect(result).toMatchObject({ baseline: 60, current: 75, total: 15 })
    expect(result.buckets).toEqual([{ bucket_start: '2026-04-07', value: 15 }])
  })

  test('the sets of the first day are one test, and none of them a gain', () => {
    const inputs = inputsOf(
      {},
      {
        pull_up: [
          ['2026-03-05', 5, '09:00'],
          ['2026-03-05', 9, '09:00'],
          ['2026-03-05', 7, '18:00'],
        ],
      },
    )
    expect(run(cardOf([record('pull_up', { reference: { value: 10 } })]), inputs)).toMatchObject({
      baseline: 90,
      buckets: [],
      total: 0,
    })
  })

  test('a reading at the start is inside the challenge', () => {
    const result = run(
      cardOf([row('a')]),
      inputsOf({
        a: [
          ['2026-02-28', 50],
          ['2026-03-01', 60, '00:00'],
        ],
      }),
    )
    expect(result).toMatchObject({ baseline: 50, total: 10 })
  })

  test('a result that leaves its window half way keeps counting', () => {
    const card = cardOf([row('a', { window_months: 3 })])
    const inputs = inputsOf({ a: [['2025-12-20', 80]] })
    expect(run(card, inputs).breakdown).toEqual([{ baseline: 80, current: 80, id: 'a' }])
  })

  test('a result from before the window is no start value', () => {
    const card = cardOf([row('a', { window_months: 1 })])
    const inputs = inputsOf({
      a: [
        ['2026-01-20', 80],
        ['2026-03-10', 40],
        ['2026-04-10', 50],
      ],
    })
    expect(run(card, inputs)).toMatchObject({ baseline: 40, total: 10 })
  })

  test('best and records never fall below the start value, latest does', () => {
    const card = cardOf([
      row('best', { source: { metric: 'best', pick: 'best', type: 'metric' } }),
      row('latest'),
      record('pull_up'),
    ])
    const falling: Values = [
      ['2026-02-01', 60],
      ['2026-03-10', 50],
    ]
    expect(run(card, inputsOf({ best: falling, latest: falling }, { pull_up: falling })).breakdown).toEqual([
      { baseline: 60, current: 60, id: 'best' },
      { baseline: 60, current: 50, id: 'latest' },
      { baseline: 60, current: 60, id: 'pull_up' },
    ])
  })

  test('a lower value is better where the row says so, also for its best', () => {
    const card = cardOf([
      row('rest', {
        better: 'lower',
        reference: { value: 50 },
        source: { metric: 'rest', pick: 'best', type: 'metric' },
      }),
    ])
    const inputs = inputsOf({
      rest: [
        ['2026-02-01', 80],
        ['2026-02-10', 100],
        ['2026-03-10', 62.5],
      ],
    })
    expect(run(card, inputs).breakdown).toEqual([{ baseline: 63, current: 80, id: 'rest' }])
  })

  test('100 to 140 is a gain of 25', () => {
    const inputs = inputsOf({
      a: [
        ['2026-02-01', 100],
        ['2026-03-10', 140],
      ],
    })
    const result = run(cardOf([row('a')]), inputs)
    expect(result.total).toBe(25)
    expect(result.breakdown).toEqual([{ baseline: 100, current: 140, id: 'a' }])
  })

  test('a side first tested later is left out of the change', () => {
    const card = cardOf([row('left', { paired_source: { metric: 'right', pick: 'latest', type: 'metric' } })])
    const result = run(
      card,
      inputsOf({
        left: [
          ['2026-02-01', 60],
          ['2026-04-10', 70],
        ],
        right: [['2026-03-10', 30]],
      }),
    )
    expect(result).toMatchObject({ baseline: 60, current: 70, total: 10 })
  })

  test('two sides are worth the weaker one', () => {
    const card = cardOf([row('left', { paired_source: { metric: 'right', pick: 'latest', type: 'metric' } })])
    const result = run(
      card,
      inputsOf({
        left: [
          ['2026-03-05', 60],
          ['2026-04-10', 90],
        ],
        right: [
          ['2026-03-05', 50],
          ['2026-04-20', 80],
        ],
      }),
    )
    expect(result.buckets).toEqual([
      { bucket_start: '2026-04-10', value: 0 },
      { bucket_start: '2026-04-20', value: 30 },
    ])
    expect(result).toMatchObject({ baseline: 50, current: 80 })
  })

  test('a level by sex gives no points without one', () => {
    const card = cardOf([row('a', { reference: { female: 40, male: 50 } }), row('b')])
    const inputs = inputsOf({ a: [['2026-02-01', 40]], b: [['2026-02-01', 60]] })
    const result = run(card, inputs, { subjectAt: () => ({}) })
    expect(result.breakdown).toEqual([
      { baseline: null, current: null, id: 'a' },
      { baseline: 60, current: 60, id: 'b' },
    ])
    expect(result.baseline).toBe(30)
  })

  test('has no score with nothing at all', () => {
    expect(run(cardOf([row('a')]), inputsOf({}))).toEqual({
      baseline: null,
      breakdown: [{ baseline: null, current: null, id: 'a' }],
      buckets: [],
      current: null,
      total: 0,
    })
  })

  test('reads a noisy resting heart rate as the mean of seven days', () => {
    const card = cardOf([row('rhr', { better: 'lower', reference: { value: 50 } })])
    const days = (month: string, values: number[]): Values =>
      values.map((value, i) => [`2026-${month}-${String(i + 1).padStart(2, '0')}`, value])
    const inputs = inputsOf({
      rhr: [...days('02', [62, 58, 63, 57, 60, 62, 58]), ...days('04', [54, 46, 50, 53, 47, 52, 40])],
    })
    const result = run(card, inputs)
    expect(result.breakdown).toEqual([{ baseline: 83, current: 102, id: 'rhr' }])
  })

  test('reads fewer than three readings in seven days one by one', () => {
    const inputs = inputsOf({
      a: [
        ['2026-02-01', 60],
        ['2026-04-01', 80],
        ['2026-04-02', 70],
      ],
    })
    expect(run(cardOf([row('a')]), inputs).breakdown).toEqual([{ baseline: 60, current: 70, id: 'a' }])
  })

  test('keeps an area and a test without references out of the means', () => {
    const card = cardOf(
      [row('a'), row('shown', { reference: undefined })],
      [row('only', { reference: undefined })],
    )
    const values: Values = [
      ['2026-02-01', 60],
      ['2026-03-10', 80],
    ]
    const result = run(card, inputsOf({ a: values, only: values, shown: values }))
    expect(result.total).toBe(20)
    expect(result.breakdown.map(({ id }) => id)).toEqual(['a'])
  })

  test('follows the bodyweight a level is relative to', () => {
    const card = cardOf([record('squat', { reference: { per: 'bodyweight', value: 1 } })])
    const changed = at('2026-03-20')
    const subjectAt = (moment: Date): ScorecardSubject => ({ bodyweight_kg: moment < changed ? 100 : 80 })
    const result = run(card, inputsOf({}, { squat: [['2026-02-01', 80]] }), {
      subjectAt,
      subjectChanges: [changed],
    })
    expect(result).toMatchObject({ baseline: 80, total: 20 })
    expect(result.buckets).toEqual([{ bucket_start: '2026-03-20', value: 20 }])
  })

  test('a weighing later on the first day is part of the start, whenever that day comes', () => {
    const card = cardOf([record('squat', { reference: { per: 'bodyweight', value: 1 } })])
    const weighings = [at('2026-03-20', '19:00'), at('2026-04-10')]
    const subjectAt = (moment: Date): ScorecardSubject => ({
      bodyweight_kg: moment < weighings[0] ? 100 : moment < weighings[1] ? 80 : 64,
    })
    const result = run(card, inputsOf({}, { squat: [['2026-03-20', 64]] }), {
      subjectAt,
      subjectChanges: weighings,
    })
    expect(result).toMatchObject({ baseline: 80, total: 20 })
    expect(result.buckets).toEqual([{ bucket_start: '2026-04-10', value: 20 }])
  })

  test('counts nothing from the end on, and only the sources a row names', () => {
    const card = cardOf([
      row('a', { source: { metric: 'a', pick: 'latest', sources: ['garmin'], type: 'metric' } }),
    ])
    expect(run(card, inputsOf({ a: [['2026-02-01', 60]] })).baseline).toBeNull()
    const inputs = inputsOf({
      a: [
        ['2026-02-01', 60],
        ['2026-06-01', 90, '00:00'],
      ],
    })
    expect(run(cardOf([row('a')]), inputs).total).toBe(0)
  })

  test('the buckets add up to the total whatever the rounding', () => {
    const card = cardOf([row('a'), row('b'), row('c')], [row('d')], [row('e')])
    const inputs = inputsOf({
      a: [
        ['2026-02-01', 51],
        ['2026-03-02', 52],
        ['2026-03-20', 58],
        ['2026-04-15', 61],
      ],
      d: [
        ['2026-02-01', 33],
        ['2026-03-03', 34],
        ['2026-04-01', 40],
      ],
    })
    const result = run(card, inputs)
    expect(bucketSum(result)).toBe(result.total)
  })
})

describe('assessmentMilestoneRows', () => {
  const rowsOf = (
    definition: ScorecardDefinition,
    inputs: ScorecardInputs,
    extra: Partial<Parameters<typeof assessmentSeries>[0]> = {},
  ) =>
    assessmentMilestoneRows({
      dayOf: (time) => time.toISOString().slice(0, 10),
      definition,
      end,
      inputs,
      start,
      subjectAt: () => ({ sex: 'male' }),
      subjectChanges: [],
      ...extra,
    })

  test('has the points of each test with a start value, each time they changed', () => {
    const inputs = inputsOf(
      {
        a: [
          ['2026-02-01', 60],
          ['2026-03-10', 70],
          ['2026-03-11', 70],
          ['2026-04-10', 65],
        ],
      },
      {
        b: [
          ['2026-02-01', 50],
          ['2026-03-10', 40],
          ['2026-03-12', 80],
        ],
      },
    )
    expect(rowsOf(cardOf([row('a'), record('b'), row('never')]), inputs)).toEqual({
      rows: [
        {
          id: 'a',
          levels: [
            { at: start, value: 60 },
            { at: at('2026-03-10'), value: 70 },
            { at: at('2026-04-10'), value: 65 },
          ],
          step: 1,
        },
        {
          id: 'b',
          levels: [
            { at: start, value: 50 },
            { at: at('2026-03-12'), value: 80 },
          ],
          step: 1,
        },
      ],
      total: 11.67,
    })
  })

  test('points over the cap are no gain', () => {
    const inputs = inputsOf({
      a: [
        ['2026-02-01', 130],
        ['2026-03-10', 140],
      ],
    })
    const { rows, total } = rowsOf(cardOf([row('a')]), inputs)
    expect(rows[0].levels.map(({ value }) => value)).toEqual([125, 125])
    expect(total).toBe(0)
  })

  test('asks for more where the result is the mean of a week', () => {
    const week = (day: number, count: number): Values =>
      Array.from({ length: count }, (_, i) => [`2026-04-0${day + i}`, 80 + i])
    const inputs = inputsOf({
      few: [['2026-02-01', 60], ...week(1, 2)],
      many: [['2026-02-01', 60], ...week(1, 3)],
    })
    expect(rowsOf(cardOf([row('few'), row('many')]), inputs).rows.map(({ step }) => step)).toEqual([1, 3])
  })

  test('points that follow the bodyweight stay as old as the result behind them', () => {
    const lighter = at('2026-04-10')
    const { rows } = rowsOf(
      cardOf([record('press', { reference: { per: 'bodyweight', value: 1 } })]),
      inputsOf(
        {},
        {
          press: [
            ['2026-02-01', 60],
            ['2026-03-10', 80],
          ],
        },
      ),
      { subjectAt: (time) => ({ bodyweight_kg: time < lighter ? 100 : 80 }), subjectChanges: [lighter] },
    )
    expect(rows[0].levels).toEqual([
      { at: start, value: 60 },
      { at: at('2026-03-10'), value: 80 },
      { at: at('2026-03-10'), rescored: true, value: 100 },
    ])
  })
})
