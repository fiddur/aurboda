import { describe, expect, test } from 'vitest'

import type { RecipeRead } from './types.ts'

import { recipeContentHash, recipeFoodItem, recipeUrlKey } from './food-item.ts'

const recipe = (overrides: Partial<RecipeRead> = {}): RecipeRead => ({
  format: 'byggvir',
  host: 'byggvir.example',
  ingredient_rows: [],
  ingredients: [],
  minimum_fields: [],
  missing_ingredients: [],
  nutrition_state: 'full',
  per_100_g: { calories: 400, fat: 20 },
  per_portion: { calories: 200, fat: 10 },
  portion_weight_g: 50,
  servings: 20,
  servings_text: 'bullar',
  title: 'Moon buns',
  total_weight_g: 1000,
  url: 'https://byggvir.example/r/moon-buns',
  ...overrides,
})

/** The calories of `count` of a unit, as meals scale them. */
const calories = (food: ReturnType<typeof recipeFoodItem>, label: string, count: number) => {
  const portion = food.portions.find(({ label_unit }) => label_unit === label)
  return ((food.nutrients.calories ?? 0) * count * (portion?.base_equivalent ?? 0)) / food.default_quantity
}

describe('recipeFoodItem', () => {
  test('per portion, in the unit of the recipe, with grams and the whole recipe as portions', () => {
    const food = recipeFoodItem(recipe())
    expect(food).toEqual({
      default_quantity: 1,
      default_unit: 'bullar',
      nutrients: { calories: 200, fat: 10 },
      nutrition_state: 'full',
      portions: [
        { base_equivalent: 0.02, label_unit: 'g' },
        { base_equivalent: 20, label_unit: 'recipe' },
      ],
    })
    expect(calories(food, 'g', 100)).toBe(400)
    expect(calories(food, 'recipe', 1)).toBe(4000)
  })

  test('per 100 g when the recipe does not say how many it makes', () => {
    const food = recipeFoodItem(
      recipe({ per_portion: undefined, portion_weight_g: undefined, servings: undefined }),
    )
    expect(food).toMatchObject({
      default_quantity: 100,
      default_unit: 'g',
      nutrients: { calories: 400, fat: 20 },
    })
    expect(calories(food, 'recipe', 1)).toBe(4000)
  })

  test('one portion and nothing else when the page has neither numbers nor a yield', () => {
    expect(
      recipeFoodItem(
        recipe({
          nutrition_state: 'none',
          per_100_g: undefined,
          per_portion: undefined,
          portion_weight_g: undefined,
          servings: undefined,
          servings_text: undefined,
        }),
      ),
    ).toEqual({
      default_quantity: 1,
      default_unit: 'portion',
      nutrients: {},
      nutrition_state: 'none',
      portions: [],
    })
  })

  test('typed numbers count only when the page has none', () => {
    const none = recipe({ nutrition_state: 'none', per_100_g: undefined, per_portion: undefined })
    expect(recipeFoodItem(none, { calories: 90 })).toMatchObject({
      nutrients: { calories: 90 },
      nutrition_state: 'typed',
    })
    expect(recipeFoodItem(none, {}).nutrition_state).toBe('none')
    expect(recipeFoodItem(recipe(), { calories: 90 })).toMatchObject({
      nutrients: { calories: 200 },
      nutrition_state: 'full',
    })
  })

  test('has no portion named as the base unit', () => {
    expect(recipeFoodItem(recipe({ servings_text: 'g' })).portions).toEqual([
      { base_equivalent: 20, label_unit: 'recipe' },
    ])
  })
})

describe('recipeContentHash', () => {
  test('is the same for the same recipe, whatever the order', () => {
    expect(recipeContentHash(recipe({ minimum_fields: ['fat', 'calories'] }))).toBe(
      recipeContentHash(
        recipe({ minimum_fields: ['calories', 'fat'], per_portion: { fat: 10, calories: 200 } }),
      ),
    )
  })

  test.each<[string, Partial<RecipeRead>]>([
    ['a value', { per_portion: { calories: 201, fat: 10 } }],
    ['a value gone', { per_portion: { calories: 200 } }],
    ['the servings', { servings: 21 }],
    ['the weight of a portion', { portion_weight_g: 55 }],
    ['the state', { nutrition_state: 'at_least' }],
    ['a minimum', { minimum_fields: ['fat'] }],
  ])('changes with %s', (_, change) => {
    expect(recipeContentHash(recipe(change))).not.toBe(recipeContentHash(recipe()))
  })

  test.each<[string, Partial<RecipeRead>]>([
    ['the picture', { image_url: 'https://a.example/' }],
    ['the edit time', { source_updated_at: '2026-01-01' }],
    ['the title', { title: 'Sun buns' }],
    ['the name of the unit', { servings_text: 'st' }],
    ['rounding', { per_portion: { calories: 200.00000001, fat: 10 }, portion_weight_g: 49.99999999 }],
    ['the total weight, which is not stored beside portions', { total_weight_g: 1001 }],
  ])('does not change with %s', (_, change) => {
    expect(recipeContentHash(recipe(change))).toBe(recipeContentHash(recipe()))
  })

  test('counts the total weight of a recipe that is stored per 100 g, and not its servings', () => {
    const per100g = (change: Partial<RecipeRead> = {}) =>
      recipeContentHash(recipe({ per_portion: undefined, ...change }))
    expect(per100g({ total_weight_g: 1001 })).not.toBe(per100g())
    expect(per100g({ servings: 21 })).toBe(per100g())
    expect(per100g()).not.toBe(recipeContentHash(recipe()))
  })
})

describe('recipeUrlKey', () => {
  test('drops the fragment and the key, and lowercases the host', () => {
    expect(recipeUrlKey('https://Byggvir.Example/r/Buns?a=1&key=s3cret#top')).toBe(
      'https://byggvir.example/r/Buns?a=1',
    )
    expect(recipeUrlKey('https://byggvir.example/r/Buns?key=s3cret')).toBe('https://byggvir.example/r/Buns')
  })
})
