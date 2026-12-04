import { CRONOMETER_IMPORT_MAX_TEXT_LENGTH } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { cronometerSummary, tooLargeToSend } from './cronometerImport'

describe('cronometerSummary', () => {
  test('counts the meals, days and foods, and the days marked as completely logged', () => {
    expect(cronometerSummary({ days: 2, days_completed: 1, errors: [], food_items: 7, meals: 5 })).toBe(
      '5 meals on 2 days imported, with 7 foods; 1 day marked as completely logged',
    )
    expect(cronometerSummary({ days: 1, days_completed: 0, errors: [], food_items: 1, meals: 1 })).toBe(
      '1 meal on 1 day imported, with 1 food',
    )
  })
})

describe('tooLargeToSend', () => {
  test('is an export longer than one request takes', () => {
    expect(tooLargeToSend('x'.repeat(CRONOMETER_IMPORT_MAX_TEXT_LENGTH))).toBe(false)
    expect(tooLargeToSend('x'.repeat(CRONOMETER_IMPORT_MAX_TEXT_LENGTH + 1))).toBe(true)
  })
})
