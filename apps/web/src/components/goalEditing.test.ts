import type { Goal, MeasureGoal, TrendGoal } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import {
  fromDisplayValue,
  getDisplayUnit,
  goalDefinition,
  newMetricGoal,
  newTrendGoal,
  orderGoals,
  replaceGoal,
  replaceSaved,
  sameGoal,
  toDisplayValue,
  validateGoal,
  withEditedGoals,
  withFieldValue,
  withGoal,
} from './goalEditing'

const steps: Goal = { ...newMetricGoal('steps'), min: 70000 }
const zone2: Goal = { goal_type: 'metric', id: 'zone2', metric: 'hr_zone_2_sec', min: 9000, window: '7d' }
const trend: TrendGoal = {
  display_period: 'monthly',
  goal_type: 'trend',
  half_life_days: 15,
  id: 'trend',
  min: 4,
  pattern: 'sauna',
  source_type: 'activity_type',
}
const measure: MeasureGoal = {
  activity_type: 'strength_training',
  aggregation: 'max',
  goal_type: 'measure',
  id: 'measure',
  measure: 'e1rm',
  min: 100,
  window: '30d',
}

describe('display values', () => {
  test('a metric in seconds is shown and typed in minutes', () => {
    expect(getDisplayUnit('hr_zone_2_sec')).toBe('min')
    expect(toDisplayValue('hr_zone_2_sec', 9000)).toBe('150')
    expect(fromDisplayValue('hr_zone_2_sec', '150')).toBe(9000)
  })

  test('a count has no unit, and another metric its own', () => {
    expect(getDisplayUnit('steps')).toBe('')
    expect(getDisplayUnit('weight')).toBe('kg')
    expect(toDisplayValue('steps', 70000)).toBe('70000')
    expect(fromDisplayValue('weight', '72.5')).toBe(72.5)
  })

  test('nothing typed is no value', () => {
    expect(toDisplayValue('steps', undefined)).toBe('')
    expect(fromDisplayValue('steps', '')).toBeUndefined()
    expect(fromDisplayValue('steps', 'x')).toBeUndefined()
  })
})

describe('validateGoal', () => {
  test('accepts a goal of each type with a bound', () => {
    expect([steps, trend, measure].map(validateGoal)).toEqual([null, null, null])
    expect(validateGoal({ ...steps, max: 70000 })).toBeNull()
  })

  test.each([
    [{ min: undefined }, 'At least one of Min or Max is required'],
    [{ min: 0 }, 'Min must be positive'],
    [{ max: -1 }, 'Max must be positive'],
    [{ max: 60000 }, 'Min cannot be greater than Max'],
    [{ window: '7 days' }, 'Invalid window format'],
  ])('%o is refused', (change, message) => {
    expect(validateGoal({ ...steps, ...change } as Goal)).toBe(message)
  })
})

describe('a new trend goal', () => {
  test('counts an activity type per month, and first of all needs one', () => {
    const goal = newTrendGoal('new')
    expect(goal).toEqual({
      aggregation: 'count',
      display_period: 'monthly',
      goal_type: 'trend',
      half_life_days: 15,
      id: 'new',
      pattern: '',
      source_type: 'activity_type',
    })
    expect(validateGoal(goal)).toBe('Choose what to follow')
    expect(validateGoal({ ...goal, pattern: 'running' })).toBe('At least one of Min or Max is required')
  })
})

describe('withFieldValue', () => {
  test('reads a bound in the unit it is shown in', () => {
    expect(withFieldValue(zone2, 'max', '200')).toEqual({ ...zone2, max: 12000 })
    expect(withFieldValue(measure, 'max', '120.5')).toEqual({ ...measure, max: 120.5 })
    expect(withFieldValue(trend, 'min', '')).toEqual({ ...trend, min: undefined })
  })

  test('sets the window, which a trend goal has none of', () => {
    expect(withFieldValue(steps, 'window', '2w')).toEqual({ ...steps, window: '2w' })
    expect(withFieldValue(trend, 'window', '2w')).toBe(trend)
  })
})

describe('changes to the list of goals', () => {
  test('sameGoal ignores the order of the keys and a bound that is not set', () => {
    const { id, ...rest } = steps
    expect(sameGoal(steps, { ...rest, id, max: undefined } as Goal)).toBe(true)
    expect(sameGoal(steps, { ...steps, min: 1 })).toBe(false)
  })

  test('withGoal appends a goal, and does not add it twice', () => {
    expect(withGoal([steps], zone2)).toEqual([steps, zone2])
    expect(withGoal([steps, zone2], zone2)).toEqual([steps, zone2])
  })

  test('replaceGoal changes one goal and leaves one that is gone out', () => {
    const edited = { ...steps, min: 80000 }
    expect(replaceGoal([steps, zone2], edited)).toEqual([edited, zone2])
    expect(replaceGoal([zone2], edited)).toEqual([zone2])
  })

  test('replaceSaved asks only where the server has the goal otherwise than the edit began with', () => {
    const edited = { ...steps, min: 80000 }
    const changed = { ...steps, min: 90000 }
    const ask = vi.fn(() => false)
    expect(replaceSaved([steps, zone2], edited, steps, ask)).toEqual([edited, zone2])
    // A retry of a save that did get through.
    expect(replaceSaved([edited, zone2], edited, steps, ask)).toEqual([edited, zone2])
    expect(ask).not.toHaveBeenCalled()
    expect(() => replaceSaved([changed, zone2], edited, steps, ask)).toThrow('Not saved, since')
    ask.mockReturnValueOnce(true)
    expect(replaceSaved([changed, zone2], edited, steps, ask)).toEqual([edited, zone2])
    expect(() => replaceSaved([zone2], edited, steps, ask)).toThrow('has been deleted')
    expect(ask).toHaveBeenCalledTimes(2)
  })

  test('orderGoals puts a goal it does not know last', () => {
    expect(orderGoals([trend, steps, zone2], ['zone2', 'steps'])).toEqual([zone2, steps, trend])
  })

  test('withEditedGoals puts an edited goal that is gone back where it was', () => {
    const edited = [
      { goal: steps, index: 0 },
      { goal: trend, index: 1 },
    ]
    expect(withEditedGoals([steps, trend, zone2], edited)).toEqual([steps, trend, zone2])
    expect(withEditedGoals([steps, zone2], edited)).toEqual([steps, trend, zone2])
    expect(withEditedGoals([], edited)).toEqual([steps, trend])
  })
})

describe('goalDefinition', () => {
  test('is the goal without its ID and target', () => {
    expect(goalDefinition({ ...steps, max: 80000 })).toEqual({
      goal_type: 'metric',
      metric: 'steps',
      window: '7d',
    })
    const { id: _id, min: _min, ...definition } = trend
    expect(goalDefinition(trend)).toEqual(definition)
  })

  test('is missing while the window or what to follow is', () => {
    expect(goalDefinition({ ...steps, window: '7' })).toBeUndefined()
    expect(goalDefinition(newTrendGoal('new'))).toBeUndefined()
  })
})
