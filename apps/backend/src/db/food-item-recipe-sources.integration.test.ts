import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  findRecipeSource,
  getMinimumFieldsByFoodItemIds,
  getRecipeSourceByFoodItemId,
  insertRecipeSource,
  type RecipeSourceRow,
} from './food-item-recipe-sources.ts'
import { deleteFoodItem, mergeFoodItems, upsertFoodItem } from './food-items.ts'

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
      minimum_fields: ['iodine', 'fat'],
      servings_text: 'st',
      site_recipe_id: 'a',
      source_updated_at: new Date('2026-12-20T10:00:00.500Z'),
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
      minimum_fields: ['iodine', 'fat'],
      nutrition_state: 'full',
      servings_text: 'st',
      site_recipe_id: 'a',
      source_updated_at: new Date('2026-12-20T10:00:00.500Z'),
      url: 'https://byggvir.example/buns?key=k',
      url_key: 'https://byggvir.example/buns',
    })
  })

  test('get is null for a food item without a source', async () => {
    const food = await upsertFoodItem(getTestUser(), { name: 'Apple' })
    expect(await getRecipeSourceByFoodItemId(getTestUser(), food.id)).toBeNull()
  })

  test('minimum fields by food item, without the foods that have none', async () => {
    const user = getTestUser()
    const buns = await insertFor('buns', { minimum_fields: ['iodine', 'fat'] })
    const soup = await insertFor('soup')
    const stew = await insertFor('stew', { minimum_fields: ['iron'] })
    const apple = await upsertFoodItem(user, { name: 'Apple' })
    expect(
      await getMinimumFieldsByFoodItemIds(user, [buns.food_item_id, soup.food_item_id, apple.id]),
    ).toEqual(new Map([[buns.food_item_id, ['iodine', 'fat']]]))
    expect(await getMinimumFieldsByFoodItemIds(user, [stew.food_item_id])).toEqual(
      new Map([[stew.food_item_id, ['iron']]]),
    )
    expect(await getMinimumFieldsByFoodItemIds(user, [])).toEqual(new Map())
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
})
