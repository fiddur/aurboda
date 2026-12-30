import type { ChallengeDataResponse } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import type { ChallengeSpecFields } from '../db/index.ts'

import {
  effectiveBucketSize,
  echoMismatchMessage,
  memberEchoMatches,
  sameSpec,
  scoreBuckets,
  specToApi,
  toSpecFields,
} from './challenge-spec.ts'

const improvementSpec: ChallengeSpecFields = {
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
}

const assessmentSpec: ChallengeSpecFields = {
  ...improvementSpec,
  aggregation: 'change',
  pattern: 'scorecard',
  scorecard: {
    areas: [
      {
        id: 'aerobic',
        name: 'Aerobic',
        rows: [
          {
            better: 'higher',
            id: 'vo2_max',
            name: 'VO2 max',
            reference: { value: 50 },
            source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
            window_months: 12,
          },
        ],
      },
    ],
    name: 'My card',
  },
  source_type: 'scorecard',
  unit: 'points',
}

const start = new Date('2026-07-01T00:00:00.000Z')
const after = (d: number) => new Date(start.getTime() + d * 24 * 60 * 60 * 1000)

describe('effectiveBucketSize', () => {
  it('uses a fixed creator choice as-is (override for long challenges)', () => {
    expect(effectiveBucketSize('1d', start, after(365))).toBe('1d')
    expect(effectiveBucketSize('1w', start, after(1))).toBe('1w')
    expect(effectiveBucketSize('1M', start, after(3))).toBe('1M')
  })

  it('adapts "auto" to the window: finer for short, coarser for long', () => {
    expect(effectiveBucketSize('auto', start, after(1))).toBe('5m') // <= 1 day
    expect(effectiveBucketSize('auto', start, after(2))).toBe('15m') // <= 3 days
    expect(effectiveBucketSize('auto', start, after(3))).toBe('15m')
    expect(effectiveBucketSize('auto', start, after(7))).toBe('1h') // <= 14 days
    expect(effectiveBucketSize('auto', start, after(14))).toBe('1h')
    expect(effectiveBucketSize('auto', start, after(30))).toBe('1d') // <= 120 days
    expect(effectiveBucketSize('auto', start, after(120))).toBe('1d')
    expect(effectiveBucketSize('auto', start, after(200))).toBe('1w') // > 120 days
  })

  it('treats a sub-day window as the finest bucket', () => {
    // Fixed dates only: `effectiveBucketSize` derives everything from `end -
    // start`, so a wall-clock window bought nothing here and its two `Date.now()`
    // reads straddled the `days <= 1` boundary. The exact-1-day boundary is
    // already pinned by the `after(1)` case above.
    expect(effectiveBucketSize('auto', start, new Date(start.getTime() + 13 * 60 * 60 * 1000))).toBe('5m')
  })
})

const hoursSpec: ChallengeSpecFields = {
  activity_type_id: null,
  aggregation: 'sum',
  bucket_size: 'auto',
  filter_field: null,
  filter_value: null,
  measure: null,
  pattern: 'strength_training',
  scorecard: null,
  source_type: 'activity_type',
  unit: 'hours',
}

const bestSetSpec: ChallengeSpecFields = {
  ...hoursSpec,
  aggregation: 'max',
  filter_field: 'sets.exercise',
  filter_value: 'Push-ups',
  measure: 'max_reps',
  unit: 'reps',
}

