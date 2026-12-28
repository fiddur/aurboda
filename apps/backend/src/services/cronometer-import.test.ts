import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, onTestFinished, test, vi } from 'vitest'

import type { AddMealInput } from './meals.ts'

import { type CronometerImportDeps, importCronometer } from './cronometer-import.ts'

const fixture = (name: string): string =>
  readFileSync(join(import.meta.dirname, '__fixtures__', name), 'utf-8')

const servings_csv = fixture('cronometer-servings.csv')
const daily_summary_csv = fixture('cronometer-dailysummary.csv')

const fakeDeps = (addMeal: CronometerImportDeps['addMeal'] = async () => ({ success: true })) => {
  const meals: { user: string; meal: AddMealInput }[] = []
  const completed: string[] = []
  const deps: CronometerImportDeps = {
    addMeal: async (user, meal) => {
      meals.push({ meal, user })
      return addMeal(user, meal)
    },
    getUserTimezone: async () => 'Europe/Stockholm',
    setMealLogCompleted: async (_user, date) => {
      completed.push(date)
    },
  }
  return { completed, deps, meals }
}

describe('importCronometer', () => {
  test('stores each meal and marks the completed days, in the user’s time zone', async () => {
    const { completed, deps, meals } = fakeDeps()

    const result = await importCronometer('alice', { daily_summary_csv, servings_csv }, deps)

    expect(result).toEqual({
      data: {
        days: 2,
        days_completed: 1,
        errors: ['Row 9: no date in Day ("Summary")'],
        food_items: 7,
        meals: 5,
      },
    })
    expect(meals.map(({ meal, user }) => [user, meal.meal_type, meal.time, meal.source])).toEqual([
      ['alice', 'breakfast', '2026-03-01T06:00:00.000Z', 'cronometer'],
      ['alice', 'lunch', '2026-03-01T11:00:00.000Z', 'cronometer'],
      ['alice', 'snack', '2026-03-01T14:00:00.000Z', 'cronometer'],
      ['alice', 'pre-workout', '2026-03-02T11:00:00.000Z', 'cronometer'],
      ['alice', 'dinner', '2026-03-02T17:00:00.000Z', 'cronometer'],
    ])
    expect(completed).toEqual(['2026-03-01'])
  })

  test('reports a meal that is not stored and stores the others', async () => {
    const { deps } = fakeDeps(async (_user, meal) => {
      if (meal.meal_type === 'lunch') return { error: 'Invalid food items', success: false }
      if (meal.meal_type === 'dinner') throw new Error('connection lost')
      return { success: true }
    })

    const result = await importCronometer('alice', { servings_csv }, deps)

    expect(result).toMatchObject({
      data: {
        days_completed: 0,
        errors: [
          'Row 9: no date in Day ("Summary")',
          '2026-03-01 Lunch: Invalid food items',
          '2026-03-02 Dinner: connection lost',
        ],
        meals: 3,
      },
    })
  })

  test('keeps a database error out of the answer and logs it', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => consoleError.mockRestore())
    const failure = Object.assign(new Error('relation "meals" does not exist'), {
      code: '42P01',
      severity: 'ERROR',
    })
    const { deps } = fakeDeps(async (_user, meal) => {
      if (meal.meal_type === 'dinner') throw failure
      return { success: true }
    })

    const result = await importCronometer('alice', { servings_csv }, deps)

    expect(result).toMatchObject({
      data: { errors: ['Row 9: no date in Day ("Summary")', '2026-03-02 Dinner: not stored'], meals: 4 },
    })
    expect(consoleError.mock.calls).toEqual([['Storing a Cronometer meal failed:', failure]])
  })

  test('writes nothing when a file is not the Cronometer export it should be', async () => {
    const { completed, deps, meals } = fakeDeps()

    expect(await importCronometer('alice', { daily_summary_csv: servings_csv, servings_csv }, deps)).toEqual({
      error: 'Not a Cronometer daily summary export: no Date, Completed columns',
    })
    expect(await importCronometer('alice', { servings_csv: daily_summary_csv }, deps)).toMatchObject({
      error: expect.stringContaining('Not a Cronometer servings export'),
    })
    expect(meals).toEqual([])
    expect(completed).toEqual([])
  })

  test('caps the errors it lists', async () => {
    const { deps } = fakeDeps()
    const bad = Array.from({ length: 130 }, () => 'x,Lunch,Apple,1').join('\n')

    const result = await importCronometer(
      'alice',
      { servings_csv: `Day,Group,Food Name,Amount\n${bad}` },
      deps,
    )

    if (!('data' in result)) throw new Error(result.error)
    expect(result.data.errors).toHaveLength(101)
    expect(result.data.errors.at(-1)).toBe('…and 30 more')
  })
})
