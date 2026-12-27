import { describe, expect, test } from 'vitest'

import { parseIngredientLine } from './ingredient-rows.ts'
import {
  countIngredientLines,
  matchedFoodItem,
  type MatchedIngredient,
  matchesToRemember,
} from './matched.ts'

const FLOUR = '11111111-1111-4111-8111-111111111111'

const ingredient = (line: string, overrides: Partial<MatchedIngredient> = {}): MatchedIngredient => ({
  base_amount: 180,
  base_unit: 'g',
  input: { ingredient_food_item_id: FLOUR, quantity: 180, unit: 'g' },
  line,
  ...overrides,
})

describe('matchedFoodItem', () => {
  test('is counted in portions, one of which is logged', () => {
    expect(matchedFoodItem({ servings: 4 })).toEqual({
      default_log_quantity: 1,
      default_quantity: 4,
      default_unit: 'portion',
      portions: [{ base_equivalent: 4, label_unit: 'recipe' }],
    })
    expect(matchedFoodItem({ servings: 800, servings_text: 'g' })).toMatchObject({
      default_log_quantity: 100,
      default_unit: 'g',
    })
    expect(matchedFoodItem({ servings: 2, servings_text: 'recipe' }).portions).toEqual([])
  })

  test('is one recipe when the page does not say how many it makes', () => {
    expect(matchedFoodItem({ servings_text: 'bullar' })).toEqual({
      default_quantity: 1,
      default_unit: 'recipe',
      portions: [],
    })
  })
})

describe('countIngredientLines', () => {
  const rows = ['1 ägg', '3 dl mjöl', '1 ägg', '2 dl vatten'].map(parseIngredientLine)

  test.each<[string, string[], number]>([
    ['all but the water', ['1 ägg', '3 dl mjöl', '1 ägg'], 3],
    ['one of two equal lines', ['1 ägg', '3 dl mjöl'], 3],
    ['one line', ['3 dl mjöl'], 3],
    ['the water too', ['1 ägg', '3 dl mjöl', '1 ägg', '2 dl vatten'], 4],
    ['a line the page does not have', ['1 ägg', '3 dl mjöl', '1 ägg', 'smör'], 4],
  ])('with %s given', (_, given, expected) => {
    expect(
      countIngredientLines(
        rows,
        given.map((line) => ({ line })),
      ),
    ).toBe(expected)
  })
})

describe('matchesToRemember', () => {
  test('has how much of the food one measure was', () => {
    const rows = ['3 dl Vetemjöl', 'salt', '2 ägg'].map(parseIngredientLine)
    expect(
      matchesToRemember(rows, [
        ingredient('3 dl Vetemjöl'),
        ingredient('salt', { base_amount: 5 }),
        ingredient('2 ägg', { base_amount: 110 }),
        ingredient('not on the page'),
      ]),
    ).toEqual([
      { base_amount: 0.6, base_unit: 'g', food_item_id: FLOUR, measure: 'ml', name_key: 'vetemjol' },
      { food_item_id: FLOUR, name_key: 'salt' },
      { base_amount: 55, base_unit: 'g', food_item_id: FLOUR, measure: 'st', name_key: 'agg' },
    ])
  })

  test('has no measure for what is converted without asking', () => {
    const line = '500 g vetemjöl'
    expect(matchesToRemember([parseIngredientLine(line)], [ingredient(line, { base_amount: 500 })])).toEqual([
      { food_item_id: FLOUR, name_key: 'vetemjol' },
    ])
  })

  test('has no measure of a food without a unit', () => {
    expect(
      matchesToRemember(
        [parseIngredientLine('3 dl mjöl')],
        [ingredient('3 dl mjöl', { base_unit: undefined })],
      ),
    ).toEqual([{ food_item_id: FLOUR, name_key: 'mjol' }])
  })
})
