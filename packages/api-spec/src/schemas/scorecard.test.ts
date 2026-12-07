import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { fitnessScorecardConfigSchema } from './dashboard.ts'
import {
  defaultScorecardRemindDays,
  fitnessScorecardWidgetData,
  type Scorecard,
  type ScorecardComputedRow,
  scorecardRemindDays,
  scorecardRowSchema,
} from './scorecard.ts'

const row = (over: Partial<ScorecardComputedRow> & Pick<ScorecardComputedRow, 'id' | 'name'>) =>
  ({
    better: 'higher',
    source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
    window_months: 12,
    ...over,
  }) as ScorecardComputedRow

const scorecard: Scorecard = {
  areas: [
    {
      id: 'cardio',
      name: 'Cardio',
      rows: [
        row({
          at: '2026-11-01T00:00:00.000Z',
          expires_at: '2027-11-01T00:00:00.000Z',
          id: 'vo2',
          minimum_value: 30,
          name: 'VO2 max',
          points: 110,
          reference_value: 50,
          sides: [],
          unit: 'ml/kg/min',
          value: 55,
        }),
        row({
          expired: { at: '2024-01-01T00:00:00.000Z', value: 40 },
          id: 'rhr',
          name: 'Resting HR',
          unit: 'bpm',
        }),
        row({ id: 'none', missing: ['sex'], name: 'No value' }),
      ],
      score: 110,
    },
    { id: 'strength', name: 'Strength', rows: [] },
  ],
  areas_scored: 1,
  areas_total: 1,
  at: '2026-12-01T00:00:00.000Z',
  created_at: '2026-10-01T00:00:00.000Z',
  id: 'sc',
  name: 'Galpin',
  score: 110,
  updated_at: '2026-10-01T00:00:00.000Z',
}

describe('fitnessScorecardWidgetData', () => {
  it('show score: the score only, no areas', () => {
    assert.deepEqual(fitnessScorecardWidgetData(scorecard, 'score'), {
      areas_scored: 1,
      areas_total: 1,
      name: 'Galpin',
      score: 110,
    })
  })

  it('show areas: each area with its score, no rows', () => {
    const data = fitnessScorecardWidgetData(scorecard, 'areas')
    assert.deepEqual(data.areas, [
      { id: 'cardio', name: 'Cardio', score: 110 },
      { id: 'strength', name: 'Strength' },
    ])
  })

  it('show tests: each row with only what the card draws', () => {
    const data = fitnessScorecardWidgetData(scorecard, 'tests')
    const rows = data.areas?.[0]?.rows
    assert.deepEqual(rows, [
      { id: 'vo2', name: 'VO2 max', points: 110, unit: 'ml/kg/min', value: 55 },
      { expired: true, id: 'rhr', name: 'Resting HR', unit: 'bpm' },
      { id: 'none', name: 'No value' },
    ])
    assert.deepEqual(Object.keys(rows?.[0] ?? {}).sort(), ['id', 'name', 'points', 'unit', 'value'])
    assert.deepEqual(data.areas?.[1]?.rows, [])
  })

  it('keeps a null score', () => {
    assert.equal(fitnessScorecardWidgetData({ ...scorecard, score: null }, 'score').score, null)
  })
})

describe('fitnessScorecardConfigSchema', () => {
  it('defaults show to areas', () => {
    assert.deepEqual(fitnessScorecardConfigSchema.parse({}), { show: 'areas' })
  })
})

describe('scorecardRowSchema reminders', () => {
  const base = {
    id: 'vo2',
    name: 'VO2 max',
    source: { metric: 'vo2_max', type: 'metric' },
  }

  it('leaves remind and remind_days_before absent when not given', () => {
    const parsed = scorecardRowSchema.parse(base)
    assert.equal('remind' in parsed, false)
    assert.equal('remind_days_before' in parsed, false)
  })

  it('accepts remind and remind_days_before within 1..180', () => {
    const parsed = scorecardRowSchema.parse({ ...base, remind: false, remind_days_before: 180 })
    assert.equal(parsed.remind, false)
    assert.equal(parsed.remind_days_before, 180)
    assert.equal(scorecardRowSchema.safeParse({ ...base, remind_days_before: 1 }).success, true)
  })

  it('refuses remind_days_before outside 1..180 or not whole', () => {
    for (const remind_days_before of [0, 181, 2.5]) {
      assert.equal(scorecardRowSchema.safeParse({ ...base, remind_days_before }).success, false)
    }
  })
})

describe('defaultScorecardRemindDays', () => {
  it('is a quarter of the window, at most 30 days', () => {
    assert.deepEqual([1, 2, 3, 4, 12, 60].map(defaultScorecardRemindDays), [7, 15, 22, 30, 30, 30])
  })
})

describe('scorecardRemindDays', () => {
  it('is the stored lead, else the default for the window', () => {
    assert.equal(scorecardRemindDays({ remind_days_before: 3, window_months: 1 }), 3)
    assert.equal(scorecardRemindDays({ window_months: 1 }), 7)
    assert.equal(scorecardRemindDays({ window_months: 12 }), 30)
  })
})
