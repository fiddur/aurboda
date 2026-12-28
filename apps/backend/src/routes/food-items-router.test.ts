import type { RecentRecipe, RecipeIngredientLine } from '@aurboda/api-spec'

import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { FoodItemEntity } from '../db/types.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { SharedFoodItemEntity } from '../services/central-food-items.ts'
import type { BarcodeLookupResult } from '../services/imports/openfoodfacts.ts'
import type { RecipesService } from '../services/recipes/index.ts'

import { createFoodItemsRouter, resolveEffectiveDefaultQuantity } from './food-items-router.ts'

// The route imports from the barrel `../db/index.ts`; the food-items service
// imports directly from `../db/food-items.ts`. Both have to be mocked, and the
// `getFoodItemById` mocks in both paths must be kept in sync (the test helper
// `setSelf()` does that).
vi.mock('../db/index.ts', () => ({
  clearIngredients: vi.fn(),
  deleteFoodItem: vi.fn(),
  deleteFoodItemPortion: vi.fn().mockResolvedValue(true),
  FOOD_ITEM_USED_AS_INGREDIENT_ERROR:
    'Cannot delete: this food item is used as an ingredient in one or more recipes.',
  findCompositeParentsOfIngredient: vi.fn().mockResolvedValue([]),
  getFoodItemById: vi.fn(),
  getFoodItemPortionById: vi.fn().mockResolvedValue(null),
  getFoodItemSensitivities: vi.fn().mockResolvedValue([]),
  getFoodItemSensitivityNamesBatch: vi.fn().mockResolvedValue(new Map()),
  insertFoodItemPortion: vi.fn(),
  listFoodItems: vi.fn(),
  listPortionsForFoodItem: vi.fn().mockResolvedValue([]),
  setFoodItemReference: vi.fn(),
  setFoodItemSensitivities: vi.fn(),
  setIngredients: vi.fn(),
  updateFoodItem: vi.fn(),
  updateFoodItemPortion: vi.fn(),
  upsertFoodItem: vi.fn(),
}))

const FOOD_ID = '11111111-1111-4111-8111-111111111111'
const FLAG_ID = '33333333-3333-4333-8333-333333333333'

vi.mock('../db/food-item-ingredients.ts', () => ({
  findCompositeParentsOfIngredient: vi.fn().mockResolvedValue([]),
  getIngredients: vi.fn().mockResolvedValue([]),
}))

vi.mock('../db/sensitivities.ts', () => ({
  getFoodItemSensitivities: vi.fn().mockResolvedValue([]),
  getFoodItemSensitivityNamesBatch: vi.fn().mockResolvedValue(new Map()),
  setFoodItemSensitivities: vi.fn(),
}))

vi.mock('../db/food-item-recipe-sources.ts', () => ({
  findRecipeSource: vi.fn().mockResolvedValue(null),
  getRecipeMinimumsByFoodItemIds: vi.fn().mockResolvedValue(new Map()),
  getRecipeSourceByFoodItemId: vi.fn().mockResolvedValue(null),
  insertRecipeSource: vi.fn(),
  listRecentRecipeRows: vi.fn().mockResolvedValue([]),
}))

vi.mock('../db/food-item-portions.ts', () => ({
  deleteFoodItemPortion: vi.fn().mockResolvedValue(true),
  getFoodItemPortionById: vi.fn().mockResolvedValue(null),
  insertFoodItemPortion: vi.fn(),
  listPortionsForFoodItem: vi.fn().mockResolvedValue([]),
  updateFoodItemPortion: vi.fn(),
}))

vi.mock('../db/food-items.ts', () => ({
  findOrCreateFoodItem: vi.fn(),
  getFoodItemById: vi.fn(),
  getFoodItemByName: vi.fn(),
  mergeFoodItems: vi.fn(),
  searchFoodItems: vi.fn(),
  setFoodItemReference: vi.fn(),
  updateFoodItem: vi.fn(),
  upsertFoodItem: vi.fn(),
}))

vi.mock('../services/meals.ts', () => ({
  resnapshotMealsForFoodItem: vi.fn(),
}))

vi.mock('../db/shared-food-item-overrides.ts', () => ({
  clearSharedFoodItemOverride: vi.fn().mockResolvedValue(true),
  getSharedFoodItemOverride: vi.fn().mockResolvedValue(null),
  getSharedFoodItemOverridesByIds: vi.fn().mockResolvedValue(new Map()),
  setSharedFoodItemOverride: vi.fn(),
}))

const dbBarrel = await import('../db/index.ts')
const dbFoodItems = await import('../db/food-items.ts')
const dbIngredients = await import('../db/food-item-ingredients.ts')
const dbPortions = await import('../db/food-item-portions.ts')
const dbRecipeSources = await import('../db/food-item-recipe-sources.ts')

/** Set the mock return for both barrel and direct getFoodItemById lookups. */
const setUserFoodItem = (impl: typeof dbFoodItems.getFoodItemById) => {
  vi.mocked(dbBarrel.getFoodItemById).mockImplementation(impl)
  vi.mocked(dbFoodItems.getFoodItemById).mockImplementation(impl)
}

