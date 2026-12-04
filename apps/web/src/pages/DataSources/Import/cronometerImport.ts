import type { ImportCronometerResult } from '@aurboda/api-spec'

import { CRONOMETER_IMPORT_MAX_TEXT_LENGTH } from '@aurboda/api-spec'

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

export const cronometerSummary = (result: ImportCronometerResult): string => {
  const meals = `${count(result.meals, 'meal')} on ${count(result.days, 'day')} imported, with ${count(result.food_items, 'food')}`
  return result.days_completed > 0
    ? `${meals}; ${count(result.days_completed, 'day')} marked as completely logged`
    : meals
}

/** Over what one request takes: the export is then sent as shorter date ranges. */
export const tooLargeToSend = (text: string): boolean => text.length > CRONOMETER_IMPORT_MAX_TEXT_LENGTH
