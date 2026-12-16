import type { MetricCatalogEntry, ScorecardComputedArea, ScorecardComputedRow } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  areaScoreLabel,
  dayLabel,
  hasTests,
  joinNames,
  leftNotice,
  missingNotices,
  rowActions,
  rowBar,
  rowHowTo,
  rowNameHref,
  rowSides,
  rowView,
  scoreSummary,
  templateAreas,
  valueText,
} from './fitnessModel'

const NOW = new Date('2026-12-07T15:00:00')

const metricRow = (overrides: Partial<ScorecardComputedRow> = {}): ScorecardComputedRow => ({
  better: 'higher',
  id: 'r',
  name: 'VO2 max',
  source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
  window_months: 12,
  ...overrides,
})

const recordRow = (overrides: Partial<ScorecardComputedRow> = {}): ScorecardComputedRow =>
  metricRow({
    name: 'Dead hang',
    source: { exercise_key: 'dead_hang', measure: 'max_time', type: 'record' },
    ...overrides,
  })

const e1rmRow = (overrides: Partial<ScorecardComputedRow> = {}): ScorecardComputedRow =>
  metricRow({
    name: 'Bench press',
    source: { exercise_key: 'bench_press', measure: 'e1rm', type: 'record' },
    ...overrides,
  })

const pairedRow = (overrides: Partial<ScorecardComputedRow> = {}): ScorecardComputedRow =>
  metricRow({
    name: 'Grip strength',
    paired_source: { metric: 'grip_strength_right', pick: 'best', type: 'metric' },
    source: { metric: 'grip_strength_left', pick: 'best', type: 'metric' },
    ...overrides,
  })

const area = (rows: ScorecardComputedRow[]): ScorecardComputedArea => ({ id: 'a', name: 'A', rows })

describe('valueText and dayLabel', () => {
  test('at most one decimal, no trailing zero, seconds as s', () => {
    expect(valueText(40, 'mL/kg/min')).toBe('40 mL/kg/min')
    expect(valueText(24.06, 'kg')).toBe('24.1 kg')
    expect(valueText(60, 'sec')).toBe('60 s')
    expect(valueText(20.5, undefined)).toBe('20.5')
  })

  test('a score has no unit to show', () => {
    expect(valueText(3, 'score')).toBe('3')
  })

  test('today, else the day', () => {
    expect(dayLabel('2026-12-07T08:00:00', NOW)).toBe('Today')
    expect(dayLabel('2026-11-26T08:00:00', NOW)).toBe('26 Nov 2026')
  })
})

describe('scoreSummary', () => {
  test('several areas', () => {
    expect(scoreSummary({ areas_scored: 4, areas_total: 7, score: 99 })).toEqual({
      detail: 'The mean of the 4 areas that have a score, of 7. Each test counts with at most 125.',
      label: 'Fitness score',
      value: '99',
    })
  })

  test('one area', () => {
    expect(scoreSummary({ areas_scored: 1, areas_total: 7, score: 80 }).detail).toBe(
      'The mean of the 1 area that has a score, of 7. Each test counts with at most 125.',
    )
  })

  test('no score: no number', () => {
    expect(scoreSummary({ areas_scored: 0, areas_total: 7, score: null })).toEqual({
      detail: 'Add a result to any test below and its area gets a score.',
      label: 'No score yet',
      value: null,
    })
  })

  test('an area without a score', () => {
    expect(areaScoreLabel(undefined)).toBe('no score yet')
    expect(areaScoreLabel(93)).toBe('93')
  })
})

describe('notices', () => {
  test('joinNames', () => {
    expect(joinNames(['A'])).toBe('A')
    expect(joinNames(['A', 'B'])).toBe('A and B')
    expect(joinNames(['A', 'B', 'C'])).toBe('A, B and C')
  })

  test('missing subject data, counted per test, in a fixed order', () => {
    const scorecard = {
      areas: [
        area([
          metricRow({ missing: ['bodyweight', 'sex'] }),
          metricRow({ missing: ['sex'] }),
          metricRow({ missing: ['height'] }),
        ]),
        area([metricRow()]),
      ],
    }
    expect(missingNotices(scorecard)).toEqual([
      { href: '/settings', link: 'Set your sex in Settings', rest: ' to score 2 tests.' },
      { href: '/add?tab=metric&metric=height', link: 'Add your height', rest: ' to score 1 test.' },
      { href: '/add?tab=metric&metric=weight', link: 'Add your weight', rest: ' to score 1 test.' },
    ])
    expect(missingNotices({ areas: [area([metricRow()])] })).toEqual([])
  })

  test('results that left the score', () => {
    const expired = { at: '2025-01-01T00:00:00Z', value: 50 }
    const scorecard = {
      areas: [
        area([recordRow({ expired, name: 'Dead hang' }), metricRow({ name: 'Kept', value: 40 })]),
        area([recordRow({ expired, name: 'Front plank' }), recordRow({ expired, name: 'Side plank' })]),
      ],
    }
    expect(leftNotice(scorecard)).toBe(
      'Dead hang, Front plank and Side plank left the score: the last result is older than the test looks back. A new result brings it back.',
    )
    expect(leftNotice({ areas: [area([metricRow({ value: 40 })])] })).toBeNull()
  })
})

