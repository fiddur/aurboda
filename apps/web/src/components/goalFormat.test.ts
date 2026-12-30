import type { Goal, GoalProgress } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  goalBarColor,
  goalCloseness,
  goalCurrentText,
  goalDetail,
  goalFormat,
  goalLabel,
  goalValueFormat,
  isGoalKeptAtZero,
} from './goalFormat'

const THIN = '\u2009'
const ID = 'a0000001-0000-4000-8000-000000000001'

const metric: GoalProgress = {
  current: 5400,
  goal_type: 'metric',
  id: ID,
  losing_tomorrow: 1800,
  metric: 'hr_zone_2_sec',
  min: 9000,
  unit: 'sec',
  window: '7d',
}

const trend: GoalProgress = {
  current: 0.5,
  display_period: 'monthly',
  display_unit: 'per month',
  goal_type: 'trend',
  id: ID,
  max: 0.7,
  pattern: 'coffee',
  pattern_name: 'Morning coffee',
  source_type: 'activity_type',
}

const measure: GoalProgress = {
  activity_type: 'strength_training',
  activity_type_name: 'Strength training',
  aggregation: 'max',
  current: 102.5,
  filter_value: 'Bench Press',
  goal_type: 'measure',
  id: ID,
  losing_tomorrow: 2.5,
  measure: 'e1rm',
  min: 110,
  unit: 'kg',
  window: '30d',
}

describe('goalFormat', () => {
  test('metric goals use the metric label, its window and unit', () => {
    const f = goalFormat(metric)
    expect(f.label).toBe('Zone 2')
    expect(f.windowLabel).toBe('7d')
    expect(f.format(5400)).toBe('1h 30m')
    expect(f.losingTomorrow).toBe('-30m')
    expect(goalFormat({ ...metric, losing_tomorrow: 0 }).losingTomorrow).toBe('')
  })

  test('trend goals use the name of their source, with display period and display unit, and lose nothing', () => {
    const f = goalFormat(trend)
    expect(f.label).toBe('Morning coffee')
    expect(f.windowLabel).toBe('monthly')
    expect(f.format(0.5)).toBe('0.50 per month')
    expect(f.losingTomorrow).toBe('')
  })

  test('a measure trend goal takes the measure title and format', () => {
    const f = goalFormat({
      ...trend,
      current: 102.5,
      display_unit: 'kg',
      filter_field: 'sets.exercise',
      filter_value: 'Squat',
      measure: 'e1rm',
      pattern: 'strength_training',
    })
    expect(f.label).toBe('Squat · Best e1RM')
    expect(f.format(102.5)).toBe('102.5 kg')
  })

  test('measure goals use the exercise and measure, formatted like the measure', () => {
    const f = goalFormat(measure)
    expect(f.label).toBe('Bench Press · Best e1RM')
    expect(f.windowLabel).toBe('30d')
    expect(f.format(102.5)).toBe('102.5 kg')
    expect(f.losingTomorrow).toBe('-2.5 kg')
    expect(goalFormat({ ...measure, losing_tomorrow: 0 }).losingTomorrow).toBe('')
  })

  test('a muscle-group goal takes the group as its subject and shows fractional sets', () => {
    const f = goalFormat({
      ...measure,
      aggregation: 'sum',
      current: 9.5,
      filter_field: 'sets.exercise.muscle_group',
      filter_value: 'chest',
      losing_tomorrow: 0,
      measure: 'set_count',
      min: 10,
      unit: '',
      window: '7d',
    })
    expect(f.label).toBe('Chest · Sets')
    expect(f.format(9.5)).toBe('9.5')
  })

  test('a volume goal groups thousands', () => {
    const f = goalFormat({ ...measure, aggregation: 'sum', current: 12_000, measure: 'volume' })
    expect(f.format(12_000)).toBe(`12${THIN}000 kg`)
  })
})

