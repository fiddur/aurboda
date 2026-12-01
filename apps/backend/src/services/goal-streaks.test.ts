import type { GoalHistoryDay, GoalProgress } from '@aurboda/api-spec'

import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  completedStreakDays,
  goalStreakEntries,
  trailingMetDays,
  widgetGoalsProgress,
} from './goal-streaks.ts'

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

const zoneGoal: GoalProgress = {
  current: 4500,
  goal_type: 'metric',
  id: 'a0000003-0000-4000-8000-000000000003',
  losing_tomorrow: 540,
  metric: 'hr_zone_2_sec',
  min: 6480,
  unit: 'sec',
  window: '1w',
}

const stepsGoal: GoalProgress = {
  current: 80000,
  goal_type: 'metric',
  id: 'a0000001-0000-4000-8000-000000000001',
  losing_tomorrow: 9000,
  metric: 'steps',
  min: 70000,
  unit: 'count',
  window: '1w',
}

describe('goalStreakEntries', () => {
  test('one entry per goal in goal order, with a streak only where there is one', () => {
    const completed = new Map([
      [stepsGoal.id, 0],
      [zoneGoal.id, 10],
    ])
    expect(goalStreakEntries([zoneGoal, stepsGoal], completed)).toEqual([
      { completed_days: 0, id: stepsGoal.id, streak: { days: 1, needed_tomorrow: 0, state: 'locked' } },
      { completed_days: 10, id: zoneGoal.id, streak: { days: 11, needed_today: 1980, state: 'open' } },
    ])
  })
})

describe('widgetGoalsProgress', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('adds each goal’s streak to its row', async () => {
    const rows = await widgetGoalsProgress(
      Promise.resolve([zoneGoal, stepsGoal]),
      Promise.resolve(
        new Map([
          [zoneGoal.id, 10],
          [stepsGoal.id, 0],
        ]),
      ),
    )
    expect(rows[0]).toMatchObject({
      streak_days: 11,
      streak_needed_today: 1980,
      streak_state: 'open',
      title: 'Zone 2',
    })
    expect(rows[1]).toMatchObject({ streak_days: 1, streak_state: 'locked', title: 'Steps' })
    expect(rows[1]).not.toHaveProperty('streak_needed_today')
  })

  test('a goal with no streak gets no streak fields', async () => {
    const [row] = await widgetGoalsProgress(
      Promise.resolve([zoneGoal]),
      Promise.resolve(new Map([[zoneGoal.id, 0]])),
    )
    expect(row).not.toHaveProperty('streak_days')
    expect(row).not.toHaveProperty('streak_state')
  })

  test('a failed streak walk still returns the progress rows, without streaks', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rows = await widgetGoalsProgress(
      Promise.resolve([zoneGoal, stepsGoal]),
      Promise.reject(new Error('history failed')),
    )
    expect(rows.map((r) => r.title)).toEqual(['Zone 2', 'Steps'])
    expect(rows.every((r) => r.streak_days === undefined && r.streak_state === undefined)).toBe(true)
    expect(warn).toHaveBeenCalledOnce()
  })

  test('a failed progress fails the widget', async () => {
    await expect(
      widgetGoalsProgress(Promise.reject(new Error('progress failed')), Promise.resolve(new Map())),
    ).rejects.toThrow('progress failed')
  })
})
