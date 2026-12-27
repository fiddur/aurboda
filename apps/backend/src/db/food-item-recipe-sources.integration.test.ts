import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
  cleanTestDb,
  createTestDatabase,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../test/db-test-helper.ts'
import { _setDbForUser } from './connection.ts'
import { setIngredients } from './food-item-ingredients.ts'
import {
  findRecipeSource,
  getFoodItemIdsByRecipeUrlKeys,
  getRecipeMinimumsByFoodItemIds,
  getRecipeSourceByFoodItemId,
  insertRecipeSource,
  listRecentRecipeRows,
  type RecipeSourceRow,
  retireRecipeUrlKey,
  updateRecipeSource,
} from './food-item-recipe-sources.ts'
import { deleteFoodItem, mergeFoodItems, updateFoodItem, upsertFoodItem } from './food-items.ts'
import { setMealFoodItems } from './meal-food-items.ts'
import { insertMeal } from './meals.ts'
import { createRolePool } from './pool.ts'

const insertFor = async (name: string, overrides: Partial<RecipeSourceRow> = {}) => {
  const user = getTestUser()
  const food = await upsertFoodItem(user, { name })
  return insertRecipeSource(user, {
    content_hash: 'hash',
    fetched_at: new Date('2026-12-26T12:00:00Z'),
    food_item_id: food.id,
    format: 'byggvir',
    host: 'byggvir.example',
    minimum_fields: [],
    nutrition_state: 'full',
    url: `https://byggvir.example/${name}`,
    url_key: `https://byggvir.example/${name}`,
    ...overrides,
  })
}