const userItem = (id: string, overrides: Partial<FoodItemEntity> = {}): FoodItemEntity =>
  ({
    created_at: new Date(),
    id,
    name: id,
    name_lower: id.toLowerCase(),
    source: 'manual',
    updated_at: new Date(),
    ...overrides,
  }) as unknown as FoodItemEntity

const sharedItem = (id: string, overrides: Partial<SharedFoodItemEntity> = {}): SharedFoodItemEntity =>
  ({
    created_at: new Date(),
    id,
    name: id,
    name_lower: id.toLowerCase(),
    source: 'livsmedelsverket',
    source_id: '1',
    updated_at: new Date(),
    ...overrides,
  }) as unknown as SharedFoodItemEntity

const fakeCentral = (): CentralDb =>
  ({
    getSharedFoodItemById: vi.fn().mockResolvedValue(null),
    getSharedFoodItemByName: vi.fn().mockResolvedValue(null),
    listSharedFoodItems: vi.fn().mockResolvedValue([]),
    searchSharedFoodItems: vi.fn().mockResolvedValue([]),
    upsertSharedFoodItem: vi.fn(),
  }) as unknown as CentralDb

const buildApp = (
  centralDb: CentralDb,
  lookupBarcode?: (barcode: string) => Promise<BarcodeLookupResult>,
  recipes?: RecipesService,
) => {
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use(
    '/food-items',
    createFoodItemsRouter(auth, centralDb, lookupBarcode, recipes) as unknown as express.RequestHandler,
  )
  return app
}

describe('PUT /food-items/:id/reference', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('404 when self item is not found in user or central DB', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(null)
    const res = await supertest(buildApp(central))
      .put('/food-items/11111111-1111-4111-8111-111111111111/reference')
      .send({ reference_food_item_id: '22222222-2222-4222-8222-222222222222' })
    expect(res.status).toBe(404)
    expect(res.body.error).toMatch(/not found/i)
  })

  test('403 when self resolves to a central shared library row', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(sharedItem('shared-1'))
    const res = await supertest(buildApp(central))
      .put('/food-items/11111111-1111-4111-8111-111111111111/reference')
      .send({ reference_food_item_id: '22222222-2222-4222-8222-222222222222' })
    expect(res.status).toBe(403)
    expect(res.body.error).toMatch(/shared library/i)
  })

  test('400 on self-reference', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    setUserFoodItem(async (_u, fid) => (fid === id ? userItem(id) : null))
    const res = await supertest(buildApp(fakeCentral()))
      .put(`/food-items/${id}/reference`)
      .send({ reference_food_item_id: id })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/cannot reference itself/i)
  })

  test('400 when self item is composite', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    setUserFoodItem(async (_u, fid) => (fid === id ? userItem(id, { is_composite: true }) : null))
    const res = await supertest(buildApp(fakeCentral()))
      .put(`/food-items/${id}/reference`)
      .send({ reference_food_item_id: '22222222-2222-4222-8222-222222222222' })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/composite/i)
  })

  test('400 when reference target does not exist', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const refId = '22222222-2222-4222-8222-222222222222'
    setUserFoodItem(async (_u, fid) => (fid === id ? userItem(id) : null))
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(null)
    const res = await supertest(buildApp(central))
      .put(`/food-items/${id}/reference`)
      .send({ reference_food_item_id: refId })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/reference food item not found/i)
  })

  test('400 when reference target is itself a composite', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const refId = '22222222-2222-4222-8222-222222222222'
    setUserFoodItem(async (_u, fid) => {
      if (fid === id) return userItem(id)
      if (fid === refId) return userItem(refId, { is_composite: true })
      return null
    })
    const res = await supertest(buildApp(fakeCentral()))
      .put(`/food-items/${id}/reference`)
      .send({ reference_food_item_id: refId })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/composite recipe/i)
  })

  test('200 sets reference and returns enriched detail', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const refId = '22222222-2222-4222-8222-222222222222'
    const self = userItem(id, { reference_food_item_id: refId })
    const ref = sharedItem(refId, { name: 'Ref' })
    setUserFoodItem(async (_u, fid) => (fid === id ? self : null))
    vi.mocked(dbBarrel.setFoodItemReference).mockResolvedValue(self)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(ref)

    const res = await supertest(buildApp(central))
      .put(`/food-items/${id}/reference`)
      .send({ reference_food_item_id: refId })
    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.data.reference?.food.id).toBe(refId)
    expect(dbBarrel.setFoodItemReference).toHaveBeenCalledWith('tester', id, refId)
  })

  test('400 on validation: malformed body (non-uuid)', async () => {
    const res = await supertest(buildApp(fakeCentral()))
      .put('/food-items/11111111-1111-4111-8111-111111111111/reference')
      .send({ reference_food_item_id: 'not-a-uuid' })
    expect(res.status).toBe(400)
  })
})

