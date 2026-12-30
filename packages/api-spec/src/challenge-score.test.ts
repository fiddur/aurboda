import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { compareScores, competitionRanks, formatPercentChange, standingScore } from './challenge-score.ts'
import { canScoreImprovement, challengeSpecSchema } from './schemas/challenges.ts'

const strength = {
  aggregation: 'pct_change',
  pattern: 'strength_score',
  source_type: 'metric',
  unit: '%',
} as const

const pushUps = {
  aggregation: 'pct_change',
  filter_field: 'sets.exercise',
  filter_value: 'Push-ups',
  measure: 'max_reps',
  pattern: 'strength_training',
  source_type: 'activity_type',
  unit: '%',
} as const

const messages = (spec: unknown): string[] =>
  challengeSpecSchema.safeParse(spec).error?.issues.map((i) => i.message) ?? []

describe('challengeSpecSchema with pct_change', () => {
  it('takes the strength scores and VO2 max', () => {
    for (const pattern of ['strength_score', 'strength_score_chest', 'vo2_max']) {
      assert.deepEqual(messages({ ...strength, pattern }), [])
    }
  })

  it('refuses any other metric', () => {
    for (const pattern of ['weight', 'hrv', 'fitness_score', 'steps', 'my_custom']) {
      assert.deepEqual(messages({ ...strength, pattern }), [
        'Improvement can be scored for the strength scores and VO2 max only',
      ])
    }
  })

  it('takes a record on one exercise', () => {
    for (const measure of ['e1rm', 'max_weight', 'max_time', 'max_reps']) {
      assert.deepEqual(messages({ ...pushUps, measure }), [])
    }
  })

  it('refuses a summed measure, no exercise, another item field and a whole activity type', () => {
    const refused = [
      'Improvement on an activity needs one exercise and a record to beat: best e1RM, max weight, longest hold or most reps in a set',
    ]
    assert.deepEqual(messages({ ...pushUps, measure: 'volume' }), refused)
    assert.deepEqual(messages({ ...pushUps, filter_field: undefined, filter_value: undefined }), refused)
    assert.deepEqual(messages({ ...pushUps, filter_field: 'sets.set_type', filter_value: 'normal' }), refused)
    assert.deepEqual(
      messages({ aggregation: 'pct_change', pattern: 'running', source_type: 'activity_type', unit: '%' }),
      refused,
    )
  })

  it('is given in %', () => {
    assert.deepEqual(messages({ ...strength, unit: 'points' }), ['The unit of an improvement is %'])
  })

  it('leaves the other scorings alone', () => {
    assert.deepEqual(messages({ ...strength, aggregation: 'sum', pattern: 'steps', unit: 'steps' }), [])
  })
})

describe('canScoreImprovement', () => {
  it('needs the exercise as well as the measure', () => {
    assert.equal(canScoreImprovement(pushUps), true)
    assert.equal(canScoreImprovement({ ...pushUps, filter_value: undefined }), false)
    assert.equal(canScoreImprovement(strength), true)
  })
})

describe('standingScore', () => {
  it('is the total for the scorings without a baseline', () => {
    assert.equal(standingScore('sum', { total: 12 }), 12)
    assert.equal(standingScore('max', { baseline: null, total: 0 }), 0)
  })

  it('is no score for an improvement without a baseline', () => {
    assert.equal(standingScore('pct_change', { baseline: 62, total: 0 }), 0)
    assert.equal(standingScore('pct_change', { baseline: 62, total: -4.5 }), -4.5)
    assert.equal(standingScore('pct_change', { baseline: null, total: 0 }), null)
    assert.equal(standingScore('pct_change', { total: 0 }), null)
  })
})

describe('compareScores and competitionRanks', () => {
  it('puts the highest first and no score last', () => {
    assert.deepEqual([null, -3, 0, 14.2].toSorted(compareScores), [14.2, 0, -3, null])
  })

  it('shares a rank between equal scores and skips after it', () => {
    assert.deepEqual(competitionRanks([10, 10, 5]), [1, 1, 3])
  })

  it('never ties a score of 0 with no score, which share the last rank', () => {
    assert.deepEqual(competitionRanks([14.2, 0, null, null]), [1, 2, 3, 3])
    assert.deepEqual(competitionRanks([null]), [1])
  })
})

describe('formatPercentChange', () => {
  it('writes the sign and at most one decimal', () => {
    assert.equal(formatPercentChange(14.23), '+14.2%')
    assert.equal(formatPercentChange(10), '+10%')
    assert.equal(formatPercentChange(-3.06), '−3.1%')
    assert.equal(formatPercentChange(0), '0%')
    assert.equal(formatPercentChange(-0.04), '0%')
  })
})