describe('specToApi / toSpecFields', () => {
  it('omits null optionals and restores them as nulls', () => {
    expect(specToApi(hoursSpec)).toEqual({
      aggregation: 'sum',
      bucket_size: 'auto',
      pattern: 'strength_training',
      source_type: 'activity_type',
      unit: 'hours',
    })
    expect(toSpecFields(specToApi(hoursSpec))).toEqual(hoursSpec)
  })

  it('carries a measure and its item filter both ways', () => {
    expect(specToApi(bestSetSpec)).toMatchObject({
      aggregation: 'max',
      filter_field: 'sets.exercise',
      filter_value: 'Push-ups',
      measure: 'max_reps',
    })
    expect(toSpecFields(specToApi(bestSetSpec))).toEqual(bestSetSpec)
  })

  it('carries a scorecard both ways, without its reminders', () => {
    const api = specToApi(assessmentSpec)
    expect(toSpecFields(api)).toEqual(assessmentSpec)
    const [area] = api.scorecard!.areas
    const reminding = {
      ...api,
      scorecard: {
        areas: [
          { ...area, rows: area.rows.map((row) => ({ ...row, remind: true, remind_days_before: 14 })) },
        ],
        name: 'My card',
      },
    }
    expect(toSpecFields(reminding)).toEqual(assessmentSpec)
  })
})

describe('scoreBuckets', () => {
  const buckets = [{ value: 20 }, { value: 35 }, { value: 10 }]

  it('sums for sum and count', () => {
    expect(scoreBuckets(buckets, 'sum')).toBe(65)
    expect(scoreBuckets(buckets, 'count')).toBe(65)
  })

  it('takes the best bucket for max, 0 with none', () => {
    expect(scoreBuckets(buckets, 'max')).toBe(35)
    expect(scoreBuckets([], 'max')).toBe(0)
  })
})

describe('memberEchoMatches', () => {
  const echo: ChallengeDataResponse = {
    aggregation: 'max',
    filter_field: 'sets.exercise',
    filter_value: 'Push-ups',
    measure: 'max_reps',
    success: true,
  }

  it('a spec without a measure accepts any response, an old instance included', () => {
    expect(memberEchoMatches(hoursSpec, { success: true, total: 3 })).toBe(true)
  })

  it('an improvement on a metric needs the scoring echoed', () => {
    expect(memberEchoMatches(improvementSpec, { aggregation: 'pct_change', success: true })).toBe(true)
    expect(memberEchoMatches(improvementSpec, { success: true, total: 3 })).toBe(false)
    expect(memberEchoMatches(improvementSpec, { aggregation: 'sum', success: true })).toBe(false)
  })

  it('accepts the same measure, aggregation and filter, the value compared normalised', () => {
    expect(memberEchoMatches(bestSetSpec, echo)).toBe(true)
    expect(memberEchoMatches(bestSetSpec, { ...echo, filter_value: ' push-UPS ' })).toBe(true)
  })

  it('refuses an instance that omits the measure (too old to know it)', () => {
    expect(memberEchoMatches(bestSetSpec, { success: true, total: 2 })).toBe(false)
  })

  it('refuses a different measure, aggregation or filter', () => {
    expect(memberEchoMatches(bestSetSpec, { ...echo, measure: 'total_reps' })).toBe(false)
    expect(memberEchoMatches(bestSetSpec, { ...echo, aggregation: 'sum' })).toBe(false)
    expect(memberEchoMatches(bestSetSpec, { ...echo, filter_value: 'Pull-ups' })).toBe(false)
    expect(
      memberEchoMatches(bestSetSpec, {
        aggregation: 'max',
        measure: 'max_reps',
        success: true,
      }),
    ).toBe(false)
    expect(memberEchoMatches({ ...bestSetSpec, filter_field: null, filter_value: null }, echo)).toBe(false)
  })
})

