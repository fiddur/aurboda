import { describe, expect, it } from 'vitest'

import type { RecipeNumbers } from './recipeAmount'

import { changedNutrientsText, energyChangeText } from './recipeChangeText'

const numbers = (overrides: Partial<RecipeNumbers> = {}): RecipeNumbers => ({
  minimum_fields: [],
  nutrition_state: 'full',
  per_portion: { calories: 310.4 },
  ...overrides,
})
const per100g = { per_100_g: { calories: 250 }, per_portion: undefined }
const none = { per_portion: undefined }
const minimum = { minimum_fields: ['calories'] }

describe('energyChangeText', () => {
  it.each<[Partial<RecipeNumbers>, Partial<RecipeNumbers>, string | undefined]>([
    [{}, { per_portion: { calories: 352 } }, '310 kcal per portion before, 352 kcal now.'],
    [minimum, minimum, 'At least 310 kcal per portion before, at least 310 kcal now.'],
    [per100g, per100g, '250 kcal per 100 g before, 250 kcal now.'],
    [{}, per100g, '310 kcal per portion before, 250 kcal per 100 g now.'],
    [none, {}, 'Energy unknown before, 310 kcal per portion now.'],
    [{}, { per_portion: { protein: 1 } }, '310 kcal per portion before, unknown now.'],
    [none, none, undefined],
  ])('%o to %o', (saved, page, text) => {
    expect(energyChangeText(numbers(saved), numbers(page))).toBe(text)
  })

  it('counts a recipe with both bases per portion, as it is stored', () => {
    expect(energyChangeText(numbers(), numbers({ per_100_g: { calories: 999 } }))).toBe(
      '310 kcal per portion before, 310 kcal now.',
    )
  })
})

describe('changedNutrientsText', () => {
  it.each([
    [[], undefined],
    [['calories'], undefined],
    [['calories', 'saturated_fat'], 'Saturated fat changed.'],
    [['fat', 'protein'], 'Protein and fat changed.'],
    [['fat', 'fiber', 'protein'], 'Protein, fat and fiber changed.'],
    [
      ['calories', 'epa', 'fiber', 'iron', 'protein', 'vitamin_c', 'zinc'],
      'Protein, fiber and 4 more changed.',
    ],
  ])('%o', (fields, text) => {
    expect(changedNutrientsText(fields)).toBe(text)
  })
})
