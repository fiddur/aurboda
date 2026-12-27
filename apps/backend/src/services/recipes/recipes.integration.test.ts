import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type { CentralDb } from '../central-db.ts'
import type { SignedInRead } from './read-signed-in.ts'
import type { ReadRecipeResult } from './read.ts'
import type { RecipeRead } from './types.ts'

import { listPortionsForFoodItem } from '../../db/food-item-portions.ts'
import { getRecipeSourceByFoodItemId } from '../../db/food-item-recipe-sources.ts'
import { deleteFoodItem, getFoodItemById, listFoodItems, upsertFoodItem } from '../../db/food-items.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { createFoodItemsService, duplicateFoodItem } from '../food-items.ts'
import { createUserBudget } from './budget.ts'
import { recipeFoods } from './foods.ts'
import { createRecipesService } from './index.ts'

const URL_GIVEN = 'https://byggvir.example/r/moon-buns?key=s3cret'
const NOW = new Date('2026-12-26T12:00:00Z')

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
  per_100_g: { calories: 400, iodine: 4 },
  per_portion: { calories: 200, iodine: 2 },
  portion_weight_g: 50,
  servings: 20,
  servings_text: 'bullar',
  site_recipe_id: 'abc123',
  source_updated_at: '2026-12-20T10:00:00.500Z',
  title: 'Moon buns',
  total_weight_g: 1000,
  url: URL_GIVEN,
  ...overrides,
})

const serviceFor = (result: RecipeRead | Exclude<ReadRecipeResult, { kind: 'found' }>) => {
  const readRecipe = vi.fn(
    async (): Promise<ReadRecipeResult> => ('kind' in result ? result : { kind: 'found', recipe: result }),
  )
  return { readRecipe, service: createRecipesService({ foods, now: () => NOW, readRecipe }) }
}

const signedInServiceFor = (
  unsigned: Exclude<ReadRecipeResult, { kind: 'found' }>,
  read: SignedInRead | null,
) => {
  const readSignedIn = vi.fn(async () => read)
  const service = createRecipesService({
    foods,
    now: () => NOW,
    readRecipe: async () => unsigned,
    readSignedIn,
  })
  return { readSignedIn, service }
}

const importedId = async (service: ReturnType<typeof createRecipesService>, name?: string) => {
  const result = await service.import(getTestUser(), { name, url: URL_GIVEN })
  if (result.kind !== 'found') throw new Error(result.kind)
  return result.food_item_id
}