describe('DELETE /food-items/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('200 when deleted', async () => {
    vi.mocked(dbBarrel.deleteFoodItem).mockResolvedValue('deleted')
    const res = await supertest(buildApp(fakeCentral())).delete(`/food-items/${FOOD_ID}`)
    expect(res.status).toBe(200)
  })

  test('409 with a clear message when the item is used as an ingredient', async () => {
    vi.mocked(dbBarrel.deleteFoodItem).mockResolvedValue('used_as_ingredient')
    const res = await supertest(buildApp(fakeCentral())).delete(`/food-items/${FOOD_ID}`)
    expect(res.status).toBe(409)
    expect(res.body).toEqual({
      error: 'Cannot delete: this food item is used as an ingredient in one or more recipes.',
      success: false,
    })
  })

  test('404 when not found, 403 for a shared library item', async () => {
    vi.mocked(dbBarrel.deleteFoodItem).mockResolvedValue('not_found')
    expect((await supertest(buildApp(fakeCentral())).delete(`/food-items/${FOOD_ID}`)).status).toBe(404)

    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(sharedItem('s1'))
    expect((await supertest(buildApp(central)).delete(`/food-items/${FOOD_ID}`)).status).toBe(403)
  })
})

describe('DELETE /food-items/:id/reference', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('404 when self item is not found', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(null)
    const res = await supertest(buildApp(central)).delete(
      '/food-items/11111111-1111-4111-8111-111111111111/reference',
    )
    expect(res.status).toBe(404)
  })

  test('403 when self is a shared library item', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(sharedItem('s1'))
    const res = await supertest(buildApp(central)).delete(
      '/food-items/11111111-1111-4111-8111-111111111111/reference',
    )
    expect(res.status).toBe(403)
  })

  test('200 clears the pointer', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const self = userItem(id)
    setUserFoodItem(async (_u, fid) => (fid === id ? self : null))
    vi.mocked(dbBarrel.setFoodItemReference).mockResolvedValue(self)
    const res = await supertest(buildApp(fakeCentral())).delete(`/food-items/${id}/reference`)
    expect(res.status).toBe(200)
    expect(dbBarrel.setFoodItemReference).toHaveBeenCalledWith('tester', id, null)
  })
})

describe('POST /food-items/:id/resnapshot-meals', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('200 returns the meals/rows updated counts', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const meals = await import('../services/meals.ts')
    vi.mocked(meals.resnapshotMealsForFoodItem).mockResolvedValue({ meals_updated: 3, rows_updated: 5 })

    const res = await supertest(buildApp(fakeCentral())).post(`/food-items/${id}/resnapshot-meals`)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({ meals_updated: 3, rows_updated: 5 })
    expect(meals.resnapshotMealsForFoodItem).toHaveBeenCalledWith('tester', id)
  })

  test('404 when the service throws "Food item not found"', async () => {
    const meals = await import('../services/meals.ts')
    vi.mocked(meals.resnapshotMealsForFoodItem).mockRejectedValue(new Error('Food item not found'))

    const res = await supertest(buildApp(fakeCentral())).post(
      '/food-items/11111111-1111-4111-8111-111111111111/resnapshot-meals',
    )
    expect(res.status).toBe(404)
    expect(res.body.error).toMatch(/not found/i)
  })

  test('500 on unexpected service errors', async () => {
    const meals = await import('../services/meals.ts')
    vi.mocked(meals.resnapshotMealsForFoodItem).mockRejectedValue(new Error('boom'))

    const res = await supertest(buildApp(fakeCentral())).post(
      '/food-items/11111111-1111-4111-8111-111111111111/resnapshot-meals',
    )
    expect(res.status).toBe(500)
  })
})

describe('GET /food-items/:id — is_shared flag', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('per-user item → is_shared: false', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    setUserFoodItem(async (_u, fid) => (fid === id ? userItem(id) : null))
    const res = await supertest(buildApp(fakeCentral())).get(`/food-items/${id}`)
    expect(res.status).toBe(200)
    expect(res.body.data.is_shared).toBe(false)
  })

  test('central library item → is_shared: true (so the UI knows to use the override endpoint)', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(sharedItem(id))
    const res = await supertest(buildApp(central)).get(`/food-items/${id}`)
    expect(res.status).toBe(200)
    expect(res.body.data.is_shared).toBe(true)
  })
})

describe('PATCH /food-items/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns the full detail (not just the entity) so the UI cache keeps ingredients on rename', async () => {
    const id = '11111111-1111-4111-8111-111111111111'
    const updated = userItem(id, { is_composite: true, name: 'Renamed Recipe' })
    setUserFoodItem(async (_u, fid) => (fid === id ? updated : null))
    vi.mocked(dbBarrel.updateFoodItem).mockResolvedValue(updated)
    // The composite branch of getDetail loads ingredients via getIngredients,
    // which we mock to return one row.
    const ingredientsModule = await import('../db/food-item-ingredients.ts')
    vi.mocked(ingredientsModule.getIngredients).mockResolvedValue([
      {
        created_at: new Date(),
        id: 'i1',
        ingredient_food_item_id: '22222222-2222-4222-8222-222222222222',
        parent_food_item_id: id,
        quantity: 50,
        sort_order: 0,
        unit: 'g',
        updated_at: new Date(),
      },
    ])

    const res = await supertest(buildApp(fakeCentral()))
      .patch(`/food-items/${id}`)
      .send({ name: 'Renamed Recipe' })

    expect(res.status).toBe(200)
    expect(res.body.data.name).toBe('Renamed Recipe')
    // Crucially: ingredients + derived_nutrients are present so the frontend
    // cache update doesn't strip them.
    expect(Array.isArray(res.body.data.ingredients)).toBe(true)
    expect(res.body.data.ingredients).toHaveLength(1)
    expect(res.body.data.derived_nutrients).toBeDefined()
  })
})

