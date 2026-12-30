import type { ScorecardComputedRow, ScorecardRow } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { assessmentCard, assessmentOptions, cardProblem, cardSize } from './assessment-card'

const row = (id: string, overrides: Partial<ScorecardComputedRow> = {}): ScorecardComputedRow => ({
  better: 'higher',
  id,
  name: `Test ${id}`,
  reference: { value: 10 },
  source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
  window_months: 12,
  ...overrides,
})

const definition = (id: string): ScorecardRow => ({
  better: 'higher',
  id,
  name: `Test ${id}`,
  reference: { value: 10 },
  source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
  window_months: 12,
})

const mine = {
  areas: [
    {
      id: 'a',
      name: 'A',
      rows: [row('one', { points: 80, remind: true, value: 8 }), row('own', { local_only: true })],
    },
    { id: 'b', name: 'B', rows: [row('own2', { local_only: true })] },
  ],
  name: 'Mine',
}

describe('assessmentCard', () => {
  test('takes the definition alone, without results, reminders and the tests only this server can read', () => {
    expect(assessmentCard(mine)).toEqual({
      card: { areas: [{ id: 'a', name: 'A', rows: [definition('one')] }], name: 'Mine' },
      leftOut: ['Test own', 'Test own2'],
    })
  })
})

describe('assessmentOptions', () => {
  const template = { areas: [{ id: 'a', name: 'A', rows: [definition('t')] }], id: 'galpin', name: 'Galpin' }

  test('my scorecard first, when it has a test', () => {
    expect(assessmentOptions(mine, [template]).map((o) => [o.value, o.label])).toEqual([
      ['own', 'My scorecard'],
      ['template:galpin', 'Galpin'],
    ])
    expect(assessmentOptions(null, [template]).map((o) => o.value)).toEqual(['template:galpin'])
    expect(assessmentOptions({ areas: [], name: 'Empty' }, [template]).map((o) => o.value)).toEqual([
      'template:galpin',
    ])
  })
})

describe('cardSize and cardProblem', () => {
  const card = (rows: ScorecardRow[]) => ({ areas: [{ id: 'a', name: 'A', rows }] })
  const unscored = { ...definition('x'), reference: undefined }

  test('counts the tests that give points', () => {
    expect(cardSize(card([definition('one'), unscored]))).toBe('1 test in 1 area')
    expect(
      cardSize({ areas: [{ rows: [definition('a'), definition('b')] }, { rows: [definition('c')] }] }),
    ).toBe('3 tests in 2 areas')
  })

  test('says why a card can not be scored', () => {
    expect(cardProblem(card([definition('one'), unscored]))).toBeUndefined()
    expect(cardProblem(card([unscored]))).toMatch(/no test with a level/)
    expect(cardProblem(card(Array.from({ length: 61 }, (_, i) => definition(`t${i}`))))).toMatch(
      /at most 60 tests.*61/,
    )
  })
})
