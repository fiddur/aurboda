import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { insertActivity, insertGoal, insertTimeSeries } from '../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { dayKey, dayStartInTz, shiftDayKey } from './day-keys.ts'
import { getGoalStreaks } from './goal-streaks.ts'
import { getGoalsProgress } from './goals.ts'
import { firstPeriodWeight } from './trends.ts'

const CONTAINER_TIMEOUT = 120_000

describe('trend goal progress integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('a series younger than its warm-up is scored on its own first sample, not on a climb from zero', async () => {
    const user = getTestUser()
    const start = new Date()
    start.setUTCHours(0, 0, 0, 0)
    await insertActivity(user, {
      activity_type: 'running',
      end_time: new Date(start.getTime() + 3_600_000),
      source: 'aurboda',
      start_time: start,
    })
    await insertGoal(user, {
      aggregation: 'sum',
      display_period: 'weekly',
      goal_type: 'trend',
      half_life_days: 15,
      id: '00000000-0000-4000-8000-000000001486',
      min: 1,
      pattern: 'running',
      source_type: 'activity_type',
    })

    const [progress] = await getGoalsProgress(user)

    expect(progress.goal_type).toBe('trend')
    expect(progress.current).toBeCloseTo(7 / firstPeriodWeight(15, 7), 6)
    expect(progress.current).toBeGreaterThan(1)
  })
})

describe('goal streaks integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const goalId = '00000000-0000-4000-8000-000000002128'
  const now = new Date('2026-05-04T12:00:00Z')

  // A 7-day window: 40k steps 7 days ago and 30k 2 days ago keep yesterday and the day before
  // at 70k, while three days ago is 40k and today starts at 30k.
  const stepsOn = (daysAgo: number, value: number) => ({
    metric: 'steps' as const,
    source: 'health_connect_aggregate' as const,
    time: new Date(dayStartInTz(shiftDayKey(dayKey(now, 'UTC'), -daysAgo), 'UTC').getTime() + 3_600_000),
    value,
  })

  const setUp = async (todaySteps: number) => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      stepsOn(7, 40_000),
      stepsOn(2, 30_000),
      ...(todaySteps > 0 ? [stepsOn(0, todaySteps)] : []),
    ])
    await insertGoal(user, { goal_type: 'metric', id: goalId, metric: 'steps', min: 70_000, window: '7d' })
    return user
  }

  test('on target the last two finished days and short today: open, with what today needs', async () => {
    const user = await setUp(0)

    expect(await getGoalStreaks(user, now)).toEqual([
      { completed_days: 2, id: goalId, streak: { days: 3, needed_today: 40_000, state: 'open' } },
    ])
  })

  test('on target today too: locked', async () => {
    const user = await setUp(40_000)

    expect(await getGoalStreaks(user, now)).toEqual([
      { completed_days: 2, id: goalId, streak: { days: 3, needed_tomorrow: 0, state: 'locked' } },
    ])
  })

  describe('a max-only goal counts no days before its first data', () => {
    const maxGoal = {
      goal_type: 'metric' as const,
      id: goalId,
      max: 100_000,
      metric: 'steps' as const,
      window: '7d',
    }

    test('no data at all: no streak', async () => {
      const user = getTestUser()
      await insertGoal(user, maxGoal)

      expect(await getGoalStreaks(user, now)).toEqual([{ completed_days: 0, id: goalId }])
    })

    test('data from three days ago, under the max: three days on target', async () => {
      const user = getTestUser()
      await insertTimeSeries(user, [stepsOn(3, 5_000), stepsOn(2, 5_000), stepsOn(1, 5_000)])
      await insertGoal(user, maxGoal)

      expect(await getGoalStreaks(user, now)).toEqual([
        { completed_days: 3, id: goalId, streak: { days: 3, state: 'on_target' } },
      ])
    })
  })
})
