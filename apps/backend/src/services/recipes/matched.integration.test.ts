import type { ImportRecipeIngredient } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type { CentralDb } from '../central-db.ts'
import type { ReadRecipeResult } from './read.ts'
import type { RecipeRead } from './types.ts'

import { clearIngredients, getIngredients, setIngredients } from '../../db/food-item-ingredients.ts'
import { insertFoodItemPortion, listPortionsForFoodItem } from '../../db/food-item-portions.ts'
import { getRecipeSourceByFoodItemId } from '../../db/food-item-recipe-sources.ts'
import { getFoodItemById, listFoodItems, updateFoodItem, upsertFoodItem } from '../../db/food-items.ts'
import { getIngredientFoodMatches } from '../../db/ingredient-food-matches.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { cacheCompositeNutrients, createFoodItemsService } from '../food-items.ts'
import { addMeal, getMeal, resnapshotMealsForFoodItem } from '../meals.ts'
import { recipeFoods } from './foods.ts'
import { createRecipesService } from './index.ts'
import { parseIngredientLine } from './ingredient-rows.ts'

const URL_GIVEN = 'https://food.example/pancakes'

const oats = {
  calories: 370,
  default_quantity: 100,
  default_unit: 'g',
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Havregryn',
  source: 'livsmedelsverket',
}

const central = {
  getSharedFoodItemById: async (id: string) => (id === oats.id ? oats : null),
  searchSharedFoodItems: async (words: string) => (words === 'havregryn' ? [oats] : []),
} as unknown as CentralDb

const pancakes = (overrides: Partial<RecipeRead> = {}): RecipeRead => ({
  format: 'schema_org',
  host: 'food.example',
  ingredient_rows: ['3 dl vetemjöl', '6 dl mjölk', '3 ägg', '1 dl vatten'].map(parseIngredientLine),
  ingredients: ['3 dl vetemjöl', '6 dl mjölk', '3 ägg', '1 dl vatten'],
  minimum_fields: [],
  missing_ingredients: [],
  nutrition_state: 'none',
  servings: 4,
  title: 'Pancakes',
  url: URL_GIVEN,
  ...overrides,
})

const serviceFor = (recipe: RecipeRead = pancakes()) => {
  const readRecipe = vi.fn(async (): Promise<ReadRecipeResult> => ({ kind: 'found', recipe }))
  return { readRecipe, service: createRecipesService({ foods: recipeFoods(central), readRecipe }) }
}

/** Flour in grams, milk in decilitres and egg in pieces. */
const larder = async () => {
  const user = getTestUser()
  const flour = await upsertFoodItem(user, {
    calories: 350,
    default_quantity: 100,
    default_unit: 'g',
    name: 'Vetemjöl',
    protein: 10,
  })
  const milk = await upsertFoodItem(user, {
    calories: 40,
    default_quantity: 1,
    default_unit: 'dl',
    name: 'Mjölk',
  })
  const egg = await upsertFoodItem(user, {
    calories: 140,
    default_quantity: 100,
    default_unit: 'g',
    name: 'Ägg',
  })
  const piece = await insertFoodItemPortion(user, {
    base_equivalent: 50,
    food_item_id: egg.id,
    label_unit: 'st',
  })
  const lines = {
    egg: { food_item_id: egg.id, food_item_portion_id: piece.id, line: '3 ägg', portion_count: 3 },
    flour: { food_item_id: flour.id, line: '3 dl vetemjöl', quantity: 180, unit: 'g' },
    milk: { food_item_id: milk.id, line: '6 dl mjölk', quantity: 600, unit: 'ml' },
  } satisfies Record<string, ImportRecipeIngredient>
  return { egg, flour, lines, milk, piece, user }
}

const importWith = async (ingredients: ImportRecipeIngredient[], recipe?: RecipeRead) => {
  const { service } = serviceFor(recipe)
  const result = await service.import(getTestUser(), { ingredients, refresh: false, url: URL_GIVEN })
  if (result.kind !== 'found') throw new Error(JSON.stringify(result))
  return result.food_item_id
}

const detailOf = (id: string) => createFoodItemsService(central).getDetail(getTestUser(), id)

const minimumsOf = async (id: string) => (await detailOf(id))?.minimum_fields?.toSorted()