describe('PUT /food-items/:id/sensitivities', () => {
  beforeEach(() => vi.clearAllMocks())

  test('per-user food item — calls setFoodItemSensitivities and returns enriched detail', async () => {
    setUserFoodItem(async (_u, id) => (id === FOOD_ID ? userItem(FOOD_ID) : null))
    const res = await supertest(buildApp(fakeCentral()))
      .put(`/food-items/${FOOD_ID}/sensitivities`)
      .send({ sensitivity_flag_ids: [FLAG_ID] })
    expect(res.status).toBe(200)
    expect(dbBarrel.setFoodItemSensitivities).toHaveBeenCalledWith('tester', FOOD_ID, [FLAG_ID])
  })

  test('central library item — also accepted (soft pointer)', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(sharedItem('shared'))
    const res = await supertest(buildApp(central))
      .put(`/food-items/${FOOD_ID}/sensitivities`)
      .send({ sensitivity_flag_ids: [FLAG_ID] })
    expect(res.status).toBe(200)
    expect(dbBarrel.setFoodItemSensitivities).toHaveBeenCalledWith('tester', FOOD_ID, [FLAG_ID])
  })

  test('404 when food item exists in neither user nor central', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(null)
    const res = await supertest(buildApp(central))
      .put(`/food-items/${FOOD_ID}/sensitivities`)
      .send({ sensitivity_flag_ids: [FLAG_ID] })
    expect(res.status).toBe(404)
  })

  test('400 on PG foreign_key_violation (code 23503), not 500', async () => {
    setUserFoodItem(async (_u, id) => (id === FOOD_ID ? userItem(FOOD_ID) : null))
    vi.mocked(dbBarrel.setFoodItemSensitivities).mockRejectedValue(
      Object.assign(new Error('insert or update on table … violates foreign key'), { code: '23503' }),
    )
    const res = await supertest(buildApp(fakeCentral()))
      .put(`/food-items/${FOOD_ID}/sensitivities`)
      .send({ sensitivity_flag_ids: [FLAG_ID] })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'One or more of the sensitivity flags do not exist', success: false })
  })

  test('500 on unrelated db errors', async () => {
    setUserFoodItem(async (_u, id) => (id === FOOD_ID ? userItem(FOOD_ID) : null))
    vi.mocked(dbBarrel.setFoodItemSensitivities).mockRejectedValue(
      Object.assign(new Error('relation "x" does not exist'), { code: '42P01', severity: 'ERROR' }),
    )
    const res = await supertest(buildApp(fakeCentral()))
      .put(`/food-items/${FOOD_ID}/sensitivities`)
      .send({ sensitivity_flag_ids: [FLAG_ID] })
    expect(res.status).toBe(500)
    expect(res.body.error).toBe('Failed to set sensitivities')
  })
})

describe('PATCH /food-items/:id/portions/:portionId ownership guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const PORTION_ID = '44444444-4444-4444-8444-444444444444'
  const OTHER_FOOD_ID = '55555555-5555-4555-8555-555555555555'

  test('does NOT mutate when portion belongs to a different food', async () => {
    vi.mocked(dbBarrel.getFoodItemPortionById).mockResolvedValue({
      id: PORTION_ID,
      food_item_id: OTHER_FOOD_ID,
      label_unit: 'g',
      base_equivalent: 1,
      sort_order: 0,
      created_at: new Date(),
      updated_at: new Date(),
    })
    const res = await supertest(buildApp(fakeCentral()))
      .patch(`/food-items/${FOOD_ID}/portions/${PORTION_ID}`)
      .send({ base_equivalent: 999 })
    expect(res.status).toBe(404)
    expect(dbBarrel.updateFoodItemPortion).not.toHaveBeenCalled()
  })

  test('404 when portion does not exist', async () => {
    vi.mocked(dbBarrel.getFoodItemPortionById).mockResolvedValue(null)
    const res = await supertest(buildApp(fakeCentral()))
      .patch(`/food-items/${FOOD_ID}/portions/${PORTION_ID}`)
      .send({ base_equivalent: 2 })
    expect(res.status).toBe(404)
    expect(dbBarrel.updateFoodItemPortion).not.toHaveBeenCalled()
  })
})

describe('DELETE /food-items/:id/portions/:portionId ownership guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const PORTION_ID = '44444444-4444-4444-8444-444444444444'
  const OTHER_FOOD_ID = '55555555-5555-4555-8555-555555555555'

  test('does NOT delete when portion belongs to a different food', async () => {
    vi.mocked(dbBarrel.getFoodItemPortionById).mockResolvedValue({
      id: PORTION_ID,
      food_item_id: OTHER_FOOD_ID,
      label_unit: 'g',
      base_equivalent: 1,
      sort_order: 0,
      created_at: new Date(),
      updated_at: new Date(),
    })
    const res = await supertest(buildApp(fakeCentral())).delete(
      `/food-items/${FOOD_ID}/portions/${PORTION_ID}`,
    )
    expect(res.status).toBe(404)
    expect(dbBarrel.deleteFoodItemPortion).not.toHaveBeenCalled()
  })
})

