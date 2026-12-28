import { describe, expect, test } from 'vitest'

import type { RecipeRead } from './types.ts'

import {
  compareRecipe,
  isSameRecipe,
  refreshedPortions,
  storedNumbers,
  storedNumbersHash,
} from './changes.ts'
import { recipeContentHash, recipeFoodItem } from './food-item.ts'

const recipe = (overrides: Partial<RecipeRead> = {}): RecipeRead => ({
  format: 'byggvir',
  host: 'byggvir.example',
  ingredient_rows: [],
  ingredients: [],
  minimum_fields: ['fat'],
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

const per100g = { per_portion: undefined, portion_weight_g: undefined, servings: undefined }
const noNumbers: Partial<RecipeRead> = {
  minimum_fields: [],
  nutrition_state: 'none',
  per_100_g: undefined,
  per_portion: undefined,
}

/** A read as the import stores it. */
const imported = (read = recipe(), typed?: { calories: number }) => {
  const { default_quantity, default_unit, nutrients, nutrition_state, portions } = recipeFoodItem(read, typed)
  const source = { minimum_fields: read.minimum_fields, nutrition_state }
  const food = { ...nutrients, default_quantity, default_unit, is_composite: false }
  return {
    food,
    portions,
    source: {
      ...source,
      content_hash: recipeContentHash(read),
      stored_numbers_hash: storedNumbersHash(storedNumbers(food, portions, source)),
    },
  }
}

const compared = (
  stored: ReturnType<typeof imported>,
  fresh: RecipeRead,
  food: Partial<Record<string, unknown>> = {},
) => {
  const edited = { ...stored.food, ...food }
  return compareRecipe({
    food: edited,
    fresh,
    numbers: storedNumbers(edited, stored.portions, stored.source),
    source: stored.source,
  })
}

describe('storedNumbers', () => {
  test('per portion, with the weight of a portion and the portions of the recipe', () => {
    const { food, portions, source } = imported()
    expect(storedNumbers(food, portions, source)).toEqual({
      minimum_fields: ['fat'],
      nutrition_state: 'full',
      per_portion: { calories: 200, fat: 10 },
      portion_weight_g: 50,
      servings: 20,
      servings_text: 'bullar',
    })
  })

  test('per 100 g for a food counted in grams, whatever its base quantity', () => {
    const { food, portions, source } = imported(recipe(per100g))
    const expected = {
      minimum_fields: ['fat'],
      nutrition_state: 'full',
      per_100_g: { calories: 400, fat: 20 },
      total_weight_g: 1000,
    }
    expect(storedNumbers(food, portions, source)).toEqual(expected)
    const per50g = { ...food, calories: 200, default_quantity: 50, fat: 10 }
    expect(storedNumbers(per50g, portions, source)).toEqual(expected)
  })

  test('per one unit when the values are for several', () => {
    const { food, portions, source } = imported()
    const forTwo = { ...food, calories: 400, default_quantity: 2, default_unit: 'st', fat: 20 }
    expect(storedNumbers(forTwo, portions, source)).toMatchObject({
      per_portion: { calories: 200, fat: 10 },
      servings_text: 'st',
    })
  })

  test('typed numbers count as none of the page, and a food without values has no base', () => {
    const typed = imported(recipe(noNumbers), { calories: 90 })
    expect(storedNumbers(typed.food, typed.portions, typed.source)).toMatchObject({
      nutrition_state: 'none',
      per_portion: { calories: 90 },
    })
    const bare = imported(recipe(noNumbers))
    const numbers = storedNumbers(bare.food, bare.portions, bare.source)
    expect(numbers.per_portion).toBeUndefined()
    expect(numbers.per_100_g).toBeUndefined()
  })
})

describe('compareRecipe', () => {
  const unchanged = { changed: false, changed_fields: [], edited_by_hand: false }

  test.each<[string, Partial<RecipeRead>]>([
    ['the same page', {}],
    [
      'a new title, unit name and address',
      { servings_text: 'st', title: 'Sun buns', url: 'https://b.example/' },
    ],
    ['the same values written with other rounding', { per_portion: { calories: 200.0000001, fat: 10 } }],
  ])('unchanged with %s', (_, change) => {
    expect(compared(imported(), recipe(change))).toEqual(unchanged)
  })

  test('names the values that differ, also one that came or went', () => {
    const fresh = recipe({ per_portion: { calories: 250, fat: 10.00001, protein: 3 } })
    expect(compared(imported(), fresh)).toEqual({
      changed: true,
      changed_fields: ['calories', 'protein'],
      edited_by_hand: false,
    })
    const less = recipe({ per_portion: { calories: 200 } })
    expect(compared(imported(), less).changed_fields).toEqual(['fat'])
  })

  test('names no value when only a weight or the number of portions changed', () => {
    for (const change of [{ portion_weight_g: 60 }, { servings: 12 }]) {
      expect(compared(imported(), recipe(change))).toEqual({ ...unchanged, changed: true })
    }
  })

  test('names every value when one is per portion and the other per 100 g', () => {
    const fresh = recipe({ ...per100g, per_100_g: { calories: 200, protein: 3 } })
    expect(compared(imported(), fresh).changed_fields).toEqual(['calories', 'fat', 'protein'])
  })

  test('sees that the page has no numbers any more', () => {
    expect(compared(imported(), recipe(noNumbers))).toEqual({
      changed: true,
      changed_fields: ['calories', 'fat'],
      edited_by_hand: false,
    })
  })

  test('a recipe matched to foods has nothing to replace while the page has none, also without its ingredients', () => {
    const typed = imported(recipe(noNumbers), { calories: 90 })
    const matched = { ...typed, source: { ...typed.source, nutrition_state: 'matched' as const } }
    expect(storedNumbers(matched.food, matched.portions, matched.source).nutrition_state).toBe('none')
    expect(compared(matched, recipe({ ...noNumbers, servings: 7 }))).toEqual(unchanged)
  })

  test('typed numbers stand while the page has none', () => {
    const typed = imported(recipe(noNumbers), { calories: 90 })
    expect(compared(typed, recipe({ ...noNumbers, servings: 7 }))).toEqual(unchanged)
    expect(compared(typed, recipe())).toMatchObject({ changed: true, changed_fields: ['calories', 'fat'] })
  })

  test('a page that never had numbers has none to offer, whatever else changed', () => {
    const byName = imported(recipe(noNumbers))
    expect(compared(byName, recipe({ ...noNumbers, servings: 7 }))).toEqual(unchanged)
    expect(compared(byName, recipe())).toMatchObject({ changed: true, changed_fields: ['calories', 'fat'] })
  })

  test('a composite food has nothing to replace', () => {
    expect(compared(imported(), recipe({ servings: 12 }), { is_composite: true }).changed).toBe(false)
  })

  test.each<[string, Partial<Record<string, unknown>>, boolean]>([
    ['a value', { calories: 210 }, true],
    ['a value taken away', { fat: undefined }, true],
    ['the base', { default_quantity: 100, default_unit: 'g' }, true],
    ['the name of the unit', { default_unit: 'st' }, false],
    ['the same values for three', { calories: 600, default_quantity: 3, fat: 30 }, false],
  ])('tells an edit by hand of %s', (_, edit, expected) => {
    expect(compared(imported(), recipe(), edit)).toEqual({ ...unchanged, edited_by_hand: expected })
  })

  test('counts a row without a hash of its numbers as not edited', () => {
    const { food, portions, source } = imported()
    const result = compareRecipe({
      food,
      fresh: recipe(),
      numbers: storedNumbers({ ...food, calories: 1 }, portions, source),
      source: { ...source, stored_numbers_hash: undefined },
    })
    expect(result.edited_by_hand).toBe(false)
  })
})

describe('isSameRecipe', () => {
  test.each([
    ['a', 'a', true],
    ['a', 'b', false],
    [undefined, 'b', true],
    ['a', undefined, true],
    [undefined, undefined, true],
  ])('saved with id %s, read with id %s', (saved, read, expected) => {
    expect(isSameRecipe({ site_recipe_id: saved }, { site_recipe_id: read })).toBe(expected)
  })
})

describe('refreshedPortions', () => {
  const portion = (id: string, label_unit: string, base_equivalent: number) => ({
    base_equivalent,
    id,
    label_unit,
  })
  const perPortion = [portion('g', 'g', 0.02), portion('r', 'recipe', 20), portion('p', 'plate', 3)]
  const inGrams = [portion('r', 'recipe', 1000), portion('s', 'slice', 40)]
  const refreshed = (
    default_unit: string | undefined,
    portions: typeof perPortion,
    change: Partial<RecipeRead> = {},
    stored: { default_quantity?: number; servings_text?: string } = {},
  ) => {
    const read = recipe(change)
    const { default_quantity, servings_text } = { default_quantity: 1, servings_text: 'bullar', ...stored }
    return refreshedPortions({
      food: { default_quantity, default_unit },
      fresh: recipeFoodItem(read),
      portion_weight_g: read.portion_weight_g,
      portions,
      servings_text,
    })
  }

  test('updates those of the recipe by their label and leaves the others', () => {
    expect(refreshed('bullar', perPortion, { portion_weight_g: 100, servings: 10 })).toEqual({
      default_unit: 'bullar',
      has_new_base: false,
      inserted: [],
      removed: [],
      same_as_base: undefined,
      updated: [
        { base_equivalent: 0.01, id: 'g' },
        { base_equivalent: 10, id: 'r' },
      ],
    })
  })

  test("adds what the food lacks, except a unit named as the food's own", () => {
    expect(refreshed('st', [])).toMatchObject({
      default_unit: 'st',
      inserted: [
        { base_equivalent: 0.02, label_unit: 'g' },
        { base_equivalent: 20, label_unit: 'recipe' },
      ],
    })
    expect(refreshed('recipe', [], {}, { servings_text: 'recipe' })).toMatchObject({
      has_new_base: false,
      inserted: [{ base_equivalent: 0.02, label_unit: 'g' }],
    })
  })

  test('leaves a portion of the recipe that the read no longer gives', () => {
    const gone = { portion_weight_g: undefined, servings: undefined }
    expect(refreshed('bullar', perPortion, gone)).toMatchObject({ inserted: [], removed: [], updated: [] })
  })

  test('from per portion to per 100 g, by the grams the stored portion had', () => {
    expect(refreshed('bullar', perPortion, { ...per100g, total_weight_g: 900 })).toEqual({
      default_unit: 'g',
      has_new_base: true,
      inserted: [{ base_equivalent: 50, label_unit: 'bullar' }],
      removed: [],
      same_as_base: 'g',
      updated: [
        { base_equivalent: 900, id: 'r' },
        { base_equivalent: 150, id: 'p' },
      ],
    })
  })

  test('from per 100 g to per portion, by the grams of the portion read', () => {
    expect(refreshed('g', inGrams)).toEqual({
      default_unit: 'bullar',
      has_new_base: true,
      inserted: [{ base_equivalent: 0.02, label_unit: 'g' }],
      removed: [],
      same_as_base: undefined,
      updated: [
        { base_equivalent: 20, id: 'r' },
        { base_equivalent: 0.8, id: 's' },
      ],
    })
  })

  test('a portion with the name of the new base unit gets its weight in its name', () => {
    const smaller = { portion_weight_g: 40, servings: 25 }
    const updatedFrom = (...more: typeof inGrams) => refreshed('g', [...inGrams, ...more], smaller).updated
    const bun = portion('b', 'bullar', 50)
    expect(updatedFrom(bun)).toEqual([
      { base_equivalent: 25, id: 'r' },
      { base_equivalent: 1, id: 's' },
      { base_equivalent: 1.25, id: 'b', label_unit: 'bullar (50 g)' },
    ])
    expect(updatedFrom(bun, portion('o', 'bullar (50 g)', 50))).toContainEqual({
      base_equivalent: 1.25,
      id: 'b',
      label_unit: 'bullar (50 g) 2',
    })
  })

  test('which it keeps when the weight of a portion changes', () => {
    const named = [portion('g', 'g', 0.025), portion('b', 'bullar (50 g)', 1.25), portion('p', 'plate', 3)]
    expect(refreshed('bullar', named, { portion_weight_g: 40, servings: undefined }).updated).toEqual([
      { base_equivalent: 0.025, id: 'g' },
    ])
    expect(refreshed('bullar', named, { portion_weight_g: 50, servings: undefined }).updated).toEqual([
      { base_equivalent: 0.02, id: 'g' },
      { base_equivalent: 1, id: 'b' },
    ])
    expect(refreshed('bullar', [portion('g', 'g', 0.025), portion('b', 'bullar (50 g)', 2)]).updated).toEqual(
      [{ base_equivalent: 0.02, id: 'g' }],
    )
  })

  test.each([
    ['påse (1234 g)', 1234],
    ['bit (12,5 g)', 12.5],
    ['tredjedel (16.7 g)', 50 / 3],
  ])('also in the name a person gave, as %s', (name, grams) => {
    const named = [portion('g', 'g', 0.025), portion('b', name, grams * 0.025)]
    const [, resized] = refreshed('bullar', named, { portion_weight_g: 50, servings: undefined }).updated
    expect(resized.base_equivalent).toBeCloseTo(grams / 50, 10)
  })

  test('the name with the weight is no longer than a unit may be', () => {
    const servings_text = 'b'.repeat(100)
    const { updated } = refreshed('g', [portion('b', servings_text, 60)], { servings_text })
    expect(updated).toEqual([
      { base_equivalent: 1.2, id: 'b', label_unit: `${servings_text.slice(0, 93)} (60 g)` },
    ])
  })

  test('a portion of another size with the name of the old base unit gets its weight in its name', () => {
    const buns = [portion('g', 'g', 0.025), portion('b', 'bullar', 1.25)]
    expect(refreshed('bullar', buns, { ...per100g, total_weight_g: undefined })).toEqual({
      default_unit: 'g',
      has_new_base: true,
      inserted: [{ base_equivalent: 40, label_unit: 'bullar' }],
      removed: [],
      same_as_base: 'g',
      updated: [{ base_equivalent: 50, id: 'b', label_unit: 'bullar (50 g)' }],
    })
    const twin = [portion('g', 'g', 0.025), portion('b', 'bullar', 1)]
    expect(refreshed('bullar', twin, { ...per100g, total_weight_g: undefined })).toMatchObject({
      inserted: [],
      updated: [{ base_equivalent: 40, id: 'b' }],
    })
  })

  test('or its size, when no weight is known', () => {
    const cups = [portion('b', 'bullar', 2)]
    const change = { portion_weight_g: undefined }
    expect(refreshed('dl', cups, change, { default_quantity: 4 }).updated).toEqual([
      { base_equivalent: 0.5, id: 'b', label_unit: 'bullar (×0.5)' },
    ])
  })

  test('and is the base unit when it has the same size', () => {
    expect(refreshed('g', [...inGrams, portion('b', 'bullar', 50)])).toMatchObject({
      default_unit: 'bullar',
      same_as_base: 'b',
      updated: [{ id: 'r' }, { id: 's' }],
    })
  })

  test('the whole of a base edited to another measure is one portion', () => {
    expect(refreshed('dl', perPortion, {}, { default_quantity: 4 })).toEqual({
      default_unit: 'bullar',
      has_new_base: true,
      inserted: [{ base_equivalent: 0.25, label_unit: 'dl' }],
      removed: [],
      same_as_base: undefined,
      updated: [
        { base_equivalent: 0.02, id: 'g' },
        { base_equivalent: 20, id: 'r' },
        { base_equivalent: 0.75, id: 'p' },
      ],
    })
  })

  test('and is that weight, when the page now has numbers per 100 g', () => {
    const change = { ...per100g, portion_weight_g: 50 }
    expect(refreshed('dl', [], change, { default_quantity: 4 })).toMatchObject({
      default_unit: 'g',
      inserted: [
        { base_equivalent: 1000, label_unit: 'recipe' },
        { base_equivalent: 12.5, label_unit: 'dl' },
      ],
    })
  })

  test('a base of one whole recipe is all of its portions, once the page says how many', () => {
    const plate = [portion('p', 'plate', 0.25)]
    expect(refreshed('recipe', plate, {}, { servings_text: undefined })).toEqual({
      default_unit: 'bullar',
      has_new_base: true,
      inserted: [
        { base_equivalent: 0.02, label_unit: 'g' },
        { base_equivalent: 20, label_unit: 'recipe' },
      ],
      removed: [],
      same_as_base: undefined,
      updated: [{ base_equivalent: 5, id: 'p' }],
    })
    expect(refreshed('recipe', plate, { servings: undefined }, { servings_text: undefined })).toMatchObject({
      default_unit: 'bullar',
      has_new_base: true,
      removed: ['p'],
    })
  })

  test.each([
    ["the recipe's own portions", 'bullar', 4, 'bullar'],
    ['portions, when the recipe had no word for them', 'portion', 4, undefined],
    ['what the page calls them now', 'bullar', 4, 'st'],
    ['one of another name', 'dl', 1, 'bullar'],
  ])('a base of %s stays', (_, unit, default_quantity, servings_text) => {
    expect(refreshed(unit, perPortion, {}, { default_quantity, servings_text })).toMatchObject({
      default_unit: unit,
      has_new_base: false,
    })
  })

  test('removes those whose size cannot be told in the new base', () => {
    expect(refreshed('g', inGrams, { portion_weight_g: undefined })).toMatchObject({
      removed: ['s'],
      updated: [{ base_equivalent: 20, id: 'r' }],
    })
    const [, whole, plate] = perPortion
    expect(refreshed('bullar', [whole, plate], { ...per100g, total_weight_g: undefined })).toMatchObject({
      default_unit: 'g',
      inserted: [],
      removed: ['r', 'p'],
      updated: [],
    })
  })
})