describe('goalLabel', () => {
  test('per goal type', () => {
    expect(goalLabel({ goal_type: 'metric', id: ID, metric: 'steps', min: 1, window: '7d' })).toBe('Steps')
    expect(
      goalLabel({
        display_period: 'monthly',
        goal_type: 'trend',
        half_life_days: 15,
        id: ID,
        pattern: 'coffee',
        source_type: 'activity_type',
      }),
    ).toBe('Coffee')
    expect(
      goalLabel({
        activity_type: 'strength_training',
        aggregation: 'max',
        goal_type: 'measure',
        id: ID,
        measure: 'max_time',
        min: 60,
        window: '30d',
      }),
    ).toBe('Strength Training · Longest hold')
  })

  test("a measure trend goal takes the measure's title", () => {
    expect(
      goalLabel({
        display_period: 'monthly',
        filter_field: 'sets.exercise',
        filter_value: 'Squat',
        goal_type: 'trend',
        half_life_days: 120,
        id: ID,
        measure: 'e1rm',
        min: 100,
        pattern: 'strength_training',
        source_type: 'activity_type',
      }),
    ).toBe('Squat · Best e1RM')
  })
})

describe('goalValueFormat', () => {
  test('trend values carry the history unit', () => {
    const f = goalValueFormat(
      {
        display_period: 'monthly',
        goal_type: 'trend',
        half_life_days: 15,
        id: ID,
        pattern: 'coffee',
        source_type: 'activity_type',
      },
      'per month',
    )
    expect(f(0.456)).toBe('0.46 per month')
  })

  test('measure trend values format like the measure', () => {
    const f = goalValueFormat(
      {
        display_period: 'monthly',
        filter_field: 'sets.exercise',
        filter_value: 'Squat',
        goal_type: 'trend',
        half_life_days: 120,
        id: ID,
        measure: 'e1rm',
        pattern: 'strength_training',
        source_type: 'activity_type',
      },
      'kg',
    )
    expect(f(102.5)).toBe('102.5 kg')
  })

  test('metric and measure values', () => {
    expect(
      goalValueFormat({ goal_type: 'metric', id: ID, metric: 'steps', min: 1, window: '7d' })(7000),
    ).toBe((7000).toLocaleString())
    expect(
      goalValueFormat({
        activity_type: 'strength_training',
        aggregation: 'max',
        goal_type: 'measure',
        id: ID,
        measure: 'max_time',
        min: 60,
        window: '30d',
      })(90),
    ).toBe('1:30')
  })
})

describe('isGoalKeptAtZero', () => {
  test('a max goal at 0 is kept, with no minimum or a minimum of 0', () => {
    expect(isGoalKeptAtZero({ current: 0, max: 2 })).toBe(true)
    expect(isGoalKeptAtZero({ current: 0, max: 2, min: 0 })).toBe(true)
  })

  test('a value above 0, a minimum above 0 or no maximum is not', () => {
    expect(isGoalKeptAtZero({ current: 1, max: 2 })).toBe(false)
    expect(isGoalKeptAtZero({ current: 0, max: 2, min: 1 })).toBe(false)
    expect(isGoalKeptAtZero({ current: 0, min: 1 })).toBe(false)
  })
})

describe('goalCloseness', () => {
  test('goes from 0 at nothing done towards 1 near the minimum', () => {
    expect(goalCloseness({ current: 0, min: 200 })).toBe(0)
    expect(goalCloseness({ current: 100, min: 200 })).toBe(0.5)
    expect(goalCloseness({ current: 199, min: 200 })).toBe(0.995)
  })

  test('is measured against the minimum also when there is a maximum', () => {
    expect(goalCloseness({ current: 100, max: 400, min: 200 })).toBe(0.5)
  })

  test('a negative value is as far away as nothing done', () => {
    expect(goalCloseness({ current: -5, min: 200 })).toBe(0)
  })

  test('is undefined when the goal is not below a minimum', () => {
    expect(goalCloseness({ current: 200, min: 200 })).toBeUndefined()
    expect(goalCloseness({ current: 300, max: 400, min: 200 })).toBeUndefined()
    expect(goalCloseness({ current: 500, max: 400, min: 200 })).toBeUndefined()
    expect(goalCloseness({ current: 1, max: 0, min: 2 })).toBeUndefined()
    expect(goalCloseness({ current: 1, max: 2 })).toBeUndefined()
    expect(goalCloseness({ current: 1 })).toBeUndefined()
    expect(goalCloseness({ current: 0, min: 0 })).toBeUndefined()
  })

  test('a goal below a minimum of 0 or less is below, in the middle', () => {
    expect(goalCloseness({ current: -2, min: -1 })).toBe(0.5)
    expect(goalCloseness({ current: -1, min: 0 })).toBe(0.5)
  })
})

