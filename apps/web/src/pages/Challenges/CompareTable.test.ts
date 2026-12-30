// @vitest-environment jsdom
import type { ChallengeSpec, ChallengeStanding } from '@aurboda/api-spec'

import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, test } from 'vitest'

import { CompareTable } from './CompareTable'

const row = (id: string, name: string) => ({
  better: 'higher' as const,
  id,
  name,
  reference: { value: 10 },
  source: { metric: 'vo2_max', pick: 'latest' as const, type: 'metric' as const },
  window_months: 12,
})

const spec: ChallengeSpec = {
  aggregation: 'change',
  bucket_size: 'auto',
  pattern: 'scorecard',
  scorecard: {
    areas: [{ id: 'heart', name: 'Heart', rows: [row('vo2', 'VO2 max'), row('rest', 'Resting heart rate')] }],
    name: 'Our tests',
  },
  source_type: 'scorecard',
  unit: 'points',
}

const standing = (name: string, now: number): ChallengeStanding => ({
  breakdown: [
    { baseline: 60, current: now, id: 'vo2' },
    { baseline: 90, current: 90, id: 'rest' },
  ],
  buckets: [],
  display_name: name,
  identity_base_url: `https://aurboda.example/u/${name}`,
  last_updated: null,
  stale: false,
  status: 'active',
  total: now - 60,
})

const root = document.createElement('div')
const show = (standings: ChallengeStanding[]) =>
  act(() => render(h(CompareTable, { spec, standings, you: 'https://aurboda.example/u/maja' }), root))
const button = (text: string) =>
  [...root.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!
const click = (text: string) => act(() => button(text).click())
const rowNames = () => [...root.querySelectorAll('th[scope=row]')].map((th) => th.textContent)
const headers = () => [...root.querySelectorAll('thead th')].map((th) => th.textContent)

afterEach(() => act(() => render(null, root)))

test('areas are closed on a narrow screen and open on a press', () => {
  show([standing('ella', 84), standing('maja', 70)])
  expect(headers()).toEqual(['Test', 'You', 'ella'])
  expect(button('Heart').getAttribute('aria-expanded')).toBe('false')
  expect(rowNames()).toEqual([])

  click('Heart')
  expect(button('Heart').getAttribute('aria-expanded')).toBe('true')
  expect(rowNames()).toEqual(['VO2 max', 'Resting heart rate'])
  expect(root.querySelector('th[scope=row] ~ td ~ td')?.textContent).toBe('84 highest +24 largest gain')

  click('Differences')
  expect(rowNames()).toEqual(['VO2 max'])
})

test('shows eight members, then all of them', () => {
  show(Array.from({ length: 10 }, (_, i) => standing(`m${i}`, 80 - i)))
  expect(headers()).toHaveLength(9)
  click('Show all 10')
  expect(headers()).toHaveLength(11)
})
