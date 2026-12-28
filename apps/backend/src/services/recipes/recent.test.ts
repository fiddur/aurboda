import { describe, expect, test } from 'vitest'

import type { RecentRecipeRow } from '../../db/food-item-recipe-sources.ts'

import { recentRecipeFromRow } from './recent.ts'

const row: RecentRecipeRow = {
  calories: 90,
  default_quantity: 1,
  default_unit: 'st',
  fetched_at: new Date('2026-12-20T10:00:00Z'),
  food_item_id: '11111111-1111-4111-8111-111111111111',
  host: 'byggvir.example',
  is_composite: false,
  last_used_at: new Date('2026-12-24T12:00:00Z'),
  minimum_fields: ['calories', 'iron'],
  name: 'Moon buns',
  nutrition_state: 'at_least',
  url: 'https://byggvir.example/r/moon-buns',
}

describe('recentRecipeFromRow', () => {
  test('answers ISO dates, the unit and whether the energy is a minimum', () => {
    expect(recentRecipeFromRow(row)).toEqual({
      calories: 90,
      calories_is_minimum: true,
      default_quantity: 1,
      default_unit: 'st',
      fetched_at: '2026-12-20T10:00:00.000Z',
      food_item_id: '11111111-1111-4111-8111-111111111111',
      host: 'byggvir.example',
      last_used_at: '2026-12-24T12:00:00.000Z',
      name: 'Moon buns',
      nutrition_state: 'at_least',
      url: 'https://byggvir.example/r/moon-buns',
    })
  })

  test('has no last use for a recipe never logged, and no minimum without energy or with an exact one', () => {
    expect(recentRecipeFromRow({ ...row, last_used_at: undefined }).last_used_at).toBeUndefined()
    expect(recentRecipeFromRow({ ...row, calories: undefined }).calories_is_minimum).toBe(false)
    expect(recentRecipeFromRow({ ...row, minimum_fields: ['iron'] }).calories_is_minimum).toBe(false)
  })

  test("has a composite's minimums from its ingredients and not from the page", () => {
    const composite: RecentRecipeRow = { ...row, is_composite: true, nutrition_state: 'matched' }
    expect(recentRecipeFromRow(composite, []).calories_is_minimum).toBe(false)
    expect(recentRecipeFromRow({ ...composite, minimum_fields: [] }, ['calories']).calories_is_minimum).toBe(
      true,
    )
  })
})
