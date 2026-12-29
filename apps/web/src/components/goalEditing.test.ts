import type { Goal, MeasureGoal, TrendGoal } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  fromDisplayValue,
  getDisplayUnit,
  keepEdits,
  newMetricGoal,
  orderGoals,
  replaceGoal,
  sameGoal,
  toDisplayValue,
  validateGoal,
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

  test('orderGoals puts a goal it does not know last', () => {
    expect(orderGoals([trend, steps, zone2], ['zone2', 'steps'])).toEqual([zone2, steps, trend])
  })

  test('keepEdits takes the loaded goals, with an edit in progress kept', () => {
    const typing = { ...steps, min: 8 }
    const zone2Elsewhere = { ...zone2, min: 60 }
    expect(keepEdits([typing, zone2], [steps, zone2], [steps, zone2Elsewhere, trend], null)).toEqual([
      typing,
      zone2Elsewhere,
      trend,
    ])
    expect(keepEdits([typing, zone2], [steps, zone2], [zone2], 'steps')).toEqual([zone2])
  })

  test('keepEdits keeps a goal being typed in that was typed back to what it was', () => {
    const saved = { ...steps, min: 8 }
    expect(keepEdits([steps], [steps], [saved], 'steps')).toEqual([steps])
    expect(keepEdits([steps], [steps], [saved], null)).toEqual([saved])
  })
})