describe('PUT /food-items/:id/override default_portion_id ownership guard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const PORTION_ID = '44444444-4444-4444-8444-444444444444'
  const OTHER_FOOD_ID = '55555555-5555-4555-8555-555555555555'

  test('400 when default_portion_id targets a different food', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(sharedItem(FOOD_ID))
    vi.mocked(dbBarrel.getFoodItemPortionById).mockResolvedValue({
      id: PORTION_ID,
      food_item_id: OTHER_FOOD_ID,
      label_unit: 'g',
      base_equivalent: 1,
      sort_order: 0,
      created_at: new Date(),
      updated_at: new Date(),
    })
    const res = await supertest(buildApp(central))
      .put(`/food-items/${FOOD_ID}/override`)
      .send({ default_portion_id: PORTION_ID })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/does not belong/i)
  })

  test('null default_portion_id skips the lookup and clears the override', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(sharedItem(FOOD_ID))
    const overrides = await import('../db/shared-food-item-overrides.ts')
    vi.mocked(overrides.setSharedFoodItemOverride).mockResolvedValue({
      shared_food_item_id: FOOD_ID,
      icon: null,
      icon_overridden: false,
      default_portion_id: null,
      default_log_quantity: null,
      created_at: new Date(),
      updated_at: new Date(),
    })
    const res = await supertest(buildApp(central))
      .put(`/food-items/${FOOD_ID}/override`)
      .send({ default_portion_id: null })
    expect(res.status).toBe(200)
    expect(dbBarrel.getFoodItemPortionById).not.toHaveBeenCalled()
  })
})

describe('PATCH /food-items/:id default_portion_id is stripped from generic update', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  // Schema-level guard: setting default_portion_id requires the dedicated
  // PUT /:id/default-portion endpoint (which enforces "portion belongs to
  // this food"). The generic PATCH must not accept it as a passthrough.
  test('default_portion_id in body is silently dropped — updateFoodItem receives a body without it', async () => {
    setUserFoodItem(async (_u, id) => (id === FOOD_ID ? userItem(FOOD_ID) : null))
    vi.mocked(dbBarrel.updateFoodItem).mockResolvedValue(userItem(FOOD_ID))
    await supertest(buildApp(fakeCentral()))
      .patch(`/food-items/${FOOD_ID}`)
      .send({ name: 'Renamed', default_portion_id: '99999999-9999-4999-8999-999999999999' })
    expect(dbBarrel.updateFoodItem).toHaveBeenCalledTimes(1)
    const callArg = vi.mocked(dbBarrel.updateFoodItem).mock.calls[0][2] as Record<string, unknown>
    expect(callArg.default_portion_id).toBeUndefined()
    expect(callArg.name).toBe('Renamed')
  })
})

describe('resolveEffectiveDefaultQuantity', () => {
  test('uses default_log_quantity when set (regardless of unit)', () => {
    expect(resolveEffectiveDefaultQuantity('portion-1', 2, 100)).toBe(2)
    expect(resolveEffectiveDefaultQuantity(undefined, 58, 100)).toBe(58)
  })

  test('base unit (no default portion) falls back to the base default_quantity', () => {
    expect(resolveEffectiveDefaultQuantity(undefined, undefined, 100)).toBe(100)
  })

  test('non-base default unit with no default_log_quantity defaults to 1 of that unit, not the base quantity', () => {
    // Regression: previously fell back to default_quantity (100), prefilling
    // e.g. "100 glas" instead of "1 glas" for a 100 g base with a glas default.
    expect(resolveEffectiveDefaultQuantity('portion-glas', undefined, 100)).toBe(1)
  })

  test('absent everywhere → undefined (no prefill hint)', () => {
    expect(resolveEffectiveDefaultQuantity(undefined, undefined, undefined)).toBeUndefined()
  })
})

describe('POST /food-items/:id/duplicate', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('404 when the source resolves nowhere', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(null)
    const res = await supertest(buildApp(central)).post(
      '/food-items/11111111-1111-4111-8111-111111111111/duplicate',
    )
    expect(res.status).toBe(404)
    expect(res.body.error).toMatch(/not found/i)
  })

  test('200 creates a "(copy)" manual item and returns its detail', async () => {
    const sourceId = '11111111-1111-4111-8111-111111111111'
    const copyId = '22222222-2222-4222-8222-222222222222'
    const source = userItem(sourceId, {
      calories: 52,
      default_quantity: 100,
      default_unit: 'g',
      name: 'Apple',
    })
    const copy = userItem(copyId, {
      calories: 52,
      default_quantity: 100,
      default_unit: 'g',
      name: 'Apple (copy)',
      source: 'manual',
    })
    setUserFoodItem(async (_u, fid) => {
      if (fid === sourceId) return source
      if (fid === copyId) return copy
      return null
    })
    // Name is available; the upsert returns the freshly created copy row.
    vi.mocked(dbFoodItems.getFoodItemByName).mockResolvedValue(null)
    vi.mocked(dbFoodItems.upsertFoodItem).mockResolvedValue(copy)

    const res = await supertest(buildApp(fakeCentral())).post(`/food-items/${sourceId}/duplicate`)

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.data.name).toBe('Apple (copy)')
    expect(res.body.data.source).toBe('manual')
    expect(dbFoodItems.upsertFoodItem).toHaveBeenCalledWith(
      'tester',
      expect.objectContaining({ calories: 52, name: 'Apple (copy)', source: 'manual' }),
    )
  })
})