describe('echoMismatchMessage', () => {
  const echo: ChallengeDataResponse = {
    aggregation: 'max',
    filter_field: 'sets.exercise',
    filter_value: 'Push-ups',
    measure: 'max_reps',
    success: true,
  }

  it('a missing or different measure: the instance does not support it', () => {
    const unsupported =
      "Your instance does not support this challenge's measure (max_reps); update Aurboda to join"
    expect(echoMismatchMessage(bestSetSpec, { success: true, total: 2 })).toBe(unsupported)
    expect(echoMismatchMessage(bestSetSpec, { ...echo, measure: 'total_reps' })).toBe(unsupported)
  })

  it('an improvement scored as something else: the instance does not support it', () => {
    const unsupported =
      'Your instance does not support challenges scored by improvement; update Aurboda to join'
    expect(echoMismatchMessage(improvementSpec, { success: true, total: 2 })).toBe(unsupported)
    expect(echoMismatchMessage({ ...bestSetSpec, aggregation: 'pct_change' }, echo)).toBe(unsupported)
  })

  it('the same measure scored with another aggregation or filter: rejoin', () => {
    const differently =
      'Your instance scored this challenge differently (aggregation/filter); update Aurboda and rejoin'
    expect(echoMismatchMessage(bestSetSpec, { ...echo, aggregation: 'sum' })).toBe(differently)
    expect(echoMismatchMessage(bestSetSpec, { ...echo, filter_value: 'Pull-ups' })).toBe(differently)
  })
})

describe('sameSpec', () => {
  const base: ChallengeSpecFields = {
    activity_type_id: null,
    aggregation: 'sum',
    bucket_size: 'auto',
    filter_field: null,
    filter_value: null,
    measure: null,
    pattern: 'steps',
    scorecard: null,
    source_type: 'metric',
    unit: 'steps',
  }

  it('matches an identical spec', () => {
    expect(sameSpec(base, { ...base })).toBe(true)
  })

  it.each([
    ['source_type', 'activity_type'],
    ['pattern', 'exercise'],
    ['activity_type_id', '00000000-0000-4000-8000-000000000001'],
    ['aggregation', 'count'],
    ['unit', 'km'],
    ['bucket_size', '1d'],
    ['measure', 'total_reps'],
    ['filter_field', 'sets.exercise'],
    ['filter_value', 'Push-ups'],
  ] as const)('differs when %s changes', (key, value) => {
    expect(sameSpec(base, { ...base, [key]: value })).toBe(false)
  })

  it('treats an omitted optional as null', () => {
    const required = {
      aggregation: 'sum',
      bucket_size: 'auto',
      pattern: 'steps',
      source_type: 'metric',
      unit: 'steps',
    } as const
    expect(sameSpec(base, required)).toBe(true)
    expect(sameSpec(required, base)).toBe(true)
    expect(sameSpec({ ...required, measure: undefined }, base)).toBe(true)
  })
})

describe('an assessment', () => {
  const echo: ChallengeDataResponse = {
    aggregation: 'change',
    last_updated: null,
    source_type: 'scorecard',
    success: true,
  }

  it('matches only an echo of the change and the scorecard', () => {
    expect(memberEchoMatches(assessmentSpec, echo)).toBe(true)
    expect(memberEchoMatches(assessmentSpec, { ...echo, aggregation: 'sum' })).toBe(false)
    expect(memberEchoMatches(assessmentSpec, { ...echo, source_type: undefined })).toBe(false)
    expect(echoMismatchMessage(assessmentSpec, { ...echo, source_type: undefined })).toBe(
      'Your instance does not support assessment challenges; update Aurboda to join',
    )
  })

  it('is the same spec for the same card, whatever the order of its keys', () => {
    const card = assessmentSpec.scorecard!
    const [area] = card.areas
    const reordered = { name: card.name, areas: [{ name: area.name, rows: area.rows, id: area.id }] }
    expect(sameSpec(assessmentSpec, JSON.parse(JSON.stringify(assessmentSpec)))).toBe(true)
    expect(sameSpec(assessmentSpec, { ...assessmentSpec, scorecard: reordered })).toBe(true)
    expect(sameSpec(assessmentSpec, { ...assessmentSpec, scorecard: { ...card, name: 'Other' } })).toBe(false)
    expect(sameSpec(assessmentSpec, { ...assessmentSpec, scorecard: null })).toBe(false)
  })
})