describe('rowView', () => {
  test('a latest metric value with points', () => {
    const row = metricRow({
      at: '2026-11-08T10:00:00Z',
      expires_at: '2027-11-08T10:00:00Z',
      points: 80,
      reference_value: 50,
      unit: 'mL/kg/min',
      value: 40,
    })
    expect(rowView(row, NOW)).toMatchObject({
      actions: [{ href: '/add?tab=metric&metric=vo2_max', label: 'Add' }],
      kind: 'value',
      line: '8 Nov 2026 · latest',
      pill: { text: '80', warning: false },
      sides: null,
      value: '40 mL/kg/min',
    })
  })

  test('a best metric row: the window and until when it counts; capped', () => {
    const row = metricRow({
      at: '2026-12-07T09:00:00',
      expires_at: '2027-12-07T09:00:00',
      points: 133,
      source: { metric: 'broad_jump', pick: 'best', type: 'metric' },
      value: 253,
    })
    expect(rowView(row, NOW)).toMatchObject({
      line: 'Today · best of 12 months · counts to 7 Dec 2027 · counts as 125',
    })
  })

  test('a record row below the minimum', () => {
    const row = recordRow({
      at: '2026-11-26T10:00:00',
      below_minimum: true,
      expires_at: '2027-11-26T10:00:00',
      minimum_value: 30,
      points: 40,
      unit: 's',
      value: 24,
    })
    expect(rowView(row, NOW)).toMatchObject({
      line: '26 Nov 2026 · best of 12 months · counts to 26 Nov 2027 · below the minimum of 30 s',
      pill: { text: '40', warning: true },
      value: '24 s',
    })
  })

  test('a value without a reference has no pill and no bar', () => {
    expect(rowView(metricRow({ at: '2026-11-26T10:00:00', value: 5 }), NOW)).toMatchObject({
      bar: null,
      pill: null,
    })
  })

  test('a paired row lists both sides, each linking to its metric, and how far apart they are', () => {
    const side = { at: '2026-11-26T10:00:00Z', expires_at: '2027-11-26T10:00:00Z' }
    const row = pairedRow({
      sides: [
        { ...side, side: 'left', value: 42 },
        { ...side, side: 'right', value: 45 },
      ],
      side_difference_percent: 6.7,
      unit: 'kg',
      value: 42,
    })
    expect(rowSides(row)).toEqual({
      apart: '6.7 % apart',
      sides: [
        { href: '/metric/grip_strength_left', text: 'Left 42 kg' },
        { href: '/metric/grip_strength_right', text: 'Right 45 kg' },
      ],
    })
    expect(rowSides(metricRow())).toBeNull()
  })

  test('a paired row with one side keeps both sides and both add links', () => {
    const at = '2026-12-12T10:00:00'
    const row = pairedRow({
      at,
      expires_at: '2027-12-12T10:00:00',
      sides: [{ at, expires_at: '2027-12-12T10:00:00', side: 'left', value: 10.5 }],
      unit: 'cm',
      value: 10.5,
    })
    expect(rowView(row, NOW)).toMatchObject({
      actions: [
        { href: '/add?tab=metric&metric=grip_strength_left', label: 'Add left' },
        { href: '/add?tab=metric&metric=grip_strength_right', label: 'Add right' },
      ],
      kind: 'value',
      sides: {
        apart: null,
        sides: [
          { href: '/metric/grip_strength_left', text: 'Left 10.5 cm' },
          { href: '/metric/grip_strength_right', text: 'Right no result' },
        ],
      },
      value: '10.5 cm',
    })
  })

  test('expired: the result that left, how to retest, and the sides as history links', () => {
    const row = recordRow({ expired: { at: '2024-10-18T10:00:00', value: 55 }, unit: 's' })
    expect(rowView(row, NOW)).toEqual({
      actions: [
        { href: '/strength/workouts', label: 'Log' },
        { href: '/strength/hold?exercise_key=dead_hang', label: 'Time it' },
      ],
      kind: 'expired',
      line: '18 Oct 2024 · left the 12 months',
      sides: null,
      value: '55 s',
    })
    expect(rowView(pairedRow({ expired: { at: '2024-10-18T10:00:00', value: 40 } }), NOW)).toMatchObject({
      sides: {
        sides: [
          { href: '/metric/grip_strength_left', text: 'Left' },
          { href: '/metric/grip_strength_right', text: 'Right' },
        ],
      },
    })
  })

  test('no value: what scores 100, with and without a minimum and a reference', () => {
    expect(rowView(metricRow({ minimum_value: 40, reference_value: 60, unit: 'kg' }), NOW)).toMatchObject({
      kind: 'empty',
      line: '100 points at 60 kg, minimum 40 kg',
    })
    expect(rowView(metricRow({ reference_value: 61, unit: 'cm' }), NOW)).toMatchObject({
      line: '100 points at 61 cm',
    })
    expect(rowView(metricRow({ missing: ['height'] }), NOW)).toMatchObject({
      line: 'No level to compare with',
    })
  })
})

