import type { ChallengeOwnTestRow } from '@aurboda/api-spec'

import { expect, test } from 'vitest'

import { ownProfileUrl, testsWithoutResult, withoutResultLabel } from './own-tests'

const row = (id: string, overrides: Partial<ChallengeOwnTestRow> = {}): ChallengeOwnTestRow => ({
  better: 'higher',
  id,
  name: id,
  reference: { value: 10 },
  source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
  window_months: 12,
  ...overrides,
})

test('testsWithoutResult: tests that give points, with nothing inside or before the challenge', () => {
  const rows = [
    row('none'),
    row('expired', { expired: { at: '2025-01-01T00:00:00.000Z', value: 8 } }),
    row('taken', { current_points: 80, value: 8 }),
    row('left its window in the challenge', { current_points: 80 }),
    row('needs a height', { missing: ['height'], value: 8 }),
    row('no level', { reference: undefined }),
  ]
  expect(testsWithoutResult([{ id: 'a', name: 'A', rows }]).map((r) => r.id)).toEqual(['none', 'expired'])
})

test('withoutResultLabel', () => {
  expect(withoutResultLabel(1)).toBe('1 test without a result yet')
  expect(withoutResultLabel(6)).toBe('6 tests without a result yet')
})

test('ownProfileUrl', () => {
  expect(ownProfileUrl('https://aurboda.example', 'maja')).toBe('https://aurboda.example/u/maja')
  expect(ownProfileUrl('https://aurboda.example', undefined)).toBeUndefined()
})