describe('PUT /food-items/:id/ingredients — portions', () => {
  const PARENT = '11111111-1111-4111-8111-111111111111'
  const INGREDIENT = '22222222-2222-4222-8222-222222222222'
  const PORTION = '33333333-3333-4333-8333-333333333333'

  const portionRow = (foodItemId: string) => ({
    base_equivalent: 35,
    created_at: new Date(),
    food_item_id: foodItemId,
    id: PORTION,
    label_unit: 'brödkaka',
    sort_order: 0,
    updated_at: new Date(),
  })

  beforeEach(() => {
    vi.clearAllMocks()
    // wouldCreateCycle walks the ingredient graph — no existing ingredients.
    vi.mocked(dbIngredients.getIngredients).mockResolvedValue([])
    setUserFoodItem(async (_u, id) => (id === PARENT ? userItem(PARENT, { is_composite: true }) : null))
  })

  test('400 when the portion does not belong to the ingredient food', async () => {
    // Portion belongs to some OTHER food, not INGREDIENT.
    vi.mocked(dbPortions.getFoodItemPortionById).mockResolvedValue(
      portionRow('99999999-9999-4999-8999-999999999999'),
    )
    const res = await supertest(buildApp(fakeCentral()))
      .put(`/food-items/${PARENT}/ingredients`)
      .send({
        ingredients: [
          { ingredient_food_item_id: INGREDIENT, food_item_portion_id: PORTION, portion_count: 2 },
        ],
      })
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/does not belong/i)
    expect(dbBarrel.setIngredients).not.toHaveBeenCalled()
  })

  test('500 with a generic message when looking the portion up fails, logging the error', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const dbError = Object.assign(new Error('relation "food_item_portions" does not exist'), {
      code: '42P01',
      severity: 'ERROR',
    })
    vi.mocked(dbPortions.getFoodItemPortionById).mockRejectedValueOnce(dbError)

    const res = await supertest(buildApp(fakeCentral()))
      .put(`/food-items/${PARENT}/ingredients`)
      .send({
        ingredients: [
          { ingredient_food_item_id: INGREDIENT, food_item_portion_id: PORTION, portion_count: 2 },
        ],
      })

    expect(res.status).toBe(500)
    expect(res.body).toEqual({ error: 'Internal server error', success: false })
    expect(log.mock.calls).toEqual([['PUT /food-items/:id/ingredients failed:', dbError]])
    expect(dbBarrel.setIngredients).not.toHaveBeenCalled()
    log.mockRestore()
  })

  test('200 persists the portion ingredient with display columns filled from the portion', async () => {
    vi.mocked(dbPortions.getFoodItemPortionById).mockResolvedValue(portionRow(INGREDIENT))
    const res = await supertest(buildApp(fakeCentral()))
      .put(`/food-items/${PARENT}/ingredients`)
      .send({
        ingredients: [
          { ingredient_food_item_id: INGREDIENT, food_item_portion_id: PORTION, portion_count: 2 },
        ],
      })
    expect(res.status).toBe(200)
    expect(dbBarrel.setIngredients).toHaveBeenCalledWith('tester', PARENT, [
      expect.objectContaining({
        food_item_portion_id: PORTION,
        ingredient_food_item_id: INGREDIENT,
        portion_count: 2,
        quantity: 2,
        unit: 'brödkaka',
      }),
    ])
  })
})

describe('POST /food-items/by-barcode', () => {
  const OFF_ID = '44444444-4444-4444-8444-444444444444'

  beforeEach(() => {
    vi.clearAllMocks()
    setUserFoodItem(async () => null)
  })

  test('returns the shared item as a food item detail', async () => {
    const central = fakeCentral()
    const item = sharedItem(OFF_ID, {
      calories: 539,
      default_log_quantity: 15,
      default_quantity: 100,
      default_unit: 'g',
      last_fetched_at: new Date(),
      name: 'Nutella (Ferrero)',
      nutrient_data_incomplete: false,
      source: 'openfoodfacts',
      source_id: '3017624010701',
    })
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(item)
    const lookup = vi.fn(async (): Promise<BarcodeLookupResult> => ({ item, kind: 'found' }))
    const res = await supertest(buildApp(central, lookup))
      .post('/food-items/by-barcode')
      .send({ barcode: '3017 6240 10701' })
    expect(res.status).toBe(200)
    expect(lookup).toHaveBeenCalledWith('3017 6240 10701')
    expect(res.body.data).toMatchObject({
      calories: 539,
      effective_default_quantity: 15,
      id: OFF_ID,
      is_shared: true,
      nutrient_data_incomplete: false,
      source: 'openfoodfacts',
      source_id: '3017624010701',
    })
    expect(res.body.data.last_fetched_at).toBeUndefined()
  })

  test('400 for anything but 8 to 14 digits, without a lookup', async () => {
    const lookup = vi.fn()
    for (const barcode of ['1234567', '123456789012345', '12345abc', '../../x']) {
      const res = await supertest(buildApp(fakeCentral(), lookup))
        .post('/food-items/by-barcode')
        .send({ barcode })
      expect(res.status).toBe(400)
    }
    expect(lookup).not.toHaveBeenCalled()
  })

  test('404 when Open Food Facts has no such product', async () => {
    const res = await supertest(buildApp(fakeCentral(), async () => ({ kind: 'not_found' })))
      .post('/food-items/by-barcode')
      .send({ barcode: '12345678' })
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'No product with this barcode at Open Food Facts', success: false })
  })

  test('502 when Open Food Facts cannot be reached and nothing is cached', async () => {
    const res = await supertest(buildApp(fakeCentral(), async () => ({ kind: 'upstream_error' })))
      .post('/food-items/by-barcode')
      .send({ barcode: '12345678' })
    expect(res.status).toBe(502)
    expect(res.body.error).toMatch(/could not be reached/i)
  })

  test('503 when too many lookups are in flight', async () => {
    const res = await supertest(buildApp(fakeCentral(), async () => ({ kind: 'busy' })))
      .post('/food-items/by-barcode')
      .send({ barcode: '12345678' })
    expect(res.status).toBe(503)
  })
})

