import { addMealBodySchema } from '@aurboda/api-spec'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'

import {
  cronometerMealId,
  nutrientColumn,
  parseAmount,
  parseCronometerCompletedDays,
  parseCronometerServings,
} from './cronometer-parse.ts'

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, '__fixtures__', name), 'utf-8')

const servings = fixture('cronometer-servings.csv')

const parsed = (text: string, tz = 'Europe/Stockholm') => {
  const result = parseCronometerServings(text, tz)
  if ('error' in result) throw new Error(result.error)
  return result
}

describe('parseCronometerServings', () => {
  test('makes one meal of each diary group on each day, at its hour in the time zone', () => {
    const { errors, food_items, meals } = parsed(servings)

    expect(meals.map(({ day, group, meal }) => [day, group, meal.meal_type, meal.time])).toEqual([
      ['2026-03-01', 'Breakfast', 'breakfast', '2026-03-01T06:00:00.000Z'],
      ['2026-03-01', 'Lunch', 'lunch', '2026-03-01T11:00:00.000Z'],
      ['2026-03-01', 'Snacks', 'snack', '2026-03-01T14:00:00.000Z'],
      ['2026-03-02', 'Pre-Workout', 'pre-workout', '2026-03-02T11:00:00.000Z'],
      ['2026-03-02', 'Dinner', 'dinner', '2026-03-02T17:00:00.000Z'],
    ])
    expect(food_items).toBe(7)
    expect(errors).toEqual(['Row 9: no date in Day ("Summary")'])
  })

  test('sums the macros and micronutrients of the meal’s foods, each micronutrient in its unit', () => {
    const breakfast = parsed(servings).meals[0].meal

    expect(breakfast).toEqual({
      calories: 278.7,
      carbs: 38.9,
      fat: 7.5,
      fiber: 4,
      food_items: [
        { name: 'Oats, Rolled, Dry', quantity: 40, unit: 'g' },
        { name: 'Milk, 2%', quantity: 1, unit: 'cup' },
        { name: 'Coffee, Brewed', quantity: 2, unit: 'cup' },
      ],
      id: cronometerMealId('2026-03-01', 'Breakfast'),
      meal_type: 'breakfast',
      micros: {
        b12_cobalamin: { unit: 'µg', value: 1.29 },
        b1_thiamine: { unit: 'mg', value: 0.31 },
        caffeine: { unit: 'mg', value: 189.6 },
        calcium: { unit: 'mg', value: 323.5 },
        iron: { unit: 'mg', value: 1.82 },
        saturated: { unit: 'g', value: 3.6 },
        vitamin_c: { unit: 'mg', value: 0.5 },
        vitamin_d: { unit: 'iu', value: 120 },
        water: { unit: 'g', value: 690.48 },
      },
      protein: 14,
      source: 'cronometer',
      time: '2026-03-01T06:00:00.000Z',
    })
  })

  test('leaves out a macro the foods have none of, and reads an amount without a unit as servings', () => {
    const [, lunch, snack] = parsed(servings).meals.map(({ meal }) => meal)

    expect(lunch).not.toHaveProperty('carbs')
    expect(lunch).not.toHaveProperty('fiber')
    expect(lunch).toMatchObject({ calories: 248, fat: 5.4, protein: 46.5 })
    expect(snack.food_items).toEqual([{ name: 'Banana', quantity: 1, unit: 'serving' }])
  })

  test('gives each meal an ID from its day and group, the same in every import, that PUT /meals takes', () => {
    const first = parsed(servings).meals.map(({ meal }) => meal.id)
    const again = parsed(`﻿${servings.replaceAll('\n', '\r\n')}`, 'America/Los_Angeles').meals

    expect(new Set(first).size).toBe(5)
    expect(again.map(({ meal }) => meal.id)).toEqual(first)
    expect(again[0].meal.time).toBe('2026-03-01T15:00:00.000Z')
    for (const { meal } of again) expect(addMealBodySchema.safeParse(meal).success).toBe(true)
  })

  test('leaves out a row whose day is not a date', () => {
    const text = 'Day,Group,Food Name,Amount\n2026-02-30,Lunch,Apple,1\n2026-03-01,Lunch,Pear,1'

    expect(parsed(text)).toMatchObject({
      errors: ['Row 2: no date in Day ("2026-02-30")'],
      food_items: 1,
      meals: [{ day: '2026-03-01' }],
    })
  })

  test('refuses a file without the servings columns', () => {
    expect(parseCronometerServings(fixture('cronometer-dailysummary.csv'), 'UTC')).toEqual({
      error: 'Not a Cronometer servings export: no Day, Group, Food Name columns',
    })
    expect(parseCronometerServings('', 'UTC')).toMatchObject({
      error: expect.stringContaining('Not a Cronometer'),
    })
  })
})

describe('parseCronometerCompletedDays', () => {
  test('answers the days marked as completed', () => {
    expect(parseCronometerCompletedDays(fixture('cronometer-dailysummary.csv'))).toEqual({
      days: ['2026-03-01'],
    })
  })

  test('refuses a file without the Date and Completed columns', () => {
    expect(parseCronometerCompletedDays(servings)).toEqual({
      error: 'Not a Cronometer daily summary export: no Date, Completed columns',
    })
  })
})

describe('the columns', () => {
  test('a nutrient column is named by what comes before its last parenthesis, the unit', () => {
    expect(nutrientColumn('B12 (Cobalamin) (µg)')).toEqual({ key: 'b12_cobalamin', unit: 'µg' })
    expect(nutrientColumn('Trans-Fats (g)')).toEqual({ key: 'trans_fats', unit: 'g' })
    expect(nutrientColumn('Vitamin D (IU)')).toEqual({ key: 'vitamin_d', unit: 'iu' })
    expect(nutrientColumn('Food Name')).toBeUndefined()
  })

  test('an amount is a quantity and a unit', () => {
    expect(parseAmount('1.50 large slice')).toEqual({ quantity: 1.5, unit: 'large slice' })
    expect(parseAmount('3')).toEqual({ quantity: 3, unit: 'serving' })
    expect(parseAmount('')).toEqual({ quantity: 1, unit: 'serving' })
  })
})
