import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { measureFilterSubject } from './chart-data.ts'
import {
  goalPreviewBodySchema,
  goalSchema,
  type GoalProgress,
  goalStatus,
  goalStreak,
  measureGoalSchema,
  type MeasureGoalProgress,
  type MetricGoalProgress,
  type TrendGoalProgress,
  trendGoalTitle,
} from './goals.ts'

const id = '00000000-0000-4000-8000-000000002128'

const metric = (over: Partial<MetricGoalProgress> = {}): MetricGoalProgress => ({
  current: 0,
  goal_type: 'metric',
  id,
  losing_tomorrow: 0,
  metric: 'hr_zone_2_sec',
  min: 9000,
  unit: 'sec',
  window: '7d',
  ...over,
})

const measure = (over: Partial<MeasureGoalProgress> = {}): MeasureGoalProgress => ({
  activity_type: 'strength_training',
  activity_type_name: 'Strength training',
  aggregation: 'max',
  current: 0,
  goal_type: 'measure',
  id,
  losing_tomorrow: 0,
  measure: 'e1rm',
  min: 100,
  unit: 'kg',
  window: '30d',
  ...over,
})

const trend = (over: Partial<TrendGoalProgress> = {}): TrendGoalProgress => ({
  current: 0,
  display_period: 'monthly',
  display_unit: 'per month',
  goal_type: 'trend',
  id,
  min: 4,
  pattern: 'running',
  pattern_name: 'Running',
  source_type: 'activity_type',
  ...over,
})

describe('goalStatus', () => {
  it('min only', () => {
    assert.equal(goalStatus(9, 10), 'below')
    assert.equal(goalStatus(10, 10), 'met')
    assert.equal(goalStatus(11, 10), 'met')
  })

  it('max only', () => {
    assert.equal(goalStatus(0, undefined, 5), 'met')
    assert.equal(goalStatus(5, undefined, 5), 'met')
    assert.equal(goalStatus(5.1, undefined, 5), 'over')
  })

  it('min and max', () => {
    assert.equal(goalStatus(2, 3, 6), 'below')
    assert.equal(goalStatus(3, 3, 6), 'met')
    assert.equal(goalStatus(6, 3, 6), 'met')
    assert.equal(goalStatus(7, 3, 6), 'over')
  })
})

describe('goalStreak', () => {
  it('over: no streak', () => {
    assert.equal(goalStreak(metric({ current: 700, max: 600, min: 300 }), 5), undefined)
  })

  it('met and lockable: locked, today counted, with what tomorrow needs', () => {
    assert.deepEqual(goalStreak(metric({ current: 9500, losing_tomorrow: 1000 }), 10), {
      days: 11,
      needed_tomorrow: 500,
      state: 'locked',
    })
  })

  it('met and lockable with no finished days: locked at 1', () => {
    assert.deepEqual(goalStreak(metric({ current: 9000 }), 0), {
      days: 1,
      needed_tomorrow: 0,
      state: 'locked',
    })
  })

  it('locked: tomorrow covered is 0, never negative', () => {
    assert.equal(goalStreak(metric({ current: 20000, losing_tomorrow: 1000 }), 3)?.needed_tomorrow, 0)
  })

  it('a measure max goal with a min and a calendar window locks', () => {
    assert.deepEqual(goalStreak(measure({ current: 105, losing_tomorrow: 105 }), 30), {
      days: 31,
      needed_tomorrow: 100,
      state: 'locked',
    })
  })

  it('met, not lockable (has a max), with finished days: on target', () => {
    assert.deepEqual(goalStreak(metric({ current: 400, max: 600, min: 300 }), 82), {
      days: 82,
      state: 'on_target',
    })
  })

  it('met, not lockable (trend), with finished days: on target', () => {
    assert.deepEqual(goalStreak(trend({ current: 5 }), 12), { days: 12, state: 'on_target' })
  })

  it('met, not lockable (rolling window), with finished days: on target', () => {
    assert.deepEqual(goalStreak(metric({ current: 9500, window: '24h' }), 2), {
      days: 2,
      state: 'on_target',
    })
  })

  it('met, not lockable, no finished days: no streak', () => {
    assert.equal(goalStreak(metric({ current: 400, max: 600, min: 300 }), 0), undefined)
    assert.equal(goalStreak(trend({ current: 5 }), 0), undefined)
  })

  it('below with no finished days: no streak', () => {
    assert.equal(goalStreak(metric({ current: 100 }), 0), undefined)
  })

  it('below with finished days, metric: open with what today needs', () => {
    assert.deepEqual(goalStreak(metric({ current: 7020 }), 10), {
      days: 11,
      needed_today: 1980,
      state: 'open',
    })
  })

  it('below, measure sum goal: open with what today needs', () => {
    assert.deepEqual(goalStreak(measure({ aggregation: 'sum', current: 4000, min: 5000 }), 3), {
      days: 4,
      needed_today: 1000,
      state: 'open',
    })
  })

  it('below, measure max goal: open without an amount', () => {
    assert.deepEqual(goalStreak(measure({ current: 90 }), 30), { days: 31, state: 'open' })
  })

  it('below, trend goal: open without an amount', () => {
    assert.deepEqual(goalStreak(trend({ current: 3 }), 11), { days: 12, state: 'open' })
  })

  it('below, rolling window: open without an amount', () => {
    const progress: GoalProgress = metric({ current: 100, window: '24h' })
    assert.deepEqual(goalStreak(progress, 4), { days: 5, state: 'open' })
  })
})