describe('a recipe worked out from its ingredients', () => {
  beforeAll(async () => {
    await startTestDb()
  }, 120_000)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('is stored as a composite for all its portions, and is exact without the water', async () => {
    const { egg, flour, lines, milk, piece, user } = await larder()
    const id = await importWith([lines.flour, lines.milk, lines.egg])

    // 630 of flour, 240 of milk and 210 of egg.
    expect(await getFoodItemById(user, id)).toMatchObject({
      calories: 1080,
      default_log_quantity: 1,
      default_quantity: 4,
      default_unit: 'portion',
      is_composite: true,
      name: 'Pancakes',
      protein: 18,
      source: 'recipe',
    })
    expect(await getIngredients(user, id)).toMatchObject([
      { ingredient_food_item_id: flour.id, quantity: 180, unit: 'g' },
      { ingredient_food_item_id: milk.id, quantity: 600, unit: 'ml' },
      { food_item_portion_id: piece.id, ingredient_food_item_id: egg.id, portion_count: 3, unit: 'st' },
    ])
    expect(await listPortionsForFoodItem(user, id)).toMatchObject([
      { base_equivalent: 4, label_unit: 'recipe' },
    ])
    const source = await getRecipeSourceByFoodItemId(user, id)
    expect(source).toMatchObject({ ingredient_lines: 3, minimum_fields: [], nutrition_state: 'matched' })
    expect(source?.stored_numbers_hash).toBeUndefined()
    expect(await minimumsOf(id)).toBeUndefined()

    const matches = await getIngredientFoodMatches(user, ['vetemjol', 'mjolk', 'agg'])
    expect(matches.get('vetemjol')).toMatchObject({ base_unit: 'g', food_item_id: flour.id, measure: 'ml' })
    expect(matches.get('vetemjol')?.base_amount).toBeCloseTo(0.6)
    expect(matches.get('mjolk')).toEqual({ food_item_id: milk.id, name_key: 'mjolk' })
    expect(matches.get('agg')).toMatchObject({ base_amount: 50, measure: 'st' })
  })

  test('takes a food of the shared library, which is suggested as it was the next time', async () => {
    const user = getTestUser()
    const porridge = pancakes({
      ingredient_rows: [parseIngredientLine('2 dl havregryn')],
      servings: undefined,
    })
    const line = { food_item_id: oats.id, line: '2 dl havregryn', quantity: 80, unit: 'g' }
    const id = await importWith([line], porridge)
    expect(await getFoodItemById(user, id)).toMatchObject({
      calories: 296,
      default_quantity: 1,
      default_unit: 'recipe',
    })
    expect(await listPortionsForFoodItem(user, id)).toEqual([])

    const { service } = serviceFor(
      pancakes({
        ingredient_rows: [parseIngredientLine('3 dl havregryn')],
        title: 'Granola',
        url: 'https://food.example/granola',
      }),
    )
    const result = await service.ingredients(user, 'https://food.example/granola')
    expect(result).toMatchObject({
      ingredients: {
        lines: [
          {
            candidates: [
              { food_item_id: oats.id, remembered: true, suggested: { quantity: 120, unit: 'g' } },
            ],
          },
        ],
        servings: 4,
        title: 'Granola',
      },
      kind: 'found',
    })
  })

  test('the saved recipe is not suggested as an ingredient of itself', async () => {
    const { lines, user } = await larder()
    const self = pancakes({
      ingredient_rows: [parseIngredientLine('1 Pancakes'), ...pancakes().ingredient_rows],
    })
    const id = await importWith([lines.flour], self)
    const result = await serviceFor(self).service.ingredients(user, URL_GIVEN)
    if (result.kind !== 'found') throw new Error(result.kind)
    const found = result.ingredients.lines.flatMap(({ candidates }) => candidates.map((c) => c.food_item_id))
    expect(found).not.toContain(id)
    expect(found).toContain(lines.flour.food_item_id)
  })

  test('is a minimum while a line has no ingredient, wherever it is used', async () => {
    const { egg, lines, user } = await larder()
    const id = await importWith([lines.flour, lines.milk])
    expect(await minimumsOf(id)).toEqual(['calories', 'protein'])
    const { service } = serviceFor()
    expect(await service.recent(user, 5)).toMatchObject([
      { calories_is_minimum: true, nutrition_state: 'matched' },
    ])
    const preview = await service.preview(user, URL_GIVEN)
    expect(preview).toMatchObject({
      preview: { saved: { changed: false, edited_by_hand: false, nutrition_state: 'none', servings: 4 } },
    })
    expect(preview.kind === 'found' && preview.preview.saved?.minimum_fields.toSorted()).toEqual([
      'calories',
      'protein',
    ])

    const supper = await upsertFoodItem(user, { default_quantity: 1, name: 'Supper' })
    await setIngredients(user, supper.id, [{ ingredient_food_item_id: id, quantity: 1, unit: 'portion' }])
    await cacheCompositeNutrients(user, central, supper.id)
    expect(await minimumsOf(supper.id)).toEqual(['calories', 'protein'])
    const meal = await addMeal(user, {
      food_items: [{ food_item_id: id, name: 'Pancakes', quantity: 1, unit: 'portion' }],
      time: '2026-12-26T18:00:00Z',
    })
    expect(meal.data?.minimum_fields?.toSorted()).toEqual(['calories', 'protein'])

    const rows = await getIngredients(user, id)
    await setIngredients(user, id, [...rows, { ingredient_food_item_id: egg.id, quantity: 150, unit: 'g' }])
    await cacheCompositeNutrients(user, central, id)
    expect(await minimumsOf(id)).toBeUndefined()
    expect(await minimumsOf(supper.id)).toBeUndefined()
    expect(await service.recent(user, 5)).toMatchObject([{ calories_is_minimum: false }])

    await setIngredients(user, id, rows)
    expect(await minimumsOf(id)).toEqual(['calories', 'protein'])
  })

  test('a minimum of an ingredient is seen on the recipe, in the recent list and before it is chosen', async () => {
    const { flour, lines, user } = await larder()
    const pancakesId = await importWith([lines.flour, lines.milk])
    const cake = pancakes({
      ingredient_rows: ['1 pancakes', '3 dl vetemjöl'].map(parseIngredientLine),
      title: 'Pancake cake',
      url: 'https://food.example/cake',
    })
    const { service } = serviceFor(cake)
    const matched = await service.ingredients(user, cake.url)
    if (matched.kind !== 'found') throw new Error(matched.kind)
    const [first, second] = matched.ingredients.lines.map(({ candidates }) => candidates[0])
    expect(first.food_item_id).toBe(pancakesId)
    expect(first.minimum_fields).toEqual(['calories', 'protein'])
    expect(second.food_item_id).toBe(flour.id)
    expect(second.minimum_fields).toBeUndefined()

    const result = await service.import(user, {
      ingredients: [
        { food_item_id: pancakesId, line: '1 pancakes', quantity: 1, unit: 'portion' },
        lines.flour,
      ],
      refresh: false,
      url: cake.url,
    })
    const cakeId = result.kind === 'found' ? result.food_item_id : ''
    expect(await minimumsOf(cakeId)).toEqual(['calories', 'protein'])
    const recent = await service.recent(user, 5)
    expect(recent.find((r) => r.food_item_id === cakeId)).toMatchObject({ calories_is_minimum: true })
  })

  test('sent again, or with refresh, it is answered unchanged', async () => {
    const { lines, user } = await larder()
    const id = await importWith([lines.flour, lines.milk, lines.egg])
    // As when the first import ended before its values were written.
    await updateFoodItem(user, id, { calories: null })
    const { service } = serviceFor()
    for (const refresh of [false, true]) {
      expect(await service.import(user, { ingredients: [lines.flour], refresh, url: URL_GIVEN })).toEqual({
        food_item_id: id,
        kind: 'found',
      })
    }
    expect(await getIngredients(user, id)).toHaveLength(3)
    expect(await getFoodItemById(user, id)).toMatchObject({ calories: 1080 })
  })

  test('a refresh does nothing when the page has numbers later, and none are offered', async () => {
    const { lines, user } = await larder()
    const id = await importWith([lines.flour])
    const { service } = serviceFor(pancakes({ nutrition_state: 'main_only', per_portion: { calories: 999 } }))
    const preview = await service.preview(user, URL_GIVEN)
    expect(preview).toMatchObject({ preview: { saved: { changed: false } } })
    await service.import(user, { refresh: true, url: URL_GIVEN })
    expect(await getFoodItemById(user, id)).toMatchObject({ calories: 630, is_composite: true })
  })

  test('one whole recipe that is no composite any more gets portions from a page with numbers', async () => {
    const { lines, user } = await larder()
    const id = await importWith([lines.flour], pancakes({ servings: undefined }))
    const logged = await addMeal(user, {
      food_items: [{ food_item_id: id, name: 'Pancakes', quantity: 0.5, unit: 'recipe' }],
      time: '2026-12-26T12:00:00Z',
    })
    expect(logged.data?.calories).toBe(315)

    await clearIngredients(user, id)
    const { service } = serviceFor(pancakes({ nutrition_state: 'main_only', per_portion: { calories: 200 } }))
    await service.import(user, { refresh: true, url: URL_GIVEN })
    expect(await getFoodItemById(user, id)).toMatchObject({
      calories: 200,
      default_quantity: 1,
      default_unit: 'portion',
    })
    expect(await listPortionsForFoodItem(user, id)).toMatchObject([
      { base_equivalent: 4, label_unit: 'recipe' },
    ])
    await resnapshotMealsForFoodItem(user, id)
    expect((await getMeal(user, logged.data?.id ?? '')).data?.calories).toBe(400)
  })

  test('is ignored for a page with numbers, and wins over typed ones', async () => {
    const { lines, user } = await larder()
    const { service } = serviceFor(pancakes({ nutrition_state: 'main_only', per_portion: { calories: 300 } }))
    const body = { ingredients: [lines.flour], nutrients: { calories: 90 }, refresh: false, url: URL_GIVEN }
    const result = await service.import(user, body)
    const id = result.kind === 'found' ? result.food_item_id : ''
    expect(await getFoodItemById(user, id)).toMatchObject({ calories: 300, is_composite: false })
    expect(await getIngredientFoodMatches(user, ['vetemjol'])).toEqual(new Map())

    const url = 'https://food.example/crepes'
    const crepes = await serviceFor(pancakes({ title: 'Crepes', url })).service.import(user, { ...body, url })
    const other = crepes.kind === 'found' ? crepes.food_item_id : ''
    expect(await getFoodItemById(user, other)).toMatchObject({ calories: 630, is_composite: true })
  })

  test('says which food cannot be used, before the page is read', async () => {
    const { egg, lines, piece, user } = await larder()
    const bare = await upsertFoodItem(user, { calories: 10, name: 'Örter' })
    const unknown = await upsertFoodItem(user, { default_quantity: 100, default_unit: 'g', name: 'Okra' })
    const missing = '11111111-1111-4111-8111-111111111111'
    const { readRecipe, service } = serviceFor()
    const before = (await listFoodItems(user, 50)).length
    const refusal = (bad: ImportRecipeIngredient) =>
      service.import(user, { ingredients: [lines.flour, bad], refresh: false, url: URL_GIVEN })

    for (const [bad, error] of [
      [{ ...lines.egg, food_item_id: missing }, `Food item not found: ${missing}, for "3 ägg"`],
      [{ food_item_id: egg.id, line: '3 ägg', quantity: 0, unit: 'g' }, /"Ägg".*more than 0/],
      [
        { food_item_id: egg.id, line: '3 ägg', quantity: 3, unit: 'dl' },
        /"Ägg".*dl cannot be converted to g/,
      ],
      [{ food_item_id: bare.id, line: 'örter', quantity: 1 }, /"Örter".*default quantity/],
      [{ food_item_id: unknown.id, line: 'okra', quantity: 50, unit: 'g' }, /"Okra".*no energy value/],
      [{ ...lines.milk, food_item_portion_id: piece.id, portion_count: 1 }, /"Mjölk".*does not belong/],
      [{ ...lines.egg, food_item_portion_id: missing }, /"Ägg".*Portion not found/],
    ] as [ImportRecipeIngredient, RegExp | string][]) {
      expect(await refusal(bad)).toEqual({
        error: typeof error === 'string' ? error : expect.stringMatching(error),
        kind: 'bad_ingredients',
      })
    }
    expect(readRecipe).not.toHaveBeenCalled()
    expect(await listFoodItems(user, 50)).toHaveLength(before)
  })
})