const RECIPE_URL = 'https://byggvir.example/r/moon-buns?key=k'

const RECENT_RECIPE: RecentRecipe = {
  calories: 90,
  calories_is_minimum: true,
  default_quantity: 1,
  default_unit: 'st',
  fetched_at: '2026-12-26T12:00:00.000Z',
  food_item_id: '11111111-1111-4111-8111-111111111111',
  host: 'byggvir.example',
  name: 'Moon buns',
  nutrition_state: 'at_least',
  url: RECIPE_URL,
}

const RECIPE_LINE: RecipeIngredientLine = {
  adds_nothing: false,
  amount: 500,
  candidates: [
    {
      default_quantity: 100,
      default_unit: 'g',
      food_item_id: '22222222-2222-4222-8222-222222222222',
      name: 'Vetemjöl',
      nutrients: { calories: 350 },
      portions: [],
      remembered: true,
      source: 'manual',
      suggested: { quantity: 500, unit: 'g' },
    },
  ],
  line: '500 g flour',
  name: 'flour',
  unit: 'g',
}

const fakeRecipes = (overrides: Partial<RecipesService> = {}): RecipesService => ({
  import: vi.fn<RecipesService['import']>(async () => ({
    food_item_id: FOOD_ID,
    kind: 'found',
  })),
  ingredients: vi.fn<RecipesService['ingredients']>(async () => ({
    ingredients: { lines: [RECIPE_LINE], servings: 4, title: 'Moon buns' },
    kind: 'found',
  })),
  preview: vi.fn<RecipesService['preview']>(async () => ({
    kind: 'found',
    preview: {
      format: 'byggvir',
      host: 'byggvir.example',
      ingredients: ['500 g flour'],
      minimum_fields: ['iodine'],
      missing_ingredients: [],
      nutrition_state: 'full',
      per_portion: { calories: 200, iodine: 2 },
      title: 'Moon buns',
      url: RECIPE_URL,
    },
  })),
  recent: vi.fn<RecipesService['recent']>(async () => [RECENT_RECIPE]),
  ...overrides,
})

describe('GET /food-items/recent-recipes', () => {
  test('answers the recipes, five unless told otherwise', async () => {
    const recipes = fakeRecipes()
    const app = buildApp(fakeCentral(), undefined, recipes)
    const res = await supertest(app).get('/food-items/recent-recipes')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: [RECENT_RECIPE], success: true })
    expect(recipes.recent).toHaveBeenLastCalledWith('tester', 5)
    await supertest(app).get('/food-items/recent-recipes?limit=20')
    expect(recipes.recent).toHaveBeenLastCalledWith('tester', 20)
  })

  test('400 for a limit out of range', async () => {
    const recipes = fakeRecipes()
    for (const limit of ['0', '21', 'x']) {
      const res = await supertest(buildApp(fakeCentral(), undefined, recipes)).get(
        `/food-items/recent-recipes?limit=${limit}`,
      )
      expect(res.status).toBe(400)
    }
    expect(recipes.recent).not.toHaveBeenCalled()
  })
})

