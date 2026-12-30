import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import type { ScorecardDefinition } from './schemas/scorecard.ts'

import {
  assessmentTotals,
  challengeBreakdownKind,
  changePercent,
  compareScores,
  competitionRanks,
  formatChange,
  formatPercentChange,
  formatSigned,
  standingScore,
} from './challenge-score.ts'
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

const testRow = (id: string, reference = true): ScorecardDefinition['areas'][number]['rows'][number] => ({
  better: 'higher',
  id,
  minimum: { value: 10 },
  name: id,
  ...(reference && { reference: { value: 20 } }),
  source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
  window_months: 12,
})

const card: ScorecardDefinition = {
  areas: [
    { id: 'aerobic', name: 'Aerobic', rows: [testRow('a1'), testRow('a2')] },
    { id: 'strength', name: 'Strength', rows: [testRow('s1'), testRow('s2'), testRow('note', false)] },
    { id: 'notes', name: 'Notes', rows: [testRow('only_minimum', false)] },
  ],
  name: 'My card',
}

const assessment = {
  aggregation: 'change',
  pattern: 'scorecard',
  scorecard: card,
  source_type: 'scorecard',
  unit: 'points',
} as const

describe('challengeSpecSchema with a scorecard', () => {
  it('takes a card scored by its change in points', () => {
    assert.deepEqual(messages(assessment), [])
  })

  it('keeps change and scorecard together', () => {
    assert.deepEqual(messages({ ...strength, aggregation: 'change', unit: 'points' }), [
      'A scorecard is scored with aggregation change, and only a scorecard is',
    ])
    assert.deepEqual(messages({ ...assessment, aggregation: 'sum' }), [
      'A scorecard is scored with aggregation change, and only a scorecard is',
    ])
    assert.deepEqual(messages({ ...assessment, scorecard: undefined }), [
      'Give the scorecard for source_type scorecard, and only then',
    ])
    assert.deepEqual(messages({ ...strength, scorecard: card }), [
      'Give the scorecard for source_type scorecard, and only then',
    ])
  })

  it('takes no measure and one pattern and unit', () => {
    assert.notDeepEqual(messages({ ...assessment, measure: 'max_reps' }), [])
    for (const wrong of [{ pattern: 'galpin' }, { unit: '%' }]) {
      assert.deepEqual(messages({ ...assessment, ...wrong }), [
        'An assessment challenge has the pattern scorecard and the unit points',
      ])
    }
  })

  it('needs a test that gives points, and has at most 60', () => {
    const withRows = (rows: ScorecardDefinition['areas'][number]['rows']) => ({
      ...assessment,
      scorecard: { areas: [{ id: 'a', name: 'A', rows }], name: 'Card' },
    })
    assert.deepEqual(messages(withRows([testRow('note', false)])), [
      'The scorecard needs a test with a level that gives 100 points',
    ])
    const many = (count: number, areas: number) => ({
      ...assessment,
      scorecard: {
        areas: Array.from({ length: areas }, (_, area) => ({
          id: `a${area}`,
          name: 'A',
          rows: Array.from({ length: count / areas }, (__, row) => testRow(`r${area}_${row}`)),
        })),
        name: 'Card',
      },
    })
    assert.deepEqual(messages(many(60, 5)), [])
    assert.ok(messages(many(65, 5)).includes('The scorecard can have at most 60 tests'))
  })
})

describe('challengeBreakdownKind', () => {
  it('follows from the spec', () => {
    assert.equal(challengeBreakdownKind(assessment), 'scorecard')
    assert.equal(challengeBreakdownKind(strength), 'strength_groups')
    assert.equal(challengeBreakdownKind({ ...strength, pattern: 'strength_score_chest' }), null)
    assert.equal(challengeBreakdownKind({ ...strength, aggregation: 'max' }), null)
    assert.equal(challengeBreakdownKind(pushUps), null)
  })
})

describe('assessmentTotals', () => {
  it('is the mean over an area, then over the areas that give points', () => {
    const totals = assessmentTotals(card, [
      { baseline: 60, current: 80, id: 'a1' },
      { baseline: 100, current: 100, id: 'a2' },
      { baseline: 50, current: 54, id: 's1' },
      { baseline: null, current: null, id: 's2' },
    ])
    assert.deepEqual(totals, {
      areas: [
        { gain: 10, id: 'aerobic', points: 90 },
        { gain: 2, id: 'strength', points: 54 },
      ],
      baseline: 52.5,
      current: 58.5,
      tested: 3,
      tests: 4,
      total: 6,
    })
  })

  it('counts points above 125 as 125', () => {
    const totals = assessmentTotals(card, [{ baseline: 100, current: 140, id: 'a1' }])
    assert.deepEqual(totals.areas[0], { gain: 12.5, id: 'aerobic', points: 125 })
    assert.equal(totals.total, 6.25)
  })

  it('has no score without a start value', () => {
    const totals = assessmentTotals(card, [{ baseline: null, current: null, id: 'a1' }])
    assert.deepEqual(
      { baseline: totals.baseline, current: totals.current, tested: totals.tested, total: totals.total },
      { baseline: null, current: null, tested: 0, total: 0 },
    )
    assert.deepEqual(totals.areas[0], { gain: 0, id: 'aerobic', points: null })
  })

  it('leaves out ids the card does not have and tests without a reference', () => {
    const totals = assessmentTotals(card, [
      { baseline: 0, current: 100, id: 'unknown' },
      { baseline: 0, current: 100, id: 'note' },
    ])
    assert.equal(totals.baseline, null)
    assert.equal(totals.tested, 0)
  })

  it('rounds to two decimals', () => {
    const three: ScorecardDefinition = {
      areas: ['x', 'y', 'z'].map((id) => ({ id, name: id, rows: [testRow(`${id}1`)] })),
      name: 'Three',
    }
    assert.equal(assessmentTotals(three, [{ baseline: 10, current: 20, id: 'x1' }]).total, 3.33)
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
    assert.equal(standingScore('change', { baseline: null, total: 0 }), null)
    assert.equal(standingScore('change', { baseline: 0, total: 4.2 }), 4.2)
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

describe('formatChange', () => {
  it('writes points with their sign and unit', () => {
    assert.equal(formatChange('change', 4.23), '+4.2 points')
    assert.equal(formatChange('change', 1), '+1 point')
    assert.equal(formatChange('change', -3.06), '−3.1 points')
    assert.equal(formatChange('change', 0), '0 points')
  })

  it('writes an improvement in percent, and nothing for the other scorings', () => {
    assert.equal(formatChange('pct_change', 14.2), '+14.2%')
    assert.equal(formatChange('sum', 14.2), undefined)
    assert.equal(formatChange(undefined, 14.2), undefined)
  })

  it('writes a bare signed number', () => {
    assert.equal(formatSigned(4.23), '+4.2')
  })
})

describe('changePercent', () => {
  it('is left out at a start of 0 and without one', () => {
    assert.equal(changePercent({ baseline: 40, total: 4.8 }), 12)
    assert.equal(changePercent({ baseline: 0, total: 4.8 }), null)
    assert.equal(changePercent({ baseline: null, total: 0 }), null)
  })
})
