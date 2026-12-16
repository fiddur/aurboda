import { describe, expect, test } from 'vitest'

import { mealIconUpdate } from './mealIcon'

describe('mealIconUpdate', () => {
  test('sets the meal type icon under its key', () => {
    expect(mealIconUpdate('lunch', '🥗')).toEqual({ item_icons: { 'meal:lunch': '🥗' } })
  })

  test('a cleared icon is sent as an empty string, so the stored one is replaced', () => {
    expect(mealIconUpdate('lunch', '')).toEqual({ item_icons: { 'meal:lunch': '' } })
    expect(mealIconUpdate('lunch', undefined)).toEqual({ item_icons: { 'meal:lunch': '' } })
  })
})