describe('measureGoalSchema with a muscle-group filter', () => {
  const chestGoal = {
    activity_type: 'strength_training',
    aggregation: 'sum',
    filter_field: 'sets.exercise.muscle_group',
    filter_value: 'chest',
    goal_type: 'measure',
    id,
    measure: 'set_count',
    min: 10,
    window: '7d',
  }

  it('accepts a weekly set count on a muscle group', () => {
    assert.equal(measureGoalSchema.safeParse(chestGoal).success, true)
  })

  it('accepts a range', () => {
    assert.equal(measureGoalSchema.safeParse({ ...chestGoal, max: 12 }).success, true)
  })

  it('accepts volume', () => {
    assert.equal(measureGoalSchema.safeParse({ ...chestGoal, measure: 'volume' }).success, true)
  })

  it('rejects a value that is not a muscle group key', () => {
    const result = measureGoalSchema.safeParse({ ...chestGoal, filter_value: 'chests' })
    assert.equal(result.success, false)
    assert.deepEqual(result.error?.issues[0].path, ['filter_value'])
  })

  it('rejects a measure that is not summed', () => {
    const result = measureGoalSchema.safeParse({ ...chestGoal, aggregation: 'max', measure: 'e1rm' })
    assert.equal(result.success, false)
    assert.deepEqual(result.error?.issues[0].path, ['measure'])
  })

  it('rejects a path that is neither an item path nor a muscle-group path', () => {
    assert.equal(
      measureGoalSchema.safeParse({ ...chestGoal, filter_field: 'sets.exercise.foo' }).success,
      false,
    )
  })

  it('still accepts an exercise filter', () => {
    const goal = {
      activity_type: 'strength_training',
      filter_field: 'sets.exercise',
      filter_value: 'Bench Press',
      goal_type: 'measure',
      id,
      measure: 'e1rm',
      min: 100,
    }
    assert.equal(measureGoalSchema.safeParse(goal).success, true)
  })
})

describe('measureFilterSubject', () => {
  it("is the muscle group's display name for a muscle-group filter", () => {
    assert.equal(measureFilterSubject('sets.exercise.muscle_group', 'chest'), 'Chest')
  })

  it('is the value for an exercise filter', () => {
    assert.equal(measureFilterSubject('sets.exercise', 'Bench Press'), 'Bench Press')
  })
})

describe('goalStreak on a muscle-group goal', () => {
  it('below a weekly set count: open with the fractional sets today needs', () => {
    const progress = measure({
      aggregation: 'sum',
      current: 7.5,
      measure: 'set_count',
      min: 10,
      unit: '',
      window: '7d',
    })
    assert.deepEqual(goalStreak(progress, 3), { days: 4, needed_today: 2.5, state: 'open' })
  })
})