describe('food_item_recipe_sources integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, 120_000)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('insert + get round-trips every field', async () => {
    const row = await insertFor('buns', {
      image_url: 'https://byggvir.example/buns.jpg',
      ingredient_lines: 7,
      minimum_fields: ['iodine', 'fat'],
      needs_connection: true,
      servings_text: 'st',
      site_recipe_id: 'a',
      source_updated_at: new Date('2026-12-20T10:00:00.500Z'),
      stored_numbers_hash: 'numbers',
      url: 'https://byggvir.example/buns?key=k',
    })
    expect(await getRecipeSourceByFoodItemId(getTestUser(), row.food_item_id)).toEqual(row)
    expect(row).toEqual({
      content_hash: 'hash',
      fetched_at: new Date('2026-12-26T12:00:00Z'),
      food_item_id: row.food_item_id,
      format: 'byggvir',
      host: 'byggvir.example',
      image_url: 'https://byggvir.example/buns.jpg',
      ingredient_lines: 7,
      minimum_fields: ['iodine', 'fat'],
      needs_connection: true,
      nutrition_state: 'full',
      servings_text: 'st',
      site_recipe_id: 'a',
      source_updated_at: new Date('2026-12-20T10:00:00.500Z'),
      stored_numbers_hash: 'numbers',
      url: 'https://byggvir.example/buns?key=k',
      url_key: 'https://byggvir.example/buns',
    })
  })

  test('get is null for a food item without a source', async () => {
    expect(await insertFor('soup')).toMatchObject({ needs_connection: false })
    const food = await upsertFoodItem(getTestUser(), { name: 'Apple' })
    expect(await getRecipeSourceByFoodItemId(getTestUser(), food.id)).toBeNull()
  })

  test('minimum fields by food item, without the foods that have none', async () => {
    const user = getTestUser()
    const buns = await insertFor('buns', { minimum_fields: ['iodine', 'fat'] })
    const soup = await insertFor('soup')
    const stew = await insertFor('stew', { ingredient_lines: 4 })
    const apple = await upsertFoodItem(user, { name: 'Apple' })
    expect(
      await getRecipeMinimumsByFoodItemIds(user, [buns.food_item_id, soup.food_item_id, apple.id]),
    ).toEqual(new Map([[buns.food_item_id, { minimum_fields: ['iodine', 'fat'] }]]))
    expect(await getRecipeMinimumsByFoodItemIds(user, [stew.food_item_id])).toEqual(
      new Map([[stew.food_item_id, { ingredient_lines: 4, minimum_fields: [] }]]),
    )
    expect(await getRecipeMinimumsByFoodItemIds(user, [])).toEqual(new Map())
  })

  test('food items by the addresses they were imported from', async () => {
    const user = getTestUser()
    const buns = await insertFor('buns', { url: 'https://byggvir.example/buns?key=k' })
    await insertFor('soup')
    expect(
      await getFoodItemIdsByRecipeUrlKeys(user, [
        'https://byggvir.example/buns',
        'https://byggvir.example/unknown',
      ]),
    ).toEqual(new Map([['https://byggvir.example/buns', buns.food_item_id]]))
    expect(await getFoodItemIdsByRecipeUrlKeys(user, [])).toEqual(new Map())
  })

  test('find matches the id at the site before the address', async () => {
    const user = getTestUser()
    const byId = await insertFor('buns', { site_recipe_id: 'a' })
    const byUrl = await insertFor('soup')
    const host = 'byggvir.example'
    const find = (site_recipe_id: string | undefined, url_key: string, at = host) =>
      findRecipeSource(user, { host: at, site_recipe_id, url_key })
    expect((await find('a', byUrl.url_key))?.food_item_id).toBe(byId.food_item_id)
    expect((await find('other', byUrl.url_key))?.food_item_id).toBe(byUrl.food_item_id)
    expect((await find(undefined, byUrl.url_key))?.food_item_id).toBe(byUrl.food_item_id)
    expect(await find('a', 'https://elsewhere.example/', 'elsewhere.example')).toBeNull()
    expect(await find(undefined, 'https://byggvir.example/unknown')).toBeNull()
  })

  test('update replaces every field, also with nothing', async () => {
    const user = getTestUser()
    const row = await insertFor('buns', {
      image_url: 'https://byggvir.example/buns.jpg',
      servings_text: 'st',
      site_recipe_id: 'a',
      stored_numbers_hash: 'numbers',
    })
    const next: RecipeSourceRow = {
      content_hash: 'other',
      fetched_at: new Date('2026-12-27T12:00:00Z'),
      food_item_id: row.food_item_id,
      format: 'schema_org',
      host: 'sun.example',
      minimum_fields: ['fat'],
      needs_connection: true,
      nutrition_state: 'main_only',
      url: 'https://sun.example/sun-buns?key=k',
      url_key: 'https://sun.example/sun-buns',
    }
    const updated = await updateRecipeSource(user, next)
    expect(updated).toMatchObject(next)
    expect(updated).toMatchObject({
      image_url: undefined,
      servings_text: undefined,
      site_recipe_id: undefined,
      stored_numbers_hash: undefined,
    })
    expect(await getRecipeSourceByFoodItemId(user, row.food_item_id)).toEqual(updated)
    const unknown = { ...next, food_item_id: '11111111-1111-4111-8111-111111111111' }
    expect(await updateRecipeSource(user, unknown)).toBeNull()
  })

  test('update keeps the old address key when another recipe has the new one', async () => {
    const user = getTestUser()
    const buns = await insertFor('buns')
    const soup = await insertFor('soup')
    const updated = await updateRecipeSource(user, { ...buns, url: soup.url, url_key: soup.url_key })
    expect(updated).toMatchObject({ url: soup.url, url_key: buns.url_key })
    expect(await getRecipeSourceByFoodItemId(user, soup.food_item_id)).toEqual(soup)
  })

  test('a retired address is free for another recipe', async () => {
    const user = getTestUser()
    const old = await insertFor('buns')
    const soup = await insertFor('soup')
    await retireRecipeUrlKey(user, old.food_item_id)
    const next = await insertFor('new buns', { url: old.url, url_key: old.url_key })
    const find = { host: old.host, site_recipe_id: undefined, url_key: old.url_key }
    expect((await findRecipeSource(user, find))?.food_item_id).toBe(next.food_item_id)
    expect(await getRecipeSourceByFoodItemId(user, old.food_item_id)).toEqual({
      ...old,
      url_key: `${old.url_key}#replaced-${old.food_item_id}`,
    })
    expect(await getRecipeSourceByFoodItemId(user, soup.food_item_id)).toEqual(soup)
  })

  test('one row per address and per id at a site', async () => {
    await insertFor('buns', { site_recipe_id: 'a' })
    await expect(insertFor('soup', { url_key: 'https://byggvir.example/buns' })).rejects.toThrow(/url_key/)
    await expect(insertFor('stew', { site_recipe_id: 'a' })).rejects.toThrow(/site_id/)
    await expect(insertFor('pie', { host: 'other.example', site_recipe_id: 'a' })).resolves.toBeDefined()
  })

  test('goes with its food item, on delete and on merge', async () => {
    const user = getTestUser()
    const deleted = await insertFor('buns')
    await deleteFoodItem(user, deleted.food_item_id)
    expect(await getRecipeSourceByFoodItemId(user, deleted.food_item_id)).toBeNull()

    const merged = await insertFor('soup')
    const target = await upsertFoodItem(user, { name: 'Broth' })
    await mergeFoodItems(user, merged.food_item_id, target.id)
    expect(await getRecipeSourceByFoodItemId(user, merged.food_item_id)).toBeNull()
    expect(await getRecipeSourceByFoodItemId(user, target.id)).toBeNull()
  })

  describe('recent recipes', () => {
    const logAt = async (foodItemId: string, time: string) => {
      const user = getTestUser()
      const meal = await insertMeal(user, { time: new Date(time) })
      await setMealFoodItems(user, meal.id, [{ food_item_id: foodItemId, quantity: 1, unit: 'st' }])
    }
    const names = async (limit = 10) => (await listRecentRecipeRows(getTestUser(), limit)).map((r) => r.name)

    test('the latest used first, one never logged by when it was read, up to the limit', async () => {
      const often = await insertFor('often', { fetched_at: new Date('2026-12-01T12:00:00Z') })
      await insertFor('unused', { fetched_at: new Date('2026-12-20T12:00:00Z') })
      const old = await insertFor('old', { fetched_at: new Date('2026-12-25T12:00:00Z') })
      const apple = await upsertFoodItem(getTestUser(), { name: 'apple' })
      await logAt(often.food_item_id, '2026-12-24T12:00:00Z')
      await logAt(often.food_item_id, '2026-12-10T12:00:00Z')
      await logAt(old.food_item_id, '2026-12-05T12:00:00Z')
      await logAt(apple.id, '2026-12-26T12:00:00Z')

      expect(await names()).toEqual(['often', 'unused', 'old'])
      expect(await names(2)).toEqual(['often', 'unused'])
      const [first, second] = await listRecentRecipeRows(getTestUser(), 2)
      expect(first.last_used_at).toEqual(new Date('2026-12-24T12:00:00Z'))
      expect(second.last_used_at).toBeUndefined()
    })

    test("has the food's name, unit and energy as they are now", async () => {
      const row = await insertFor('buns', {
        image_url: 'https://byggvir.example/buns.jpg',
        minimum_fields: ['calories'],
        nutrition_state: 'at_least',
      })
      await updateFoodItem(getTestUser(), row.food_item_id, {
        calories: 90,
        default_quantity: 1,
        default_unit: 'st',
        name: 'Moon buns',
      })
      expect(await listRecentRecipeRows(getTestUser(), 5)).toEqual([
        {
          calories: 90,
          default_quantity: 1,
          default_unit: 'st',
          fetched_at: row.fetched_at,
          food_item_id: row.food_item_id,
          host: 'byggvir.example',
          image_url: 'https://byggvir.example/buns.jpg',
          is_composite: false,
          last_used_at: undefined,
          minimum_fields: ['calories'],
          name: 'Moon buns',
          nutrition_state: 'at_least',
          url: 'https://byggvir.example/buns',
        },
      ])
    })

    test('says whether it is a composite', async () => {
      const user = getTestUser()
      const { food_item_id } = await insertFor('buns', { ingredient_lines: 2, nutrition_state: 'matched' })
      const flour = await upsertFoodItem(user, { name: 'Flour' })
      await setIngredients(user, food_item_id, [{ ingredient_food_item_id: flour.id, quantity: 1 }])
      expect(await listRecentRecipeRows(user, 5)).toMatchObject([{ is_composite: true }])
    })

    test("another user's recipes are not returned", async () => {
      const other = await createTestDatabase()
      const pool = createRolePool({ connectionString: other.uri, max: 1 })
      _setDbForUser('other', pool)
      try {
        await insertFor('buns')
        expect(await listRecentRecipeRows('other', 5)).toEqual([])
        expect(await names()).toEqual(['buns'])
      } finally {
        await pool.end()
        await other.drop()
      }
    })
  })
})
