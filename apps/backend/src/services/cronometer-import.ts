import type { ImportCronometerBody, ImportCronometerResult } from '@aurboda/api-spec'

import { setMealLogCompleted } from '../db/index.ts'
import { logHiddenError, routeErrorMessage } from '../http-error.ts'
import { parseCronometerCompletedDays, parseCronometerServings } from './cronometer-parse.ts'
import { type AddMealInput, addMeal } from './meals.ts'
import { getUserTimezone } from './settings.ts'

export interface CronometerImportDeps {
  addMeal: (user: string, input: AddMealInput) => Promise<{ success: boolean; error?: string }>
  setMealLogCompleted: (user: string, date: string) => Promise<void>
  getUserTimezone: (user: string) => Promise<string>
}

/** Looked up when called, so a test that mocks the db module without these still loads this one. */
export const defaultCronometerImportDeps: CronometerImportDeps = {
  addMeal: (user, input) => addMeal(user, input),
  getUserTimezone: (user) => getUserTimezone(user),
  setMealLogCompleted: (user, date) => setMealLogCompleted(user, date),
}

const MAX_ERRORS = 100

const capped = (errors: string[]): string[] =>
  errors.length <= MAX_ERRORS
    ? errors
    : [...errors.slice(0, MAX_ERRORS), `…and ${errors.length - MAX_ERRORS} more`]

/**
 * Both files are read before anything is written, so one that is not a Cronometer export changes nothing. Each
 * meal is stored as `PUT /meals` stores it, under an ID made from its day and group.
 */
export const importCronometer = async (
  user: string,
  body: ImportCronometerBody,
  deps: CronometerImportDeps = defaultCronometerImportDeps,
): Promise<{ data: ImportCronometerResult } | { error: string }> => {
  const servings = parseCronometerServings(body.servings_csv, await deps.getUserTimezone(user))
  if ('error' in servings) return servings
  const completed = body.daily_summary_csv
    ? parseCronometerCompletedDays(body.daily_summary_csv)
    : { days: [] }
  if ('error' in completed) return completed

  const errors = [...servings.errors]
  let stored = 0
  for (const { day, group, meal } of servings.meals) {
    const result = await deps.addMeal(user, meal).catch((error: unknown) => {
      logHiddenError('Storing a Cronometer meal', error)
      return { error: routeErrorMessage(error, 'not stored'), success: false }
    })
    if (result.success) stored++
    else errors.push(`${day} ${group}: ${result.error ?? 'not stored'}`)
  }
  for (const day of completed.days) await deps.setMealLogCompleted(user, day)

  return {
    data: {
      days: new Set(servings.meals.map(({ day }) => day)).size,
      days_completed: completed.days.length,
      errors: capped(errors),
      food_items: servings.food_items,
      meals: stored,
    },
  }
}
