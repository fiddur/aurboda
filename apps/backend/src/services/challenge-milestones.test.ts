import type { ScorecardRow } from '@aurboda/api-spec'

import { extractHashtags } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { ChallengeSpecFields } from '../db/index.ts'

import { renderNoteProse } from './activitypub/note-prose.ts'
import {
  bestAt,
  MILESTONE_SMOOTHED_POINTS,
  type MilestoneRow,
  milestones,
  milestoneText,
  SINGLE_ROW,
} from './challenge-milestones.ts'

const HOUR = 60 * 60 * 1000
const now = new Date('2026-03-20T12:00:00Z')
const ago = (hours: number) => new Date(now.getTime() - hours * HOUR)

const row = (id: string, levels: [hoursAgo: number, value: number][], step = 1): MilestoneRow => ({
  id,
  levels: levels.map(([hours, value]) => ({ at: ago(hours), value })),
  step,
})

describe('milestones', () => {
  test('is a result that beats the best announced by a point', () => {
    const rows = [
      row('a', [
        [500, 60],
        [2, 68],
      ]),
      row('b', [[500, 50]]),
    ]
    expect(milestones({ best: { a: 60, b: 50 }, now, rows })).toEqual({
      best: { a: 60, b: 50 },
      improvements: [{ from: 60, id: 'a', to: 68 }],
    })
  })

  test('60, 58, 60, 58 beats is one improvement', () => {
    const levels: [number, number][] = [
      [400, 100],
      [30, 105],
      [20, 100],
      [2, 105],
    ]
    expect(
      milestones({ best: { rhr: 100 }, now, rows: [row('rhr', levels.slice(0, 2))] }).improvements,
    ).toHaveLength(1)
    expect(milestones({ best: { rhr: 105 }, now, rows: [row('rhr', levels)] }).improvements).toEqual([])
  })

  test('a mean of a week needs three points, an exercise record any gain', () => {
    const levels: [number, number][] = [
      [400, 70],
      [2, 72],
    ]
    const of = (step: number) =>
      milestones({ best: { a: 70 }, now, rows: [row('a', levels, step)] }).improvements.length
    expect(of(MILESTONE_SMOOTHED_POINTS)).toBe(0)
    expect(of(0)).toBe(1)
  })

  test('small gains add up to one, however long ago the first of them was', () => {
    const rows = [
      row('chest', [
        [900, 60],
        [300, 60.6],
        [2, 61.2],
      ]),
    ]
    expect(milestones({ best: { chest: 60 }, now, rows }).improvements).toEqual([
      { from: 60, id: 'chest', to: 61.2 },
    ])
  })

  test('a result older than 48 hours is no news and raises the best', () => {
    const rows = [
      row('a', [
        [500, 60],
        [49, 90],
      ]),
    ]
    expect(milestones({ best: { a: 60 }, now, rows })).toEqual({
      best: { a: 90 },
      improvements: [],
    })
  })

  test('a new result is measured from the old one that arrived with it', () => {
    const rows = [
      row('a', [
        [500, 60],
        [200, 80],
        [2, 85],
      ]),
    ]
    expect(milestones({ best: { a: 60 }, now, rows }).improvements).toEqual([{ from: 80, id: 'a', to: 85 }])
  })

  test('a first result sets the best, and the rest of its first day counts as the start', () => {
    expect(milestones({ best: {}, now, rows: [row('new', [[2, 60]])] })).toEqual({
      best: { new: 60 },
      improvements: [],
    })
    expect(milestones({ best: { new: 60 }, now, rows: [row('new', [[1, 70]])] })).toEqual({
      best: { new: 70 },
      improvements: [],
    })
  })

  test('an announced value that was corrected afterwards does not silence the row', () => {
    const levels: [number, number][] = [
      [500, 60],
      [30, 84],
    ]
    expect(milestones({ best: { a: 600 }, now, rows: [row('a', levels)] })).toEqual({
      best: { a: 84 },
      improvements: [],
    })
    expect(milestones({ best: { a: 84 }, now, rows: [row('a', [...levels, [1, 90]])] }).improvements).toEqual(
      [{ from: 84, id: 'a', to: 90 }],
    )
  })
})

describe('milestones where points follow the bodyweight', () => {
  const start = { at: ago(500), value: 70 }
  const tested = { at: ago(20), value: 80 }
  const weighed = (value: number) => ({ at: ago(20), rescored: true, value })
  const of = (best: number, ...levels: MilestoneRow['levels']) =>
    milestones({ best: { a: best }, now, rows: [{ id: 'a', levels: [start, ...levels], step: 1 }] })

  test('more points for a result that was announced raise the best and are no improvement', () => {
    expect(of(80, tested, weighed(82))).toEqual({ best: { a: 82 }, improvements: [] })
    expect(of(82, tested, weighed(82), { at: ago(1), value: 85 }).improvements).toEqual([
      { from: 82, id: 'a', to: 85 },
    ])
  })

  test('a result that was not announced yet is told with the points it is worth now', () => {
    expect(of(70, tested, weighed(82))).toEqual({
      best: { a: 70 },
      improvements: [{ from: 70, id: 'a', to: 82 }],
    })
    expect(of(70, tested, weighed(70.5)).improvements).toEqual([])
  })

  test('a weighing before the first test is no improvement', () => {
    expect(of(70, { at: ago(500), rescored: true, value: 75 })).toEqual({
      best: { a: 75 },
      improvements: [],
    })
  })
})