describe('goalPreviewBodySchema', () => {
  const measureGoal = { activity_type: 'strength_training', goal_type: 'measure', measure: 'e1rm' }
  const trendGoal = { goal_type: 'trend', pattern: 'running', source_type: 'activity_type' }

  it('takes each kind of goal without ID and targets, with the defaults of the goal', () => {
    assert.deepEqual(goalPreviewBodySchema.parse({ goal_type: 'metric', metric: 'steps' }), {
      goal_type: 'metric',
      metric: 'steps',
      window: '7d',
    })
    assert.deepEqual(goalPreviewBodySchema.parse(trendGoal), {
      ...trendGoal,
      display_period: 'monthly',
      half_life_days: 15,
    })
    assert.deepEqual(goalPreviewBodySchema.parse(measureGoal), {
      ...measureGoal,
      aggregation: 'max',
      window: '30d',
    })
  })

  const refused: [string, Record<string, unknown>][] = [
    ['a window that is not a duration', { goal_type: 'metric', metric: 'steps', window: 'week' }],
    ['a window that no date can hold', { goal_type: 'metric', metric: 'steps', window: '99999999d' }],
    ['such a window of a measure', { ...measureGoal, window: '99999999d' }],
    ['a trend without a pattern', { ...trendGoal, pattern: '' }],
    ['a half-life of part of a day', { ...trendGoal, half_life_days: 7.5 }],
    ['a half-life of more than ten years', { ...trendGoal, half_life_days: 3651 }],
    ['a filter without its value', { ...measureGoal, filter_field: 'sets.exercise' }],
    [
      'a muscle group with a measure that is not summed',
      { ...measureGoal, filter_field: 'sets.exercise.muscle_group', filter_value: 'chest' },
    ],
  ]
  for (const [what, body] of refused) {
    it(`refuses ${what}`, () => assert.equal(goalPreviewBodySchema.safeParse(body).success, false))
  }
})

describe('goalSchema', () => {
  it('refuses a window that no date can hold and a half-life of part of a day or over ten years', () => {
    const steps = { goal_type: 'metric', id, metric: 'steps', min: 1 }
    assert.equal(goalSchema.safeParse({ ...steps, window: '7d' }).success, true)
    assert.equal(goalSchema.safeParse({ ...steps, window: '99999999d' }).success, false)
    const runs = { goal_type: 'trend', id, min: 1, pattern: 'running', source_type: 'activity_type' }
    assert.equal(goalSchema.safeParse({ ...runs, half_life_days: 3650 }).success, true)
    assert.equal(goalSchema.safeParse({ ...runs, half_life_days: 3651 }).success, false)
    assert.equal(goalSchema.safeParse({ ...runs, half_life_days: 7.5 }).success, false)
  })
})

describe('trendGoalTitle', () => {
  it('names the source in words', () => {
    assert.equal(
      trendGoalTitle({ pattern: 'strength_training', source_type: 'activity_type' }),
      'Strength Training',
    )
    assert.equal(trendGoalTitle({ pattern: 'coffee_break', source_type: 'tag' }), 'Coffee Break')
    assert.equal(trendGoalTitle({ pattern: 'resting_heart_rate', source_type: 'metric' }), 'Resting HR')
    assert.equal(
      trendGoalTitle({ pattern: 'Work > my_project', source_type: 'productivity_category' }),
      'Work > my_project',
    )
  })

  it('names the measure, on its filter or its type', () => {
    const goal = { measure: 'e1rm', pattern: 'strength_training', source_type: 'activity_type' } as const
    assert.equal(trendGoalTitle(goal), 'Strength Training · Best e1RM')
    assert.equal(trendGoalTitle({ ...goal, filter_value: 'Bench Press' }), 'Bench Press · Best e1RM')
  })

  it('uses the name the source has been given', () => {
    const goal = { pattern: 'strength_training', pattern_name: 'Gym', source_type: 'activity_type' } as const
    assert.equal(trendGoalTitle(goal), 'Gym')
    assert.equal(trendGoalTitle({ ...goal, measure: 'e1rm' }), 'Gym · Best e1RM')
  })
})