describe('goalBarColor', () => {
  test('a goal below its minimum is below-min, with or without a maximum', () => {
    expect(goalBarColor({ current: 100, min: 200 })).toBe('below-min')
    expect(goalBarColor({ current: 100, max: 400, min: 200 })).toBe('below-min')
    expect(goalBarColor({ current: -2, min: -1 })).toBe('below-min')
  })

  test('a goal at or above its minimum is met, or in range when it has a maximum', () => {
    expect(goalBarColor({ current: 200, min: 200 })).toBe('met')
    expect(goalBarColor({ current: 300, max: 400, min: 200 })).toBe('in-range')
    expect(goalBarColor({ current: 1, max: 2 })).toBe('in-range')
  })

  test('a goal over its maximum is over-max, also when the maximum is 0', () => {
    expect(goalBarColor({ current: 500, max: 400, min: 200 })).toBe('over-max')
    expect(goalBarColor({ current: 3, max: 2 })).toBe('over-max')
    expect(goalBarColor({ current: 1, max: 0 })).toBe('over-max')
    expect(goalBarColor({ current: 1, max: 0, min: 2 })).toBe('over-max')
  })

  test('a goal with no targets is neutral', () => {
    expect(goalBarColor({ current: 1 })).toBe('neutral')
  })
})

const steps: Goal = { goal_type: 'metric', id: ID, metric: 'steps', window: '7d' }
const bestLift: Goal = {
  activity_type: 'strength_training',
  aggregation: 'max',
  goal_type: 'measure',
  id: ID,
  measure: 'e1rm',
  window: '30d',
}
const runs: Extract<Goal, { goal_type: 'trend' }> = {
  aggregation: 'count',
  display_period: 'monthly',
  goal_type: 'trend',
  half_life_days: 15,
  id: ID,
  pattern: 'running',
  source_type: 'activity_type',
}

describe('goalDetail', () => {
  test('says what the value of a metric or measure is', () => {
    expect(goalDetail(steps)).toBe('Total over the window')
    expect(goalDetail(bestLift)).toBe('Best in the window')
    expect(goalDetail({ ...bestLift, aggregation: 'sum', measure: 'volume' })).toBe('Total in the window')
  })

  test.each([
    [{}, 'Count per month, 15-day half-life'],
    [{ aggregation: undefined, display_period: 'weekly' }, 'Count per week, 15-day half-life'],
    [{ aggregation: 'sum' }, 'Hours per month, 15-day half-life'],
    [{ aggregation: 'mean', half_life_days: 7, source_type: 'metric' }, 'Average, 7-day half-life'],
    [
      { aggregation: 'sum', display_period: 'daily', source_type: 'metric' },
      'Total per day, 15-day half-life',
    ],
    [{ source_type: 'productivity_category' }, 'Hours per month, 15-day half-life'],
    [{ half_life_days: 120, measure: 'e1rm' }, 'Decaying best, 120-day half-life'],
  ] as const)('a trend with %j is %s', (change, detail) => {
    expect(goalDetail({ ...runs, ...change })).toBe(detail)
  })
})

describe('goalCurrentText', () => {
  test('a metric in seconds is whole minutes, rounded down', () => {
    const zone2: Goal = { ...steps, metric: 'hr_zone_2_sec' }
    expect(goalCurrentText(zone2, { current: 7979, unit: 'sec' })).toBe('132 min')
    expect(goalCurrentText(zone2, { current: 90_000, unit: 'sec' })).toBe('1,500 min')
  })

  test('metres stay metres, and a count is grouped', () => {
    expect(goalCurrentText({ ...steps, metric: 'distance' }, { current: 12_345, unit: 'm' })).toBe('12,345 m')
    expect(goalCurrentText(steps, { current: 70_412, unit: 'count' })).toBe('70,412')
  })

  test('a measure takes the unit its target is typed in', () => {
    expect(goalCurrentText(bestLift, { current: 102.456, unit: 'kg' })).toBe('102.46 kg')
    expect(goalCurrentText({ ...bestLift, measure: 'max_time' }, { current: 95, unit: 's' })).toBe('95 s')
    expect(goalCurrentText({ ...bestLift, measure: 'set_count' }, { current: 9.5, unit: '' })).toBe('9.5')
  })

  test('a trend takes its own unit, without trailing zeros', () => {
    expect(goalCurrentText(runs, { current: 3.2004, unit: 'per month' })).toBe('3.2 per month')
  })
})
