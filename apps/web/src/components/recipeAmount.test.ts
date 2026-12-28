import type { FoodItemDetail, RecipePreview } from '@aurboda/api-spec'

import { describe, expect, it } from 'vitest'

import { mealRowForAmount, recipeAmountModes, recipeAmountValues } from './recipeAmount'

const preview = (overrides: Partial<RecipePreview> = {}): RecipePreview => ({
  format: 'byggvir',
  host: 'byggvir.example',
  ingredients: [],
  minimum_fields: [],
  missing_ingredients: [],
  nutrition_state: 'full',
  per_100_g: { calories: 300, protein: 8 },
  per_portion: { calories: 150, protein: 4 },
  portion_weight_g: 50,
  servings: 12,
  servings_text: 'buns',
  title: 'Buns',
  total_weight_g: 600,
  url: 'https://byggvir.example/r/buns',
  ...overrides,
})

const per100g = preview({ per_portion: undefined, portion_weight_g: undefined, servings: undefined })

describe('recipeAmountModes', () => {
  it('offers all three when the data allows it', () => {
    expect(recipeAmountModes(preview())).toEqual(['unit', 'grams', 'share'])
  })

  it('offers only the unit without a weight and a number of portions', () => {
    expect(
      recipeAmountModes(
        preview({
          per_100_g: undefined,
          portion_weight_g: undefined,
          servings: undefined,
          total_weight_g: undefined,
        }),
      ),
    ).toEqual(['unit'])
  })

  it('counts a recipe stored per 100 g in grams, and as a share when its weight is known', () => {
    expect(recipeAmountModes(per100g)).toEqual(['grams', 'share'])
    expect(recipeAmountModes({ ...per100g, total_weight_g: undefined })).toEqual(['grams'])
  })

  it('offers none without numbers', () => {
    expect(recipeAmountModes(preview({ per_100_g: undefined, per_portion: undefined }))).toEqual([])
  })

  it('leaves out a way whose portion the import cannot store', () => {
    expect(recipeAmountModes(preview({ servings_text: 'g' }))).toEqual(['unit', 'share'])
    expect(recipeAmountModes(preview({ servings_text: 'recipe' }))).toEqual(['unit', 'grams'])
  })
})

/** Worked out from the ingredients of a page that does not say how many portions it makes. */
const oneRecipe = {
  minimum_fields: [],
  nutrition_state: 'none' as const,
  per_portion: { calories: 900 },
  servings_text: 'recipe',
}

describe('recipeAmountValues', () => {
  it('takes a share of the numbers of one whole recipe, the only way to count it', () => {
    expect(recipeAmountModes(oneRecipe)).toEqual(['share'])
    expect(recipeAmountValues(oneRecipe, 'share', 0.25)).toEqual({ calories: 225 })
  })

  it('scales each way of counting', () => {
    expect(recipeAmountValues(preview(), 'unit', 2)).toEqual({ calories: 300, protein: 8 })
    expect(recipeAmountValues(preview(), 'grams', 50)).toEqual({ calories: 150, protein: 4 })
    expect(recipeAmountValues(preview(), 'share', 0.25)).toEqual({ calories: 450, protein: 12 })
  })

  it('works grams out from the portion when there are no numbers per 100 g', () => {
    expect(recipeAmountValues(preview({ per_100_g: undefined }), 'grams', 100)).toEqual({
      calories: 300,
      protein: 8,
    })
  })

  it('takes a share of the whole weight for a recipe per 100 g', () => {
    expect(recipeAmountValues(per100g, 'share', 0.5)).toEqual({ calories: 900, protein: 24 })
  })

  it('leaves unknown values out and keeps a 0', () => {
    const values = recipeAmountValues(
      preview({ per_portion: { calories: 100, fat: undefined, fiber: 0 } }),
      'unit',
      2,
    )
    expect(values).toEqual({ calories: 200, fiber: 0 })
    expect('fat' in values).toBe(false)
  })
})

const gram = {
  base_equivalent: 0.02,
  food_item_id: 'f',
  id: 'g-id',
  label_unit: 'g',
  sort_order: 0,
  created_at: '2026-12-26T10:00:00.000Z',
  updated_at: '2026-12-26T10:00:00.000Z',
}
const whole = {
  base_equivalent: 12,
  food_item_id: 'f',
  id: 'r-id',
  label_unit: 'recipe',
  sort_order: 0,
  created_at: '2026-12-26T10:00:00.000Z',
  updated_at: '2026-12-26T10:00:00.000Z',
}
const detail = (overrides: Partial<FoodItemDetail> = {}): FoodItemDetail =>
  ({
    default_quantity: 1,
    default_unit: 'buns',
    id: 'f',
    name: 'Buns',
    portions: [gram, whole],
    ...overrides,
  }) as FoodItemDetail

describe('mealRowForAmount', () => {
  it('counts the unit in the base quantity', () => {
    expect(mealRowForAmount(detail(), 'unit', 2)).toEqual({ quantity: 2, unit: 'buns' })
  })

  it('counts grams and shares in their portions', () => {
    expect(mealRowForAmount(detail(), 'grams', 80)).toEqual({ portion: gram, portion_count: 80 })
    expect(mealRowForAmount(detail(), 'share', 0.25)).toEqual({ portion: whole, portion_count: 0.25 })
    expect(mealRowForAmount(detail(), 'share', 1 / 3)).toEqual({ portion: whole, portion_count: 0.3333 })
  })

  it('counts grams in the base quantity of a food stored per 100 g', () => {
    const food = detail({ default_quantity: 100, default_unit: 'g', portions: [whole] })
    expect(mealRowForAmount(food, 'grams', 80)).toEqual({ quantity: 80, unit: 'g' })
    expect(mealRowForAmount(food, 'share', 0.5)).toEqual({ portion: whole, portion_count: 0.5 })
  })

  it('counts a share of a food stored as one recipe in its base quantity', () => {
    const food = detail({ default_unit: 'recipe', portions: [] })
    expect(mealRowForAmount(food, 'share', 1 / 3)).toEqual({ quantity: 0.3333, unit: 'recipe' })
  })

  it('counts the portions of a food stored as all of them in its base unit', () => {
    const food = detail({ default_quantity: 4, default_unit: 'portion', portions: [whole] })
    expect(mealRowForAmount(food, 'unit', 2)).toEqual({ quantity: 2, unit: 'portion' })
  })

  it('has no row when the food was edited so that it no longer has the unit', () => {
    expect(mealRowForAmount(detail({ portions: [] }), 'grams', 80)).toBeUndefined()
    expect(mealRowForAmount(detail({ portions: undefined }), 'share', 1)).toBeUndefined()
    expect(mealRowForAmount(detail({ default_unit: 'g' }), 'unit', 2)).toBeUndefined()
  })
})