describe('rowBar', () => {
  test('fill capped at 150, a tick at 100 and at the minimum', () => {
    const bar = rowBar(
      metricRow({ minimum_points: 50, minimum_value: 30, points: 180, reference_value: 60, unit: 'sec' }),
    )
    expect(bar?.fillPercent).toBe(100)
    expect(bar?.ticks).toEqual([
      { kind: 'reference', label: '60 s', percent: (100 / 150) * 100 },
      { kind: 'minimum', label: '30 s', percent: (50 / 150) * 100 },
    ])
  })

  test('the fill follows the points; no minimum tick without minimum points', () => {
    const bar = rowBar(metricRow({ points: 75, reference_value: 50 }))
    expect(bar).toEqual({
      fillPercent: 50,
      ticks: [{ kind: 'reference', label: '50', percent: (100 / 150) * 100 }],
    })
    expect(rowBar(metricRow())).toBeNull()
  })
})

describe('links', () => {
  test('a metric row links to its metric and adds it', () => {
    expect(rowNameHref(metricRow())).toBe('/metric/vo2_max')
    expect(rowActions(metricRow())).toEqual([{ href: '/add?tab=metric&metric=vo2_max', label: 'Add' }])
  })

  test('a paired metric row: no one metric to link, one add link per side', () => {
    const row = pairedRow()
    expect(rowNameHref(row)).toBeNull()
    expect(rowActions(row)).toEqual([
      { href: '/add?tab=metric&metric=grip_strength_left', label: 'Add left' },
      { href: '/add?tab=metric&metric=grip_strength_right', label: 'Add right' },
    ])
  })

  test('a record row has no metric link and logs a session', () => {
    expect(rowNameHref(e1rmRow())).toBeNull()
    expect(rowActions(e1rmRow())).toEqual([{ href: '/strength/workouts', label: 'Log' }])
  })

  test('a timed record row also times a hold, with the reference as the goal', () => {
    expect(rowActions(recordRow({ reference_value: 59.6 }))).toEqual([
      { href: '/strength/workouts', label: 'Log' },
      { href: '/strength/hold?exercise_key=dead_hang&goal=60', label: 'Time it' },
    ])
    expect(
      rowActions(recordRow({ source: { exercise_name: 'Wall sit', measure: 'max_time', type: 'record' } })),
    ).toEqual([
      { href: '/strength/workouts', label: 'Log' },
      { href: '/strength/hold?exercise=Wall+sit', label: 'Time it' },
    ])
  })

  test('a left/right timed record row times each side', () => {
    const row = recordRow({
      paired_source: { exercise_key: 'one_arm_hang_right', measure: 'max_time', type: 'record' },
      reference_value: 30,
      source: { exercise_key: 'one_arm_hang_left', measure: 'max_time', type: 'record' },
    })
    expect(rowActions(row)).toEqual([
      { href: '/strength/workouts', label: 'Log' },
      { href: '/strength/hold?exercise_key=one_arm_hang_left&goal=30', label: 'Time it left' },
      { href: '/strength/hold?exercise_key=one_arm_hang_right&goal=30', label: 'Time it right' },
    ])
  })
})

test('templateAreas lists each area with its tests', () => {
  expect(
    templateAreas({
      areas: [
        {
          id: 'power',
          name: 'Power',
          rows: [metricRow({ name: 'Broad jump' }), metricRow({ name: 'Vertical jump' })],
        },
      ],
    }),
  ).toEqual([{ name: 'Power', tests: 'Broad jump, Vertical jump' }])
})

