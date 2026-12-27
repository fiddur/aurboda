import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { insertRecipeSource } from './food-item-recipe-sources.ts'
import { upsertFoodItem } from './food-items.ts'
import {
  deleteRecipeSite,
  getRecipeSiteById,
  getRecipeSiteByOrigin,
  insertRecipeSite,
  listRecipeSites,
  listUnlistedRecipeHosts,
  type NewRecipeSite,
  updateRecipeSite,
} from './recipe-sites.ts'

const UNKNOWN_ID = '99999999-9999-4999-8999-999999999999'

const insertSite = async (host: string, overrides: Partial<NewRecipeSite> = {}) => {
  const site = await insertRecipeSite(getTestUser(), {
    host,
    kind: 'byggvir',
    name: host,
    origin: `https://${host}`,
    search_kind: 'byggvir',
    ...overrides,
  })
  if (!site) throw new Error(`${host} is already listed`)
  return site
}

const logRecipe = async (host: string, slug: string, fetchedAt: string) => {
  const food = await upsertFoodItem(getTestUser(), { name: `${slug} (${host})` })
  await insertRecipeSource(getTestUser(), {
    content_hash: 'hash',
    fetched_at: new Date(fetchedAt),
    food_item_id: food.id,
    format: 'byggvir',
    host,
    minimum_fields: [],
    nutrition_state: 'full',
    url: `https://${host}/r/${slug}`,
    url_key: `https://${host}/r/${slug}`,
  })
}

const listedHosts = async () => (await listRecipeSites(getTestUser())).map(({ host }) => host)

describe('recipe_sites integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, 120_000)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('insert places the site last, and it is found by id and origin', async () => {
    const first = await insertSite('b.example')
    const second = await insertSite('a.example', { kind: 'site', name: 'A', search_kind: null })
    expect(first.sort_order).toBe(0)
    expect(second).toEqual({
      created_at: expect.any(Date),
      host: 'a.example',
      id: expect.any(String),
      kind: 'site',
      name: 'A',
      origin: 'https://a.example',
      search_kind: null,
      sort_order: 1,
    })
    expect(await listRecipeSites(getTestUser())).toEqual([first, second])
    expect(await getRecipeSiteById(getTestUser(), second.id)).toEqual(second)
    expect(await getRecipeSiteByOrigin(getTestUser(), 'https://a.example')).toEqual(second)
    expect(await getRecipeSiteById(getTestUser(), UNKNOWN_ID)).toBeNull()
    expect(await getRecipeSiteByOrigin(getTestUser(), 'https://c.example')).toBeNull()
  })

  test('an origin is listed once', async () => {
    const site = await insertSite('a.example')
    expect(await insertRecipeSite(getTestUser(), { ...site, name: 'Again' })).toBeNull()
    expect(await listRecipeSites(getTestUser())).toEqual([site])
  })

  test('update changes the given fields, and the order follows', async () => {
    const a = await insertSite('a.example')
    await insertSite('b.example')
    expect(await updateRecipeSite(getTestUser(), a.id, { name: 'Buns' })).toEqual({ ...a, name: 'Buns' })
    expect(await updateRecipeSite(getTestUser(), a.id, { sort_order: 5 })).toEqual({
      ...a,
      name: 'Buns',
      sort_order: 5,
    })
    expect(await listedHosts()).toEqual(['b.example', 'a.example'])
    await updateRecipeSite(getTestUser(), a.id, { sort_order: 1 })
    expect(await listedHosts()).toEqual(['a.example', 'b.example'])
    expect(await updateRecipeSite(getTestUser(), UNKNOWN_ID, { name: 'Buns' })).toBeNull()
  })

  test('delete tells whether there was a site', async () => {
    const { id } = await insertSite('a.example')
    expect(await deleteRecipeSite(getTestUser(), id)).toBe(true)
    expect(await deleteRecipeSite(getTestUser(), id)).toBe(false)
    expect(await listedHosts()).toEqual([])
  })

  test('the hosts recipes came from that are not listed, the latest first', async () => {
    await logRecipe('listed.example', 'buns', '2026-12-25T12:00:00Z')
    await logRecipe('old.example', 'buns', '2026-12-01T12:00:00Z')
    await logRecipe('new.example:8443', 'buns', '2026-12-02T12:00:00Z')
    await logRecipe('new.example:8443', 'soup', '2026-12-24T12:00:00Z')
    await insertSite('listed.example')
    await logRecipe('www.bare.example', 'pie', '2026-12-25T12:00:00Z')
    await insertSite('bare.example')
    await logRecipe('full.example', 'pie', '2026-12-25T12:00:00Z')
    await insertSite('www.full.example')
    expect(await listUnlistedRecipeHosts(getTestUser())).toEqual([
      { host: 'new.example:8443', last_fetched_at: new Date('2026-12-24T12:00:00Z'), recipe_count: 2 },
      { host: 'old.example', last_fetched_at: new Date('2026-12-01T12:00:00Z'), recipe_count: 1 },
    ])
  })
})
