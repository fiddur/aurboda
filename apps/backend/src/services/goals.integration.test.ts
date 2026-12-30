import { goalPreviewBodySchema } from '@aurboda/api-spec'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { insertActivity, insertGoal, insertTimeSeries } from '../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { dayKey, dayStartInTz, shiftDayKey } from './day-keys.ts'
import { getGoalHistory } from './goal-history.ts'
import { getGoalStreaks } from './goal-streaks.ts'
import { getGoalPreview, getGoalsProgress } from './goals.ts'
import { loadExerciseEntryResolver, setItemValueIdentity } from './item-value-identities.ts'
import { muscleGroupWeights, round2 } from './muscle-group-measures.ts'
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

describe('goal preview integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const id = '00000000-0000-4000-8000-000000002736'
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000)

  test('a trend: the progress of the same goal once stored', async () => {
    const user = getTestUser()
    for (const days of [1, 4, 9]) {
      await insertActivity(user, {
        activity_type: 'running',
        end_time: new Date(daysAgo(days).getTime() + 3_600_000),
        source: 'aurboda',
        start_time: daysAgo(days),
      })
    }
    const definition = {
      aggregation: 'count' as const,
      display_period: 'monthly' as const,
      goal_type: 'trend' as const,
      half_life_days: 7,
      pattern: 'running',
      source_type: 'activity_type' as const,
    }

    const preview = await getGoalPreview(user, definition)
    await insertGoal(user, { ...definition, id, min: 8 })
    const [progress] = await getGoalsProgress(user)

    expect(preview.current).toBeGreaterThan(0)
    expect(preview).toEqual({ current: progress.current, title: 'Running', unit: 'per month' })
  })

  test('a metric total: the progress of the same goal once stored', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      { metric: 'steps', source: 'health_connect_aggregate', time: daysAgo(2), value: 9_000 },
      { metric: 'steps', source: 'health_connect_aggregate', time: daysAgo(12), value: 5_000 },
    ])
    const definition = { goal_type: 'metric' as const, metric: 'steps' as const, window: '7d' }

    const preview = await getGoalPreview(user, definition)
    await insertGoal(user, { ...definition, id, min: 70_000 })
    const [progress] = await getGoalsProgress(user)

    expect(preview).toEqual({ current: 9_000, title: 'Steps', unit: 'count' })
    expect(preview.current).toBe(progress.current)
  })

  test('the longest window that is let through is one that dates can hold', async () => {
    const window = '365000d'
    expect(goalPreviewBodySchema.safeParse({ goal_type: 'metric', metric: 'steps', window }).success).toBe(
      true,
    )
    expect(await getGoalPreview(getTestUser(), { goal_type: 'metric', metric: 'steps', window })).toEqual({
      current: 0,
      title: 'Steps',
      unit: 'count',
    })
  })
})

describe('muscle-group measure goal integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const type = 'strength_training'
  const field = 'sets.exercise'
  const chestId = '00000000-0000-4000-8000-000000001684'
  const forearmsId = '00000000-0000-4000-8000-000000001685'
  const bench = { exercise: 'Barbell Bench Press', reps: 5, weight: 60 }

  const resolver = async (user: string) => {
    const resolve = await loadExerciseEntryResolver(user, type, field)
    if (!resolve) throw new Error('strength_training has no catalogue-backed sets.exercise')
    return resolve
  }

  const setUp = async () => {
    const user = getTestUser()
    const today = dayKey(new Date(), 'UTC')
    const start = new Date(dayStartInTz(shiftDayKey(today, -2), 'UTC').getTime() + 12 * 3_600_000)
    await insertActivity(user, {
      activity_type: type,
      data: { sets: [bench, bench, bench] },
      end_time: new Date(start.getTime() + 3_600_000),
      external_id: 'bench-day',
      source: 'gravl',
      start_time: start,
    })
    const benchEntry = (await resolver(user))('Barbell Bench Press')
    if (!benchEntry) throw new Error('Barbell Bench Press is not in the catalogue')
    const { chest: chestWeight = 0, forearms: forearmsWeight = 0 } = muscleGroupWeights(benchEntry)
    const chest = round2(3 * chestWeight)
    const forearms = round2(3 * forearmsWeight)
    const goal = (id: string, group: string, min: number) => ({
      activity_type: type,
      aggregation: 'sum' as const,
      filter_field: `${field}.muscle_group`,
      filter_value: group,
      goal_type: 'measure' as const,
      id,
      measure: 'set_count' as const,
      min,
      window: '7d',
    })
    await insertGoal(user, goal(chestId, 'chest', chest))
    await insertGoal(user, goal(forearmsId, 'forearms', forearms))
    return { chest, forearms, user }
  }

  const currentOf = async (user: string) =>
    Object.fromEntries((await getGoalsProgress(user)).map((p) => [p.id, p.current]))

  test('progress sums the weighted working sets, fractions as they are', async () => {
    const { chest, forearms, user } = await setUp()

    expect(chest).toBeGreaterThan(0)
    expect(forearms % 1).not.toBe(0)
    expect(await currentOf(user)).toEqual({ [chestId]: chest, [forearmsId]: forearms })
  })

  test('the history judges each day by its rolling weighted sum', async () => {
    const { chest, user } = await setUp()

    const history = await getGoalHistory(user, chestId, { bucket: 'day', lookback_days: 3 })

    expect(history?.days?.map((d) => [d.value, d.status])).toEqual([
      [0, 'below'],
      [chest, 'met'],
      [chest, 'met'],
      [chest, 'met'],
    ])
  })

  test('the streak counts the days since the first session, locked once met today', async () => {
    const { user } = await setUp()

    const streaks = await getGoalStreaks(user)

    expect(streaks.find((s) => s.id === chestId)).toMatchObject({
      completed_days: 2,
      streak: { state: 'locked' },
    })
  })

  test('remapping the exercise moves the goal on the next read', async () => {
    const { user } = await setUp()
    const squat = (await resolver(user))('Barbell Squat')
    if (!squat) throw new Error('Barbell Squat is not in the catalogue')
    expect(muscleGroupWeights(squat).chest).toBeUndefined()

    const remapped = await setItemValueIdentity(user, type, {
      field,
      key: squat.key,
      value: 'Barbell Bench Press',
    })

    expect(remapped.success).toBe(true)
    expect((await currentOf(user))[chestId]).toBe(0)
  })
})
