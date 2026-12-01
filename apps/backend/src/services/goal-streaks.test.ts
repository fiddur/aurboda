import type { GoalHistoryDay } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import { completedStreakDays, trailingMetDays } from './goal-streaks.ts'

const series = (statuses: GoalHistoryDay['status'][], withToday = true): GoalHistoryDay[] => {
  const days = statuses.map((status, i) => ({
    date: `2026-01-${String(i + 1).padStart(2, '0')}`,
    partial: false,
    status,
    value: 0,
  }))
  return withToday ? [...days, { date: '2026-02-01', partial: true, status: 'below', value: 0 }] : days
}

const fakeHistory = (statusAt: (daysAgo: number) => GoalHistoryDay['status'], available = Infinity) => {
  const calls: number[] = []
  const fetchDays = async (lookback: number): Promise<GoalHistoryDay[]> => {
    calls.push(lookback)
    const n = Math.min(lookback, available)
    return series(Array.from({ length: n }, (_, i) => statusAt(n - i)))
  }
  return { calls, fetchDays }
}

describe('trailingMetDays', () => {
  test('counts met days back from the newest completed day, ignoring today', () => {
    expect(trailingMetDays(series(['met', 'below', 'met', 'met']))).toEqual({ count: 2, exhausted: false })
  })

  test('exhausted when every completed day is met', () => {
    expect(trailingMetDays(series(['met', 'met', 'met']))).toEqual({ count: 3, exhausted: true })
  })

  test('yesterday not met: 0', () => {
    expect(trailingMetDays(series(['met', 'over']))).toEqual({ count: 0, exhausted: false })
  })

  test('no completed days: 0, exhausted', () => {
    expect(trailingMetDays(series([]))).toEqual({ count: 0, exhausted: true })
  })
})

describe('completedStreakDays', () => {
  test('stops at the first lookback when yesterday is below', async () => {
    const { calls, fetchDays } = fakeHistory((ago) => (ago === 1 ? 'below' : 'met'))
    expect(await completedStreakDays(fetchDays)).toBe(0)
    expect(calls).toEqual([7])
  })

  test('escalates while the run fills the list', async () => {
    const { calls, fetchDays } = fakeHistory((ago) => (ago <= 50 ? 'met' : 'below'))
    expect(await completedStreakDays(fetchDays)).toBe(50)
    expect(calls).toEqual([7, 30, 120])
  })

  test('stops when the series is shorter than the lookback', async () => {
    const { calls, fetchDays } = fakeHistory(() => 'met', 20)
    expect(await completedStreakDays(fetchDays)).toBe(20)
    expect(calls).toEqual([7, 30])
  })

  test('caps at the last lookback', async () => {
    const { calls, fetchDays } = fakeHistory(() => 'met')
    expect(await completedStreakDays(fetchDays, [2, 5])).toBe(5)
    expect(calls).toEqual([2, 5])
  })
})