describe('hasTests', () => {
  test('false without areas or with only empty areas', () => {
    expect(hasTests({ areas: [] })).toBe(false)
    expect(hasTests({ areas: [area([])] })).toBe(false)
    expect(hasTests({ areas: [area([]), area([metricRow()])] })).toBe(true)
  })
})

describe('a row with negative values', () => {
  test('sit and reach short of the toes shows its value, levels and bar', () => {
    const row = metricRow({
      at: '2026-12-01T08:00:00',
      below_minimum: true,
      minimum_points: 63,
      minimum_value: -10.5,
      name: 'Sit and reach',
      points: 53,
      reference_value: -1.5,
      source: { metric: 'sit_and_reach', pick: 'latest', type: 'metric' },
      unit: 'cm',
      value: -13,
      zero_at: -26,
    })
    const view = rowView(row, NOW)
    expect(view).toMatchObject({
      kind: 'value',
      line: '1 Dec 2026 · latest · below the minimum of -10.5 cm',
      pill: { text: '53', warning: true },
      value: '-13 cm',
    })
    expect(rowBar(row)).toEqual({
      fillPercent: (53 / 150) * 100,
      ticks: [
        { kind: 'reference', label: '-1.5 cm', percent: (100 / 150) * 100 },
        { kind: 'minimum', label: '-10.5 cm', percent: (63 / 150) * 100 },
      ],
    })
    expect(rowView({ ...row, at: undefined, points: undefined, value: undefined }, NOW)).toMatchObject({
      kind: 'empty',
      line: '100 points at -1.5 cm, minimum -10.5 cm',
    })
  })
})

describe('rowHowTo', () => {
  const entry = (name: string, overrides: Partial<MetricCatalogEntry> = {}): MetricCatalogEntry => ({
    aliases: [],
    display_name: name,
    group: 'mobility',
    in_use: false,
    name,
    unit: 'cm',
    units: [],
    ...overrides,
  })
  const link = { label: 'Video', url: 'https://example.com/video' }
  const entries = [
    entry('vo2_max', { instructions: 'Run.\n\nRest first.', links: [link] }),
    entry('grip_strength_left', { instructions: 'Squeeze with the left hand.' }),
    entry('grip_strength_right', { instructions: 'Squeeze with the right hand.' }),
  ]

  test('a metric test shows its catalogue text and links', () => {
    expect(rowHowTo(metricRow(), entries)).toEqual({
      links: [link],
      mirrored: false,
      paragraphs: ['Run.', 'Rest first.'],
    })
  })

  test('a left/right test without a result shows the left side, mirrored for the right', () => {
    expect(rowHowTo(pairedRow(), entries)).toEqual({
      links: [],
      mirrored: true,
      paragraphs: ['Squeeze with the left hand.'],
    })
  })

  test('a left/right test whose left side has no text shows the right side, not mirrored', () => {
    expect(rowHowTo(pairedRow(), entries.slice(0, 1).concat(entries.slice(2)))).toEqual({
      links: [],
      mirrored: false,
      paragraphs: ['Squeeze with the right hand.'],
    })
  })

  test('a left/right test with its source on the right shows the left side, mirrored', () => {
    const row = pairedRow({
      paired_source: { metric: 'grip_strength_left', pick: 'best', type: 'metric' },
      source: { metric: 'grip_strength_right', pick: 'best', type: 'metric' },
    })
    expect(rowHowTo(row, entries)).toEqual({
      links: [],
      mirrored: true,
      paragraphs: ['Squeeze with the left hand.'],
    })
  })

  test('two metrics paired that are not left and right of one test are not mirrored', () => {
    const row = pairedRow({ paired_source: { metric: 'vo2_max', pick: 'best', type: 'metric' } })
    expect(rowHowTo(row, entries)?.mirrored).toBe(false)
  })

  test('a left_ prefix is mirrored too', () => {
    const row = pairedRow({
      paired_source: { metric: 'right_hip_flexion', pick: 'best', type: 'metric' },
      source: { metric: 'left_hip_flexion', pick: 'best', type: 'metric' },
    })
    expect(rowHowTo(row, [entry('left_hip_flexion', { instructions: 'Lift.' })])?.mirrored).toBe(true)
  })

  test('nothing without a catalogue text, or for a strength record', () => {
    expect(
      rowHowTo(metricRow({ source: { metric: 'mine', pick: 'latest', type: 'metric' } }), entries),
    ).toBeNull()
    expect(rowHowTo(recordRow(), entries)).toBeNull()
    expect(rowHowTo(metricRow(), [])).toBeNull()
  })
})