describe('POST /food-items/recipe-preview', () => {
  test('answers the recipe', async () => {
    const recipes = fakeRecipes()
    const res = await supertest(buildApp(fakeCentral(), undefined, recipes))
      .post('/food-items/recipe-preview')
      .send({ url: ` ${RECIPE_URL} ` })
    expect(res.status).toBe(200)
    expect(recipes.preview).toHaveBeenCalledWith('tester', RECIPE_URL)
    expect(res.body).toMatchObject({
      data: { minimum_fields: ['iodine'], nutrition_state: 'full', per_portion: { calories: 200 } },
      success: true,
    })
  })

  test('400 without an address, or with one over 2000 characters', async () => {
    const recipes = fakeRecipes()
    for (const body of [{}, { url: '' }, { url: `https://a.example/${'x'.repeat(2000)}` }]) {
      const res = await supertest(buildApp(fakeCentral(), undefined, recipes))
        .post('/food-items/recipe-preview')
        .send(body)
      expect(res.status).toBe(400)
    }
    expect(recipes.preview).not.toHaveBeenCalled()
  })

  test.each([
    ['not_allowed', 400, 'Only public https addresses can be read'],
    ['unreadable', 502, 'The page could not be read'],
    ['no_recipe', 422, 'No recipe was found on the page'],
    ['rate_limited', 429, 'Too many recipes read at once. Try again in a minute.'],
  ] as const)('%s is a %i, for the preview, the ingredients and the import', async (kind, status, error) => {
    const refuse = async () => ({ kind })
    const recipes = fakeRecipes({ import: refuse, ingredients: refuse, preview: refuse })
    for (const path of ['recipe-preview', 'recipe-ingredients', 'from-recipe']) {
      const res = await supertest(buildApp(fakeCentral(), undefined, recipes))
        .post(`/food-items/${path}`)
        .send({ url: RECIPE_URL })
      expect(res.status).toBe(status)
      expect(res.body).toEqual({ error, success: false })
    }
  })
})

describe('POST /food-items/recipe-ingredients', () => {
  test('answers the lines with their candidates', async () => {
    const recipes = fakeRecipes()
    const res = await supertest(buildApp(fakeCentral(), undefined, recipes))
      .post('/food-items/recipe-ingredients')
      .send({ url: ` ${RECIPE_URL} ` })
    expect(res.status).toBe(200)
    expect(recipes.ingredients).toHaveBeenCalledWith('tester', RECIPE_URL)
    expect(res.body).toEqual({
      data: { lines: [RECIPE_LINE], servings: 4, title: 'Moon buns' },
      success: true,
    })
  })

  test('400 without an address', async () => {
    const recipes = fakeRecipes()
    const res = await supertest(buildApp(fakeCentral(), undefined, recipes))
      .post('/food-items/recipe-ingredients')
      .send({})
    expect(res.status).toBe(400)
    expect(recipes.ingredients).not.toHaveBeenCalled()
  })
})

describe('POST /food-items/from-recipe', () => {
  const ingredient = { food_item_id: FOOD_ID, line: '500 g flour', quantity: 500, unit: 'g' }

  test('takes the ingredients, and says which food cannot be used', async () => {
    const error = '"Vetemjöl" cannot be used for "500 g flour": g cannot be converted to st'
    const recipes = fakeRecipes({ import: vi.fn(async () => ({ error, kind: 'bad_ingredients' as const })) })
    const body = { ingredients: [ingredient], url: RECIPE_URL }
    const res = await supertest(buildApp(fakeCentral(), undefined, recipes))
      .post('/food-items/from-recipe')
      .send(body)
    expect(recipes.import).toHaveBeenCalledWith('tester', { ...body, refresh: false })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error, success: false })
  })

  test.each([
    ['no ingredient', []],
    ['one without a line', [{ ...ingredient, line: ' ' }]],
    ['one without an amount', [{ food_item_id: FOOD_ID, line: 'salt' }]],
    ['a portion without a count', [{ food_item_id: FOOD_ID, food_item_portion_id: FOOD_ID, line: 'salt' }]],
    ['more than a hundred', Array.from({ length: 101 }, () => ingredient)],
  ])('400 for %s', async (_, ingredients) => {
    const recipes = fakeRecipes()
    const res = await supertest(buildApp(fakeCentral(), undefined, recipes))
      .post('/food-items/from-recipe')
      .send({ ingredients, url: RECIPE_URL })
    expect(res.status).toBe(400)
    expect(recipes.import).not.toHaveBeenCalled()
  })

  test('answers the food item with where it came from', async () => {
    setUserFoodItem(async (_user, id) => userItem(id, { iodine: 2, name: 'Moon buns', source: 'recipe' }))
    vi.mocked(dbRecipeSources.getRecipeSourceByFoodItemId).mockResolvedValueOnce({
      content_hash: 'hash',
      fetched_at: new Date('2026-12-26T12:00:00Z'),
      food_item_id: FOOD_ID,
      format: 'byggvir',
      host: 'byggvir.example',
      minimum_fields: ['iodine', 'zinc'],
      needs_connection: false,
      nutrition_state: 'full',
      url: RECIPE_URL,
      url_key: 'https://byggvir.example/r/moon-buns',
    })
    const recipes = fakeRecipes()
    const body = { name: 'My buns', nutrients: { calories: 90 }, url: RECIPE_URL }
    const res = await supertest(buildApp(fakeCentral(), undefined, recipes))
      .post('/food-items/from-recipe')
      .send(body)
    expect(res.status).toBe(200)
    expect(recipes.import).toHaveBeenCalledWith('tester', { ...body, refresh: false })
    expect(res.body.data).toMatchObject({
      id: FOOD_ID,
      is_shared: false,
      minimum_fields: ['iodine'],
      source: 'recipe',
    })
    expect(res.body.data.recipe_source).toEqual({
      fetched_at: '2026-12-26T12:00:00.000Z',
      format: 'byggvir',
      host: 'byggvir.example',
      minimum_fields: ['iodine', 'zinc'],
      nutrition_state: 'full',
      url: RECIPE_URL,
    })
  })
})
