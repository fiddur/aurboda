import { describe, expect, test } from 'vitest'

import {
  DEFAULT_CUSTOM_TYPE,
  MEAL_TYPES,
  mealLabelOf,
  mealTypeChoices,
  mealTypeForTime,
  newMealTime,
  resolveMealTypeChange,
} from './mealTypes'

const at = (hour: number, minute = 0) => new Date(2026, 11, 26, hour, minute)
const slots = [
  { default_hour: 11, name: 'Brunch' },
  { default_hour: 16, name: 'Fika' },
  { default_hour: 20, name: 'Dinner' },
]

describe('mealTypeChoices', () => {
  test('are the slots the person configured, else the known types', () => {
    expect(mealTypeChoices([...slots, { default_hour: 22, name: 'dinner' }])).toEqual([
      { hour: 11, type: 'brunch' },
      { hour: 16, type: 'fika' },
      { hour: 20, type: 'dinner' },
    ])
    for (const none of [undefined, null, []]) {
      expect(mealTypeChoices(none).map(({ type }) => type)).toEqual([...MEAL_TYPES])
    }
  })
})

describe('mealTypeForTime', () => {
  test.each([
    [0, 0, 'breakfast'],
    [9, 59, 'breakfast'],
    [10, 0, 'lunch'],
    [14, 59, 'lunch'],
    [15, 0, 'snack'],
    [16, 59, 'snack'],
    [17, 0, 'dinner'],
    [20, 59, 'dinner'],
    [21, 0, 'snack'],
  ])('%i:%i without slots is %s', (hour, minute, type) => {
    expect(mealTypeForTime(at(hour, minute), mealTypeChoices([]))).toBe(type)
  })

  test.each([
    [7, 0, 'brunch'],
    [13, 29, 'brunch'],
    [13, 31, 'fika'],
    [23, 0, 'dinner'],
  ])('%i:%i is the slot nearest in time, %s', (hour, minute, type) => {
    expect(mealTypeForTime(at(hour, minute), mealTypeChoices(slots))).toBe(type)
  })
})

describe('newMealTime', () => {
  const types = mealTypeChoices(slots)
  const today = at(0)

  test('is now for the meal the clock proposes today', () => {
    expect(newMealTime(today, 'fika', types, at(15, 20))).toEqual(at(15, 20))
  })

  test('is the hour of the slot for another type or day', () => {
    expect(newMealTime(today, 'dinner', types, at(15, 20))).toEqual(at(20))
    expect(newMealTime(new Date(2026, 11, 25), 'fika', types, at(15, 20))).toEqual(new Date(2026, 11, 25, 16))
  })

  test('is the usual hour of a known type without slots', () => {
    expect(newMealTime(today, 'dinner', mealTypeChoices([]), at(8))).toEqual(at(18))
    expect(newMealTime(today, 'drink', mealTypeChoices([]), at(8))).toEqual(at(12))
  })
})

describe('resolveMealTypeChange', () => {
  test('picking a known meal type returns it', () => {
    expect(resolveMealTypeChange('lunch', 'breakfast')).toBe('breakfast')
    expect(resolveMealTypeChange('other', 'snack')).toBe('snack')
  })

  test('picking "Other..." while on a known type commits the default custom value', () => {
    expect(resolveMealTypeChange('lunch', '__custom')).toBe(DEFAULT_CUSTOM_TYPE)
    expect(resolveMealTypeChange('breakfast', '__custom')).toBe(DEFAULT_CUSTOM_TYPE)
  })

  test('picking "Other..." while already in custom mode is a no-op', () => {
    // The user already typed "midnight snack" — picking Other... again
    // shouldn't clobber that with "other".
    expect(resolveMealTypeChange('midnight snack', '__custom')).toBeNull()
    expect(resolveMealTypeChange('other', '__custom')).toBeNull()
    expect(resolveMealTypeChange('hot chocolate', '__custom')).toBeNull()
  })
})

test('mealLabelOf is the name, else the type', () => {
  expect(mealLabelOf(' Fika ', 'snack')).toBe('Fika')
  expect(mealLabelOf(' ', 'snack')).toBe('Snack')
  expect(mealLabelOf(undefined, undefined)).toBe('Other')
})
