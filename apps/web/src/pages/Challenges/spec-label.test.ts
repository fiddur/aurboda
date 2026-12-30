import type { ChallengeSpec } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  describeSpec,
  describeSpecWithUnit,
  formatTotal,
  sharingNote,
  standingLabel,
  totalHeader,
} from './spec-label'

const spec = (overrides: Partial<ChallengeSpec>): ChallengeSpec => ({
  aggregation: 'sum',
  bucket_size: 'auto',
  pattern: 'steps',
  source_type: 'metric',
  unit: 'steps',
  ...overrides,
})

const pushUps = spec({
  aggregation: 'max',
  filter_field: 'sets.exercise',
  filter_value: 'Push-ups',
  measure: 'max_reps',
  pattern: 'strength_training',
  source_type: 'activity_type',
  unit: 'reps',
})

const strengthScore = spec({ aggregation: 'pct_change', pattern: 'strength_score', unit: '%' })
const pushUpsImproved: ChallengeSpec = { ...pushUps, aggregation: 'pct_change', unit: '%' }

describe('describeSpec', () => {
  test('an improvement names the metric or the record', () => {
    expect(describeSpec(strengthScore)).toBe('Strength Score · improvement')
    expect(describeSpec(pushUpsImproved)).toBe('Push-ups · most reps in a set · improvement')
  })

  test('the unit follows, except for an improvement', () => {
    expect(describeSpecWithUnit(spec({}))).toBe('steps · sum (steps)')
    expect(describeSpecWithUnit(strengthScore)).toBe('Strength Score · improvement')
  })

  test('a metric or an activity type without a measure: pattern and aggregation', () => {
    expect(describeSpec(spec({}))).toBe('steps · sum')
    expect(
      describeSpec(spec({ aggregation: 'count', pattern: 'running', source_type: 'activity_type' })),
    ).toBe('running · count')
  })

  test('a measure of one exercise, best session', () => {
    expect(describeSpec(pushUps)).toBe('Push-ups · most reps in a set (best session)')
  })

  test('a measure summed over all items names the type, the leaderboard header says total', () => {
    expect(
      describeSpec(
        spec({
          measure: 'total_reps',
          pattern: 'strength_training',
          source_type: 'activity_type',
          unit: 'reps',
        }),
      ),
    ).toBe('strength_training · total reps')
  })

  test('keeps the casing after the first letter', () => {
    expect(
      describeSpec(
        spec({
          aggregation: 'max',
          measure: 'e1rm',
          pattern: 'strength_training',
          source_type: 'activity_type',
        }),
      ),
    ).toBe('strength_training · best e1RM (best session)')
  })
})

describe('totalHeader', () => {
  test('Best for a max challenge, Total with the unit otherwise', () => {
    expect(totalHeader(pushUps)).toBe('Best')
    expect(totalHeader({ ...pushUps, aggregation: 'sum', measure: 'total_reps' })).toBe('Total')
    expect(totalHeader(spec({}))).toBe('Total (steps)')
    expect(totalHeader(pushUpsImproved)).toBe('Change')
  })
})

describe('formatTotal', () => {
  test('a measure is formatted with its unit', () => {
    expect(formatTotal(pushUps, 41.6)).toBe('42 reps')
    expect(formatTotal({ ...pushUps, measure: 'max_time' }, 90)).toBe('1:30')
  })

  test('a unitless measure falls back to the spec unit', () => {
    expect(formatTotal({ ...pushUps, aggregation: 'sum', measure: 'set_count', unit: 'sets' }, 12)).toBe(
      '12 sets',
    )
    expect(formatTotal({ ...pushUps, aggregation: 'sum', measure: 'set_count', unit: '' }, 12)).toBe('12')
  })

  test('otherwise a rounded, locale-grouped number', () => {
    expect(formatTotal(spec({}), 12345.6)).toBe((12346).toLocaleString())
  })
})

describe('standingLabel', () => {
  test('a total alone, unless it is an improvement', () => {
    expect(standingLabel(pushUps, { total: 42 })).toEqual({ total: '42 reps' })
  })

  test('an improvement with where it started and where it is, the unit once', () => {
    expect(standingLabel(strengthScore, { baseline: 62.04, current: 71, total: 14.4 })).toEqual({
      detail: '62 → 71',
      total: '+14.4%',
    })
    expect(standingLabel(pushUpsImproved, { baseline: 12, current: 18, total: 50 })).toEqual({
      detail: '12 → 18 reps',
      total: '+50%',
    })
    expect(
      standingLabel({ ...pushUpsImproved, measure: 'e1rm' }, { baseline: 82.5, current: 80, total: -3.03 }),
    ).toEqual({ detail: '82.5 → 80 kg', total: '−3%' })
    expect(
      standingLabel({ ...pushUpsImproved, measure: 'max_time' }, { baseline: 90, current: 105, total: 16.7 })
        .detail,
    ).toBe('1:30 → 1:45')
    expect(
      standingLabel(spec({ aggregation: 'pct_change', pattern: 'vo2_max', unit: '%' }), {
        baseline: 45,
        current: 48,
        total: 6.7,
      }).detail,
    ).toBe('45 → 48 mL/kg/min')
  })

  test('without a start value there is no result yet', () => {
    expect(standingLabel(strengthScore, { total: 0 })).toEqual({ detail: 'No result yet', total: '—' })
    expect(standingLabel(strengthScore, { baseline: null, current: null, total: 0 }).total).toBe('—')
  })
})

describe('sharingNote', () => {
  test('says what an improvement shares, and nothing for other challenges', () => {
    expect(sharingNote(pushUps)).toBeUndefined()
    expect(sharingNote(pushUpsImproved)).toBe(
      'Shares your start value and your current value of Push-ups · most reps in a set, and how they change, with everyone who can open the challenge. The start value can be up to 90 days older than the challenge.',
    )
  })
})