describe('bestAt', () => {
  test('is the best of the results from up to then, or the start', () => {
    const rows = [
      row('a', [
        [500, 60],
        [200, 70],
        [150, 65],
        [1, 80],
      ]),
      row('first', [[1, 50]]),
    ]
    expect(bestAt(rows, ago(100), now)).toEqual({ a: 70, first: 50 })
  })

  test('has all that is there of a value stored once a day', () => {
    const chest = row('chest', [
      [500, 60],
      [0, 70],
    ])
    expect(bestAt([{ ...chest, daily: true }], ago(100), now)).toEqual({ chest: 70 })
  })

  test('has a value that is dated noon of the day before it is noon', () => {
    const vo2 = row(SINGLE_ROW, [
      [500, 44],
      [-3, 46],
    ])
    expect(bestAt([vo2], ago(1), now)).toEqual({ [SINGLE_ROW]: 46 })
  })
})

const testRow = (id: string, name: string): ScorecardRow => ({
  better: 'higher',
  id,
  name,
  reference: { value: 60 },
  source: { metric: id, pick: 'latest', type: 'metric' },
  window_months: 12,
})

const spec = (extra: Partial<ChallengeSpecFields>): ChallengeSpecFields => ({
  activity_type_id: null,
  aggregation: 'pct_change',
  bucket_size: 'auto',
  filter_field: null,
  filter_value: null,
  measure: null,
  pattern: 'strength_score',
  scorecard: null,
  source_type: 'metric',
  unit: '%',
  ...extra,
})

const assessment = (...names: string[]): ChallengeSpecFields =>
  spec({
    aggregation: 'change',
    pattern: 'scorecard',
    scorecard: {
      areas: [{ id: 'area', name: 'Area', rows: names.map((name, i) => testRow(`t${i}`, name)) }],
      name: 'Card',
    },
    source_type: 'scorecard',
    unit: 'points',
  })

const exercise = (extra: Partial<ChallengeSpecFields> = {}): ChallengeSpecFields =>
  spec({
    filter_field: 'sets.exercise',
    filter_value: 'Push-ups',
    measure: 'max_reps',
    pattern: 'strength_training',
    source_type: 'activity_type',
    ...extra,
  })

const single = (from: number, to: number) => [{ from, id: SINGLE_ROW, to }]

describe('milestoneText', () => {
  test('names the tests, the largest gain first, with the points of all', () => {
    expect(
      milestoneText(
        assessment('Push-ups', 'Dead hang'),
        [
          { from: 70, id: 't0', to: 78 },
          { from: 68, id: 't1', to: 92 },
        ],
        3.4,
      ),
    ).toBe(
      'Improved Dead hang from 68 to 92 points (+24) and Push-ups from 70 to 78 points (+8). +3.4 points in total since the start.',
    )
  })

  test('leaves the total out when it is no gain', () => {
    expect(milestoneText(assessment('Dead hang'), [{ from: 68, id: 't0', to: 92 }], -1)).toBe(
      'Improved Dead hang from 68 to 92 points (+24).',
    )
  })

  test('counts the rows after the fifth', () => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G']
    const improvements = names.map((_, i) => ({ from: 50, id: `t${i}`, to: 70 - i }))
    expect(milestoneText(assessment(...names), improvements, 0)).toBe(
      'Improved A from 50 to 70 points (+20), B from 50 to 69 points (+19), C from 50 to 68 points (+18), D from 50 to 67 points (+17), E from 50 to 66 points (+16) and 2 more.',
    )
  })

  test('names the muscle groups of the overall strength score, whose total is in percent', () => {
    expect(milestoneText(spec({}), [{ from: 60.04, id: 'chest', to: 61.31 }], 2.4)).toBe(
      'Improved Chest from 60 to 61.3 points (+1.3). +2.4% in total since the start.',
    )
  })

  test('gives one measure in its own unit, in percent since the start', () => {
    expect(milestoneText(exercise(), single(12, 18), 50)).toBe(
      'Improved Push-ups from 12 to 18 reps (+50% since the start).',
    )
    const hold = exercise({ filter_value: 'Dead Hang', measure: 'max_time' })
    expect(milestoneText(hold, single(90, 105), 16.67)).toBe(
      'Improved Dead Hang from 1:30 to 1:45 (+16.7% since the start).',
    )
    expect(milestoneText(spec({ pattern: 'vo2_max' }), single(44.5, 46), 3.4)).toContain(
      'Improved VO2 Max from 44.5 to 46 ',
    )
  })

  test.each([
    'My *best* _lift_',
    '<b>Press</b> & [x](https://a.example)',
    'Row #team @maja@host.example',
    'www.example.com `x`',
    'AT&T ~~press~~ \\ 1',
  ])('a name reads as it was typed: %s', (name) => {
    const text = milestoneText(assessment(name), [{ from: 1, id: 't0', to: 2 }], 0)
    const html = renderNoteProse(text)
    const shown = html.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&')
    expect(shown.trim()).toBe(`<p>Improved ${name} from 1 to 2 points (+1).</p>`)
    expect(extractHashtags(text)).toEqual([])
  })
})