describe('recipes service', () => {
  beforeAll(async () => {
    await startTestDb()
  }, 120_000)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('import creates the food item, its portions and its source', async () => {
    const user = getTestUser()
    const { service } = serviceFor(recipe())
    const result = await service.import(user, { url: URL_GIVEN })
    expect(result).toMatchObject({ kind: 'found' })
    const id = result.kind === 'found' ? result.food_item_id : ''

    const detail = await createFoodItemsService(noCentral).getDetail(user, id)
    expect(detail?.item).toMatchObject({
      calories: 200,
      default_quantity: 1,
      default_unit: 'bullar',
      iodine: 2,
      name: 'Moon buns',
      source: 'recipe',
    })
    expect(detail?.item.source_id).toBeUndefined()
    expect(detail?.item.protein).toBeUndefined()
    expect(detail?.portions?.map(({ base_equivalent, label_unit }) => [label_unit, base_equivalent])).toEqual(
      [
        ['g', 0.02],
        ['recipe', 20],
      ],
    )
    expect(detail?.recipe_source).toEqual({
      fetched_at: NOW.toISOString(),
      format: 'byggvir',
      host: 'byggvir.example',
      image_url: 'https://byggvir.example/img/buns.jpg',
      minimum_fields: ['iodine'],
      nutrition_state: 'full',
      servings_text: 'bullar',
      site_recipe_id: 'abc123',
      source_updated_at: '2026-12-20T10:00:00.500Z',
      url: URL_GIVEN,
    })
  })

  test('importing again returns the same food item, untouched, also after a rename at the site', async () => {
    const user = getTestUser()
    const id = await importedId(serviceFor(recipe()).service)
    const renamed = recipe({
      per_portion: { calories: 999 },
      title: 'Sun buns',
      url: 'https://byggvir.example/r/sun-buns',
    })
    expect(await serviceFor(renamed).service.import(user, { url: renamed.url })).toEqual({
      food_item_id: id,
      kind: 'found',
    })
    expect(await getFoodItemById(user, id)).toMatchObject({ calories: 200, name: 'Moon buns' })
    expect(await listPortionsForFoodItem(user, id)).toHaveLength(2)
  })

  test('what only the sign-in at the site can read is imported as such', async () => {
    const user = getTestUser()
    const open = serviceFor(recipe())
    const openId = await importedId(open.service)
    expect(await getRecipeSourceByFoodItemId(user, openId)).toMatchObject({ needs_connection: false })

    const secret = recipe({
      site_recipe_id: 'secret',
      title: 'Secret buns',
      url: 'https://byggvir.example/r/secret-buns',
    })
    const { readSignedIn, service } = signedInServiceFor(
      { kind: 'unreadable' },
      { kind: 'found', recipe: secret },
    )
    const { ingredient_rows: _, ...shown } = secret
    expect(await service.preview(user, secret.url)).toEqual({ kind: 'found', preview: shown })
    const id = await importedId(service)
    expect(readSignedIn).toHaveBeenLastCalledWith(user, URL_GIVEN)
    expect(await getRecipeSourceByFoodItemId(user, id)).toMatchObject({ needs_connection: true })
  })

  test('the sign-in is not used for what is read without it, nor for an address that is not allowed', async () => {
    const user = getTestUser()
    const refused = signedInServiceFor({ kind: 'not_allowed' }, { kind: 'found', recipe: recipe() })
    expect(await refused.service.preview(user, URL_GIVEN)).toEqual({ kind: 'not_allowed' })
    expect(refused.readSignedIn).not.toHaveBeenCalled()
    const nothing = signedInServiceFor({ kind: 'unreadable' }, null)
    expect(await nothing.service.preview(user, URL_GIVEN)).toEqual({ kind: 'unreadable' })
    const signedOut = signedInServiceFor({ kind: 'unreadable' }, { kind: 'needs_sign_in' })
    expect(await signedOut.service.preview(user, URL_GIVEN)).toEqual({ kind: 'needs_sign_in' })
    expect(await signedOut.service.import(user, { url: URL_GIVEN })).toEqual({ kind: 'needs_sign_in' })
    const otherPage = signedInServiceFor({ kind: 'no_recipe' }, { kind: 'needs_sign_in' })
    expect(await otherPage.service.preview(user, URL_GIVEN)).toEqual({ kind: 'no_recipe' })

    const readSignedIn = vi.fn(async () => ({ kind: 'found' as const, recipe: recipe() }))
    const budget = createUserBudget({ limit: 1, now: () => NOW.getTime(), windowMs: 60_000 })
    const service = createRecipesService({
      foods,
      budget,
      readRecipe: async () => ({ kind: 'unreadable' }),
      readSignedIn,
    })
    expect(await service.preview(user, URL_GIVEN)).toMatchObject({ kind: 'found' })
    expect(await service.preview(user, URL_GIVEN)).toEqual({ kind: 'rate_limited' })
    expect(readSignedIn).toHaveBeenCalledTimes(1)
  })

  test('without an id, the address without its key and fragment recognises the recipe', async () => {
    const page = recipe({ format: 'schema_org', site_recipe_id: undefined })
    const id = await importedId(serviceFor(page).service)
    const again = recipe({ ...page, url: 'https://byggvir.example/r/moon-buns#method' })
    expect(await importedId(serviceFor(again).service)).toBe(id)
  })

  test('two imports at once create one food item', async () => {
    const { service } = serviceFor(recipe())
    const [a, b] = await Promise.all([importedId(service), importedId(service)])
    expect(a).toBe(b)
    expect(await listPortionsForFoodItem(getTestUser(), a)).toHaveLength(2)
  })

  test('never overwrites a food item that has the name', async () => {
    const user = getTestUser()
    const own = await upsertFoodItem(user, { calories: 1, name: 'moon BUNS' })
    const ids = [
      await importedId(serviceFor(recipe()).service),
      await importedId(serviceFor(recipe({ site_recipe_id: 'b', url: 'https://byggvir.example/b' })).service),
      await importedId(serviceFor(recipe({ site_recipe_id: 'c', url: 'https://byggvir.example/c' })).service),
    ]
    const names = await Promise.all(ids.map(async (id) => (await getFoodItemById(user, id))?.name))
    expect(names).toEqual([
      'Moon buns (byggvir.example)',
      'Moon buns (byggvir.example) 2',
      'Moon buns (byggvir.example) 3',
    ])
    expect(await getFoodItemById(user, own.id)).toMatchObject({ calories: 1, name: 'moon BUNS' })
  })

  test('keeps a long name within the column when the site is added', async () => {
    const title = 'x'.repeat(255)
    await upsertFoodItem(getTestUser(), { name: title })
    const id = await importedId(serviceFor(recipe({ title })).service)
    const item = await getFoodItemById(getTestUser(), id)
    expect(item?.name).toHaveLength(255)
    expect(item?.name.endsWith('x (byggvir.example)')).toBe(true)
  })

  test('takes the name given', async () => {
    const id = await importedId(serviceFor(recipe()).service, 'My buns')
    expect((await getFoodItemById(getTestUser(), id))?.name).toBe('My buns')
  })

  test('stores per 100 g when the recipe does not say how many it makes', async () => {
    const user = getTestUser()
    const id = await importedId(
      serviceFor(
        recipe({
          per_portion: undefined,
          portion_weight_g: undefined,
          servings: undefined,
          servings_text: undefined,
        }),
      ).service,
    )
    expect(await getFoodItemById(user, id)).toMatchObject({
      calories: 400,
      default_quantity: 100,
      default_unit: 'g',
    })
    expect(await listPortionsForFoodItem(user, id)).toMatchObject([
      { base_equivalent: 1000, label_unit: 'recipe' },
    ])
  })

  test('stores typed nutrients for a page without numbers', async () => {
    const user = getTestUser()
    const bare = recipe({
      minimum_fields: [],
      nutrition_state: 'none',
      per_100_g: undefined,
      per_portion: undefined,
    })
    const result = await serviceFor(bare).service.import(user, {
      nutrients: { calories: 90 },
      url: URL_GIVEN,
    })
    const id = result.kind === 'found' ? result.food_item_id : ''
    expect((await getFoodItemById(user, id))?.calories).toBe(90)
    expect((await getRecipeSourceByFoodItemId(user, id))?.nutrition_state).toBe('typed')
  })

  test('preview stores nothing, and names the food item once there is one', async () => {
    const user = getTestUser()
    const { service } = serviceFor(recipe())
    const before = await service.preview(user, URL_GIVEN)
    expect(before).toMatchObject({ kind: 'found', preview: { title: 'Moon buns' } })
    expect(before.kind === 'found' && before.preview.food_item_id).toBeUndefined()
    expect(await listFoodItems(user)).toEqual([])
    const id = await importedId(service)
    expect(await service.preview(user, URL_GIVEN)).toMatchObject({ preview: { food_item_id: id } })
  })

  test('a duplicate has no source, and a deleted food item can be imported again', async () => {
    const user = getTestUser()
    const { service } = serviceFor(recipe())
    const id = await importedId(service)
    const copy = await duplicateFoodItem(user, noCentral, id)
    expect(copy?.item.name).toBe('Moon buns (copy)')
    expect(copy?.recipe_source).toBeUndefined()
    expect(await deleteFoodItem(user, id)).toBe('deleted')
    expect(await importedId(service)).not.toBe(id)
  })

  test.each(['not_allowed', 'unreadable', 'no_recipe'] as const)('passes on %s', async (kind) => {
    const { service } = serviceFor({ kind })
    expect(await service.preview(getTestUser(), URL_GIVEN)).toEqual({ kind })
    expect(await service.import(getTestUser(), { url: URL_GIVEN })).toEqual({ kind })
  })

  test('preview and import share 30 reads a minute, per user', async () => {
    const { readRecipe, service } = serviceFor({ kind: 'not_allowed' })
    for (let n = 0; n < 15; n++) {
      await service.preview('a', URL_GIVEN)
      await service.import('a', { url: URL_GIVEN })
    }
    expect(await service.preview('a', URL_GIVEN)).toEqual({ kind: 'rate_limited' })
    expect(await service.import('a', { url: URL_GIVEN })).toEqual({ kind: 'rate_limited' })
    expect(readRecipe).toHaveBeenCalledTimes(30)
    expect(await service.preview('b', URL_GIVEN)).toEqual({ kind: 'not_allowed' })
  })
})
