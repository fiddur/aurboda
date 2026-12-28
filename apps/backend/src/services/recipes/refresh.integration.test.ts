import type { RecipePreview } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { CentralDb } from '../central-db.ts'
import type { RecipesServiceDeps } from './index.ts'
import type { ReadRecipeResult } from './read.ts'
import type { RecipeRead } from './types.ts'

import { setIngredients } from '../../db/food-item-ingredients.ts'
import { insertFoodItemPortion, listPortionsForFoodItem } from '../../db/food-item-portions.ts'
import { getRecipeSourceByFoodItemId } from '../../db/food-item-recipe-sources.ts'
import { getFoodItemById, listFoodItems, updateFoodItem, upsertFoodItem } from '../../db/food-items.ts'
import { getMealFoodItems } from '../../db/meal-food-items.ts'
import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import { getCentralDb } from '../central-db.ts'
import { createFoodItemsService } from '../food-items.ts'
import { addMeal, getMeal, resnapshotMealsForFoodItem } from '../meals.ts'
import { recipeFoods } from './foods.ts'
import { createRecipesService } from './index.ts'

const URL_GIVEN = 'https://byggvir.example/r/moon-buns?key=s3cret'
const IMPORTED = new Date('2026-12-26T12:00:00Z')
const LATER = new Date('2026-12-27T12:00:00Z')

const noCentral = { getSharedFoodItemById: async () => null } as unknown as CentralDb
const foods = recipeFoods(noCentral)

const recipe = (overrides: Partial<RecipeRead> = {}): RecipeRead => ({
  format: 'byggvir',
  host: 'byggvir.example',
  image_url: 'https://byggvir.example/img/buns.jpg',
  ingredient_rows: [],
  ingredients: ['500 g flour'],
  minimum_fields: ['iodine'],
  missing_ingredients: [],
  nutrition_state: 'full',
  per_100_g: { calories: 400, iodine: 4, protein: 8 },
  per_portion: { calories: 200, iodine: 2, protein: 4 },
  portion_weight_g: 50,
  servings: 20,
  servings_text: 'bullar',
  site_recipe_id: 'abc123',
  title: 'Moon buns',
  total_weight_g: 1000,
  url: URL_GIVEN,
  ...overrides,
})

const changed = (overrides: Partial<RecipeRead> = {}): RecipeRead =>
  recipe({
    image_url: 'https://byggvir.example/img/new.jpg',
    minimum_fields: ['calories'],
    per_portion: { calories: 250, fat: 9, iodine: 2 },
    portion_weight_g: 100,
    servings: 10,
    servings_text: 'st',
    title: 'Sun buns',
    ...overrides,
  })

const per100g: Partial<RecipeRead> = {
  per_portion: undefined,
  portion_weight_g: undefined,
  servings: undefined,
  servings_text: undefined,
}

const noNumbers: Partial<RecipeRead> = {
  minimum_fields: [],
  nutrition_state: 'none',
  per_100_g: undefined,
  per_portion: undefined,
}

/** Imports `first`, then has the page answer something else. */
const withPage = async (
  next: RecipeRead | Exclude<ReadRecipeResult, { kind: 'found' }>,
  { first = recipe(), ...deps }: Partial<RecipesServiceDeps> & { first?: RecipeRead } = {},
) => {
  const user = getTestUser()
  let page: ReadRecipeResult = { kind: 'found', recipe: first }
  let now = IMPORTED
  const service = createRecipesService({ foods, now: () => now, readRecipe: async () => page, ...deps })
  const refresh = async (extra: { nutrients?: { calories: number } } = {}) => {
    const result = await service.import(user, { ...extra, refresh: true, url: first.url })
    if (result.kind !== 'found') throw new Error(result.kind)
    return result.food_item_id
  }
  const id = await refresh()
  page = 'kind' in next ? next : { kind: 'found', recipe: next }
  now = LATER
  const preview = async (url = first.url): Promise<RecipePreview> => {
    const result = await service.preview(user, url)
    if (result.kind !== 'found') throw new Error(result.kind)
    return result.preview
  }
  const units = async () =>
    Object.fromEntries(
      (await listPortionsForFoodItem(user, id)).map(({ base_equivalent, label_unit }) => [
        label_unit,
        base_equivalent,
      ]),
    )
  return { id, preview, refresh, service, units, user }
}

describe('a saved recipe and its page', () => {
  beforeAll(async () => {
    await startTestDb()
  }, 120_000)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('preview', () => {
    test('has the stored numbers of a recipe that is unchanged', async () => {
      const { id, preview } = await withPage(recipe({ title: 'Sun buns' }))
      const { ingredient_rows: _, ...shown } = recipe({ title: 'Sun buns' })
      expect(await preview()).toEqual({
        ...shown,
        food_item_id: id,
        saved: {
          changed: false,
          changed_fields: [],
          edited_by_hand: false,
          fetched_at: IMPORTED.toISOString(),
          food_item_id: id,
          minimum_fields: ['iodine'],
          name: 'Moon buns',
          nutrition_state: 'full',
          page_status: 'read',
          per_portion: { calories: 200, iodine: 2, protein: 4 },
          portion_weight_g: 50,
          servings: 20,
          servings_text: 'bullar',
        },
      })
    })

    test('says what changed beside the numbers of the page, and stores nothing', async () => {
      const { id, preview, user } = await withPage(changed())
      expect(await preview()).toMatchObject({
        per_portion: { calories: 250, fat: 9 },
        saved: {
          changed: true,
          changed_fields: ['calories', 'fat', 'protein'],
          edited_by_hand: false,
          per_portion: { calories: 200, protein: 4 },
        },
      })
      expect(await getFoodItemById(user, id)).toMatchObject({ calories: 200 })
    })

    test('tells that the food was edited by hand, also of a weight', async () => {
      const { id, preview, user } = await withPage(changed())
      await updateFoodItem(user, id, { default_unit: 'st', icon: '🥐', name: 'My buns' })
      expect((await preview()).saved).toMatchObject({ edited_by_hand: false, servings_text: 'st' })
      await getTestDbClient().query(
        'UPDATE food_item_portions SET base_equivalent = 0.01 WHERE label_unit = $1',
        ['g'],
      )
      expect((await preview()).saved).toMatchObject({ edited_by_hand: true, portion_weight_g: 100 })
      await getTestDbClient().query('UPDATE food_item_recipe_sources SET stored_numbers_hash = NULL')
      expect((await preview()).saved?.edited_by_hand).toBe(false)
    })

    test.each([
      ['no_recipe', 'gone'],
      ['missing', 'gone'],
      ['unreadable', 'unreadable'],
    ] as const)('answers what is stored when the page is %s', async (kind, page_status) => {
      const { id, preview } = await withPage({ kind })
      const numbers = {
        minimum_fields: ['iodine'],
        nutrition_state: 'full',
        per_portion: { calories: 200, iodine: 2, protein: 4 },
        portion_weight_g: 50,
        servings: 20,
        servings_text: 'bullar',
      }
      const expected = {
        ...numbers,
        food_item_id: id,
        format: 'byggvir',
        host: 'byggvir.example',
        image_url: 'https://byggvir.example/img/buns.jpg',
        ingredients: [],
        missing_ingredients: [],
        saved: {
          ...numbers,
          changed: false,
          changed_fields: [],
          edited_by_hand: false,
          fetched_at: IMPORTED.toISOString(),
          food_item_id: id,
          name: 'Moon buns',
          page_status,
        },
        title: 'Moon buns',
        url: URL_GIVEN,
      }
      expect(await preview()).toEqual(expected)
      for (const url of [
        'https://byggvir.example/r/moon-buns#top',
        'https://byggvir.example/r/moon-buns.json',
      ]) {
        expect(await preview(url)).toEqual(expected)
      }
      await expect(preview('https://byggvir.example/r/other')).rejects.toThrow(
        kind === 'missing' ? 'unreadable' : kind,
      )
    })

    test('a refused address and a used-up budget stay errors', async () => {
      const { service, user } = await withPage({ kind: 'not_allowed' })
      expect(await service.preview(user, URL_GIVEN)).toEqual({ kind: 'not_allowed' })
      const spent = createRecipesService({
        foods,
        budget: { take: () => false },
        readRecipe: async () => ({ kind: 'unreadable' }),
      })
      expect(await spent.preview(user, URL_GIVEN)).toEqual({ kind: 'rate_limited' })
    })

    test.each([
      ['no sign-in that works', 'needs_sign_in', 'needs_sign_in'],
      ['a collection no longer in the list', undefined, 'needs_sign_in'],
      ['a sign-in that finds it gone', 'missing', 'gone'],
      ['a sign-in that got no answer', 'failed', 'unreadable'],
    ] as const)('a private recipe with %s', async (_, signedIn, page_status) => {
      const { id, preview, service, user } = await withPage(
        { kind: 'missing' },
        { readSignedIn: async () => (signedIn ? { kind: signedIn } : null) },
      )
      await getTestDbClient().query('UPDATE food_item_recipe_sources SET needs_connection = true')
      expect((await preview()).saved).toMatchObject({ food_item_id: id, page_status })
      expect(await service.preview(user, 'https://byggvir.example/r/other')).toEqual({
        kind: signedIn === 'needs_sign_in' ? 'needs_sign_in' : 'unreadable',
      })
    })

    test.each([
      ['unreadable', 'unreadable'],
      ['missing', 'gone'],
      ['no_recipe', 'gone'],
    ] as const)('a public recipe goes by the public read (%s)', async (kind, page_status) => {
      for (const signedIn of ['needs_sign_in', 'missing', 'failed'] as const) {
        const { preview } = await withPage({ kind }, { readSignedIn: async () => ({ kind: signedIn }) })
        expect((await preview()).saved?.page_status).toBe(page_status)
      }
    })

    test("a page whose own numbers failed is unreadable, and its few are not taken for Byggvir's", async () => {
      const few = recipe({
        format: 'schema_org',
        nutrition_state: 'main_only',
        per_portion: { calories: 200 },
      })
      const { id, preview, service, user } = await withPage(few)
      expect((await preview()).saved).toMatchObject({ changed: false, page_status: 'unreadable' })
      expect(await service.import(user, { refresh: true, url: URL_GIVEN })).toEqual({ kind: 'unreadable' })
      expect(await service.import(user, { url: URL_GIVEN })).toEqual({ food_item_id: id, kind: 'found' })
      expect(await getFoodItemById(user, id)).toMatchObject({ iodine: 2, protein: 4 })
    })
  })

  test("takes the page's few numbers when Byggvir's own were read and have none", async () => {
    const few = recipe({
      format: 'schema_org',
      nutrition_state: 'main_only',
      per_portion: { calories: 210 },
    })
    const user = getTestUser()
    let page: ReadRecipeResult = { kind: 'found', recipe: recipe() }
    const service = createRecipesService({ foods, readRecipe: async () => page })
    await service.import(user, { url: URL_GIVEN })
    page = { byggvir_has_no_numbers: true, kind: 'found', recipe: few }
    expect(await service.preview(user, URL_GIVEN)).toMatchObject({
      preview: { saved: { changed: true, page_status: 'read' } },
    })
    const refreshed = await service.import(user, { refresh: true, url: URL_GIVEN })
    const id = refreshed.kind === 'found' ? refreshed.food_item_id : ''
    expect((await getFoodItemById(user, id))?.calories).toBe(210)
  })

  describe('refresh', () => {
    test("replaces the numbers and the source, and keeps the person's own", async () => {
      const { id, preview, refresh, units, user } = await withPage(changed())
      const plate = await insertFoodItemPortion(user, {
        base_equivalent: 3,
        food_item_id: id,
        label_unit: 'plate',
      })
      await updateFoodItem(user, id, {
        calories: 1,
        default_log_quantity: 2,
        default_portion_id: plate.id,
        icon: '🥐',
        name: 'My buns',
      })
      expect(await refresh()).toBe(id)
      const food = await getFoodItemById(user, id)
      expect(food).toMatchObject({
        calories: 250,
        default_log_quantity: 2,
        default_portion_id: plate.id,
        default_quantity: 1,
        default_unit: 'bullar',
        fat: 9,
        icon: '🥐',
        iodine: 2,
        name: 'My buns',
      })
      expect(food?.protein).toBeUndefined()
      expect(await units()).toEqual({ g: 0.01, plate: 3, recipe: 10 })
      expect(await getRecipeSourceByFoodItemId(user, id)).toMatchObject({
        fetched_at: LATER,
        image_url: 'https://byggvir.example/img/new.jpg',
        minimum_fields: ['calories'],
        servings_text: 'st',
      })
      expect((await preview()).saved).toMatchObject({
        changed: false,
        edited_by_hand: false,
        fetched_at: LATER.toISOString(),
        per_portion: { calories: 250, fat: 9, iodine: 2 },
      })
      expect(await listFoodItems(user)).toHaveLength(1)
    })

    test('leaves the food alone unless it is asked for', async () => {
      const { id, service, user } = await withPage(changed())
      const before = await getFoodItemById(user, id)
      for (const body of [{ url: URL_GIVEN }, { refresh: false, url: URL_GIVEN }]) {
        expect(await service.import(user, body)).toEqual({ food_item_id: id, kind: 'found' })
      }
      expect(await getFoodItemById(user, id)).toEqual(before)
    })

    test('leaves the meals already logged as they are', async () => {
      const { id, refresh, user } = await withPage(changed())
      const [grams] = await listPortionsForFoodItem(user, id)
      const logged = await addMeal(user, {
        food_items: [
          { food_item_id: id, name: 'Moon buns', quantity: 2, unit: 'bullar' },
          { food_item_id: id, food_item_portion_id: grams.id, name: 'Moon buns', portion_count: 100 },
        ],
        time: '2026-12-26T12:00:00Z',
      })
      const mealId = logged.data?.id ?? ''
      const rows = await getMealFoodItems(user, mealId)
      expect(rows.map(({ calories }) => calories)).toEqual([400, 400])
      expect(logged.data?.calories).toBe(800)

      await refresh()
      expect((await getFoodItemById(user, id))?.calories).toBe(250)
      expect(await getMealFoodItems(user, mealId)).toEqual(rows)
      expect((await getMeal(user, mealId)).data?.calories).toBe(800)
    })

    test('from per portion to per 100 g converts the units with the weight of a portion', async () => {
      const { id, refresh, units, user } = await withPage(recipe(per100g))
      const plate = await insertFoodItemPortion(user, {
        base_equivalent: 3,
        food_item_id: id,
        label_unit: 'plate',
      })
      await updateFoodItem(user, id, { default_log_quantity: 2 })
      await refresh()
      const food = await getFoodItemById(user, id)
      expect(food).toMatchObject({
        calories: 400,
        default_log_quantity: 2,
        default_quantity: 100,
        default_unit: 'g',
      })
      const bun = (await listPortionsForFoodItem(user, id)).find((p) => p.label_unit === 'bullar')
      expect(food?.default_portion_id).toBe(bun?.id)
      expect(await units()).toEqual({ bullar: 50, plate: 150, recipe: 1000 })

      await updateFoodItem(user, id, { default_log_quantity: 2, default_portion_id: plate.id })
      await refresh()
      expect(await getFoodItemById(user, id)).toMatchObject({
        default_log_quantity: 2,
        default_portion_id: plate.id,
      })
    })

    test.each([
      ['per portion to per 100 g', recipe(), recipe(per100g), 2, 'bullar', 400],
      ['per 100 g to per portion', recipe(per100g), recipe(), 150, 'g', 600],
    ])(
      'from %s, what was counted in the old base unit still is',
      async (_, first, next, quantity, unit, kcal) => {
        const { id, refresh, user } = await withPage(next, { first })
        const logged = await addMeal(user, {
          food_items: [{ food_item_id: id, name: 'Moon buns', quantity, unit }],
          time: '2026-12-26T12:00:00Z',
        })
        const mealId = logged.data?.id ?? ''
        const tray = await upsertFoodItem(user, { default_quantity: 1, default_unit: 'tray', name: 'Tray' })
        await setIngredients(user, tray.id, [{ ingredient_food_item_id: id, quantity, unit }])
        const caloriesNow = async () => ({
          composite: (await createFoodItemsService(getCentralDb()).getDetail(user, tray.id))
            ?.derived_nutrients,
          logged: (await getMealFoodItems(user, mealId)).map((row) => [row.quantity, row.unit, row.calories]),
        })
        const before = await caloriesNow()
        expect(before).toMatchObject({
          composite: { values: { calories: kcal } },
          logged: [[quantity, unit, kcal]],
        })

        await refresh()
        expect((await getFoodItemById(user, id))?.default_unit).not.toBe(unit)
        expect(await caloriesNow()).toEqual(before)
        expect(await resnapshotMealsForFoodItem(user, id)).toEqual({ meals_updated: 1, rows_updated: 1 })
        expect(await caloriesNow()).toEqual(before)
      },
    )

    test('a page that loses its servings and gets them back leaves no two units of one name', async () => {
      const pages = {
        fifty: recipe(),
        forty: recipe({ per_portion: { calories: 160, fat: 8 }, portion_weight_g: 40, servings: 25 }),
        none: recipe(per100g),
      }
      let page = pages.fifty
      const { id, refresh, units, user } = await withPage(pages.none, {
        readRecipe: async () => ({ kind: 'found', recipe: page }),
      })
      const { data: meal } = await addMeal(user, {
        food_items: [{ food_item_id: id, name: 'Moon buns', quantity: 3, unit: 'bullar' }],
        time: '2026-12-26T12:00:00Z',
      })
      await updateFoodItem(user, id, { default_log_quantity: 2 })
      const refreshTo = async (next: RecipeRead) => {
        page = next
        await refresh()
        await resnapshotMealsForFoodItem(user, id)
        const [{ calories, quantity, unit }] = await getMealFoodItems(user, meal?.id ?? '')
        return { logged: [quantity, unit, calories], units: await units() }
      }

      expect(await refreshTo(pages.none)).toEqual({
        logged: [3, 'bullar', 600],
        units: { bullar: 50, recipe: 1000 },
      })
      expect(await refreshTo(pages.fifty)).toEqual({
        logged: [3, 'bullar', 600],
        units: { g: 0.02, recipe: 20 },
      })
      expect(await getFoodItemById(user, id)).toMatchObject({
        default_log_quantity: 2,
        default_unit: 'bullar',
      })
      expect((await getFoodItemById(user, id))?.default_portion_id).toBeUndefined()

      await refreshTo(pages.none)
      expect(await refreshTo(pages.forty)).toEqual({
        logged: [3, 'bullar (50 g)', 600],
        units: { 'bullar (50 g)': 1.25, g: 0.025, recipe: 25 },
      })
      const renamed = (await listPortionsForFoodItem(user, id)).find((p) => p.base_equivalent === 1.25)
      expect(await getFoodItemById(user, id)).toMatchObject({
        default_log_quantity: 2,
        default_portion_id: renamed?.id,
      })
    })

    test('a portion that shares its name with the base unit is told apart when the base changes', async () => {
      const small = recipe({ per_portion: { calories: 160 }, portion_weight_g: 40, servings: 25 })
      const { id, refresh, units, user } = await withPage(recipe(per100g), { first: small })
      const big = await insertFoodItemPortion(user, {
        base_equivalent: 1.25,
        food_item_id: id,
        label_unit: 'bullar',
        sort_order: 5,
      })
      const { data: meal } = await addMeal(user, {
        food_items: [
          { food_item_id: id, name: 'Moon buns', quantity: 2, unit: 'bullar' },
          { food_item_id: id, food_item_portion_id: big.id, name: 'Moon buns', portion_count: 2 },
        ],
        time: '2026-12-26T12:00:00Z',
      })
      await refresh()
      await resnapshotMealsForFoodItem(user, id)

      expect(await units()).toEqual({ bullar: 40, 'bullar (50 g)': 50, recipe: 1000 })
      const logged = await getMealFoodItems(user, meal?.id ?? '')
      expect(logged.map(({ calories, quantity, unit }) => [quantity, unit, calories])).toEqual([
        [2, 'bullar', 320],
        [2, 'bullar (50 g)', 400],
      ])
    })

    test('what was counted in a unit of unknown size keeps its numbers', async () => {
      const typed = { calories: 90 }
      const { id, refresh, service, user } = await withPage(recipe(per100g), {
        first: recipe({ ...noNumbers, portion_weight_g: undefined }),
      })
      await updateFoodItem(user, id, typed)
      const logged = await addMeal(user, {
        food_items: [{ food_item_id: id, name: 'Moon buns', quantity: 2, unit: 'bullar' }],
        time: '2026-12-26T12:00:00Z',
      })
      expect(logged.data?.calories).toBe(180)
      await refresh()
      expect(await getFoodItemById(user, id)).toMatchObject({ calories: 400, default_unit: 'g' })
      expect((await resnapshotMealsForFoodItem(user, id)).rows_updated).toBe(0)
      expect((await getMeal(user, logged.data?.id ?? '')).data?.calories).toBe(180)
      expect((await service.preview(user, URL_GIVEN)).kind).toBe('found')
    })

    test('what was logged without a unit or an amount keeps its numbers too', async () => {
      const unsized = recipe({ ...noNumbers, portion_weight_g: undefined })
      const changes: [RecipeRead, RecipeRead, number][] = [
        [recipe(), recipe(per100g), 200],
        [recipe(per100g), recipe(), 400],
        [unsized, recipe(per100g), 90],
      ]
      for (const [first, next, kcal] of changes) {
        await cleanTestDb()
        const { id, refresh, user } = await withPage(next, { first })
        if (first === unsized) await updateFoodItem(user, id, { calories: 90 })
        const logged = await addMeal(user, {
          food_items: [{ food_item_id: id, name: 'Moon buns' }],
          time: '2026-12-26T12:00:00Z',
        })
        expect(logged.data?.calories).toBe(kcal)
        await refresh()
        await resnapshotMealsForFoodItem(user, id)
        expect((await getMeal(user, logged.data?.id ?? '')).data?.calories).toBe(kcal)
      }
    })

    test('a base edited to another measure becomes one portion, and what was logged in it follows', async () => {
      const { id, refresh, units, user } = await withPage(changed())
      await updateFoodItem(user, id, { calories: 450, default_quantity: 3, default_unit: 'dl' })
      const logged = await addMeal(user, {
        food_items: [{ food_item_id: id, name: 'Moon buns', quantity: 1.5, unit: 'dl' }],
        time: '2026-12-26T12:00:00Z',
      })
      expect(logged.data?.calories).toBe(225)
      await refresh()
      expect(await getFoodItemById(user, id)).toMatchObject({
        calories: 250,
        default_quantity: 1,
        default_unit: 'st',
      })
      expect(await units()).toEqual({ dl: 1 / 3, g: 0.01, recipe: 10 })
      await resnapshotMealsForFoodItem(user, id)
      expect((await getMeal(user, logged.data?.id ?? '')).data?.calories).toBe(125)
    })

    test('drops a unit whose size is not known in the new base, also as the default', async () => {
      const { id, refresh, units, user } = await withPage(recipe({ portion_weight_g: undefined }), {
        first: recipe(per100g),
      })
      const slice = await insertFoodItemPortion(user, {
        base_equivalent: 40,
        food_item_id: id,
        label_unit: 'slice',
      })
      await updateFoodItem(user, id, { default_log_quantity: 2, default_portion_id: slice.id })
      await refresh()
      const food = await getFoodItemById(user, id)
      expect(food).toMatchObject({ calories: 200, default_quantity: 1, default_unit: 'bullar' })
      expect(food?.default_portion_id).toBeUndefined()
      expect(food?.default_log_quantity).toBeUndefined()
      expect(await units()).toEqual({ recipe: 20 })
    })

    test('leaves a composite food, and offers it nothing', async () => {
      const { id, preview, refresh, user } = await withPage(changed())
      const flour = await upsertFoodItem(user, { calories: 350, default_quantity: 100, name: 'Flour' })
      await setIngredients(user, id, [{ ingredient_food_item_id: flour.id, quantity: 100, sort_order: 0 }])
      const before = await getFoodItemById(user, id)
      expect((await preview()).saved?.changed).toBe(false)
      expect(await refresh()).toBe(id)
      expect(await getFoodItemById(user, id)).toEqual(before)
      expect((await getRecipeSourceByFoodItemId(user, id))?.fetched_at).toEqual(IMPORTED)
    })

    test('a page without numbers leaves the food its own, or takes the typed ones', async () => {
      const { id, preview, refresh, user } = await withPage(recipe(noNumbers))
      expect(await preview()).toMatchObject({ nutrition_state: 'none', saved: { changed: true } })
      await refresh()
      expect(await getFoodItemById(user, id)).toMatchObject({ calories: 200, iodine: 2 })
      await refresh({ nutrients: { calories: 90 } })
      expect(await getFoodItemById(user, id)).toMatchObject({ calories: 90 })
      expect((await preview()).saved).toMatchObject({
        changed: false,
        edited_by_hand: false,
        nutrition_state: 'none',
        per_portion: { calories: 90 },
      })
      await refresh()
      expect(await getFoodItemById(user, id)).toMatchObject({ calories: 90 })
    })

    test('stores the address a renamed recipe has now, which is no change to offer', async () => {
      const url = 'https://byggvir.example/r/sun-buns'
      const { id, preview, refresh, user } = await withPage(recipe({ title: 'Sun buns', url }))
      expect((await preview()).saved).toMatchObject({ changed: false, food_item_id: id })
      await refresh()
      expect(await getRecipeSourceByFoodItemId(user, id)).toMatchObject({ url, url_key: url })
    })
  })

  describe('a page that moved, of a recipe without an id', () => {
    const noId = { site_recipe_id: undefined }
    const old = 'https://byggvir.example/r/moon-buns'
    const url = 'https://byggvir.example/recept/moon-buns'

    test('is known by its old address, until a refresh stores the new one', async () => {
      const { id, preview, refresh, user } = await withPage(changed({ ...noId, url }), {
        first: recipe(noId),
      })
      expect((await preview()).saved).toMatchObject({ changed: true, food_item_id: id })
      expect((await preview('https://byggvir.example/r/other')).saved).toBeUndefined()
      expect(await getRecipeSourceByFoodItemId(user, id)).toMatchObject({ url_key: old })

      expect(await refresh()).toBe(id)
      expect(await getRecipeSourceByFoodItemId(user, id)).toMatchObject({ url, url_key: url })
      expect((await preview(url)).saved).toMatchObject({ changed: false, food_item_id: id })
    })

    test('is another recipe when both have an id and they differ', async () => {
      const { id, preview, refresh } = await withPage(recipe({ site_recipe_id: 'other', url }))
      expect((await preview()).saved).toBeUndefined()
      expect(await refresh()).not.toBe(id)
    })
  })

  describe('another recipe at the address', () => {
    test('is new, and the old food keeps its address for credit', async () => {
      const other = recipe({ per_portion: { calories: 77 }, site_recipe_id: 'other', title: 'Soup' })
      const { id, preview, refresh, user } = await withPage(other)
      const read = await preview()
      expect(read.food_item_id).toBeUndefined()
      expect(read.saved).toBeUndefined()

      const newId = await refresh()
      expect(newId).not.toBe(id)
      expect(await getFoodItemById(user, id)).toMatchObject({ calories: 200, name: 'Moon buns' })
      expect(await getFoodItemById(user, newId)).toMatchObject({ calories: 77, name: 'Soup' })
      expect(await getRecipeSourceByFoodItemId(user, id)).toMatchObject({
        url: URL_GIVEN,
        url_key: `https://byggvir.example/r/moon-buns#replaced-${id}`,
      })
      expect((await preview()).saved?.food_item_id).toBe(newId)
    })

    test('the recipe with the id is the one, whatever food has the address', async () => {
      const moved = changed({ url: 'https://byggvir.example/r/soup' })
      const { id, refresh, user } = await withPage(moved)
      const soup = recipe({ site_recipe_id: 'soup', title: 'Soup', url: moved.url })
      const other = createRecipesService({ foods, readRecipe: async () => ({ kind: 'found', recipe: soup }) })
      const imported = await other.import(user, { url: soup.url })
      const soupId = imported.kind === 'found' ? imported.food_item_id : ''

      expect(await refresh()).toBe(id)
      expect(await getFoodItemById(user, id)).toMatchObject({ calories: 250 })
      expect(await getFoodItemById(user, soupId)).toMatchObject({ calories: 200, name: 'Soup' })
      expect(await getRecipeSourceByFoodItemId(user, id)).toMatchObject({
        url: moved.url,
        url_key: 'https://byggvir.example/r/moon-buns',
      })
    })
  })
})
