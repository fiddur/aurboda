import type { RecentRecipe, RecipeIngredientLine } from '@aurboda/api-spec'

import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { FoodItemEntity } from '../db/types.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { SharedFoodItemEntity } from '../services/central-food-items.ts'
import type { BarcodeLookupResult } from '../services/imports/openfoodfacts.ts'
import type { RecipesService } from '../services/recipes/index.ts'
import type { McpServer } from './helpers.ts'

import { registerFoodItemTools } from './food-item-tools.ts'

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
  setIngredients: vi.fn(),
  updateFoodItem: vi.fn(),
  updateFoodItemPortion: vi.fn(),
  upsertFoodItem: vi.fn(),
}))

vi.mock('../db/food-items.ts', () => ({
  findOrCreateFoodItem: vi.fn(),
  getFoodItemById: vi.fn(),
  getFoodItemByName: vi.fn(),
  mergeFoodItems: vi.fn(),
  searchFoodItems: vi.fn(),
  updateFoodItem: vi.fn(),
  upsertFoodItem: vi.fn(),
}))

vi.mock('../db/food-item-ingredients.ts', () => ({
  findCompositeParentsOfIngredient: vi.fn().mockResolvedValue([]),
  getIngredients: vi.fn().mockResolvedValue([]),
}))

vi.mock('../db/sensitivities.ts', () => ({
  getFoodItemSensitivities: vi.fn().mockResolvedValue([]),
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
const dbOverrides = await import('../db/shared-food-item-overrides.ts')
const dbPortions = await import('../db/food-item-portions.ts')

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

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

/** Build a fake MCP server that captures registered tools by name so tests can invoke them directly. */
const buildFakeServer = (): { server: McpServer; tools: Map<string, ToolHandler> } => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  return { server, tools }
}

const callTool = async (handler: ToolHandler, params: Record<string, unknown>) => {
  const result = await handler(params)
  return result.content[0].text
}

describe('MCP add_food_item and update_food_item', () => {
  const id = '11111111-1111-4111-8111-111111111111'

  test('hand the nutrients to the database flat', async () => {
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'testuser', fakeCentral())
    setUserFoodItem(async () => userItem(id))
    vi.mocked(dbBarrel.updateFoodItem).mockResolvedValue(userItem(id))

    await callTool(tools.get('add_food_item')!, { name: 'Oats', nutrients: { calories: 370, protein: 13 } })
    expect(dbBarrel.upsertFoodItem).toHaveBeenLastCalledWith('testuser', {
      calories: 370,
      name: 'Oats',
      protein: 13,
    })

    await callTool(tools.get('update_food_item')!, { icon: null, id, nutrients: { fat: 7 } })
    expect(dbBarrel.updateFoodItem).toHaveBeenLastCalledWith('testuser', id, { fat: 7, icon: null })
  })
})

describe('MCP delete_food_item', () => {
  const id = '11111111-1111-4111-8111-111111111111'

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns the in-use message when the item is an ingredient', async () => {
    vi.mocked(dbBarrel.deleteFoodItem).mockResolvedValue('used_as_ingredient')
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())

    expect(await callTool(tools.get('delete_food_item')!, { id })).toMatch(/used as an ingredient/)
  })

  test('succeeds when deleted', async () => {
    vi.mocked(dbBarrel.deleteFoodItem).mockResolvedValue('deleted')
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())

    expect(JSON.parse(await callTool(tools.get('delete_food_item')!, { id }))).toEqual({ success: true })
  })
})

describe('MCP set_food_item_ingredients', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const params = {
    id,
    ingredients: [
      {
        food_item_portion_id: '33333333-3333-4333-8333-333333333333',
        ingredient_food_item_id: '22222222-2222-4222-8222-222222222222',
        portion_count: 2,
      },
    ],
  }

  beforeEach(() => {
    vi.clearAllMocks()
    setUserFoodItem(async (_u, fid) => (fid === id ? userItem(id) : null))
  })

  test('says which portion does not exist', async () => {
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())

    expect(await callTool(tools.get('set_food_item_ingredients')!, params)).toBe(
      'Portion not found: 33333333-3333-4333-8333-333333333333',
    )
  })

  test('does not blame the ingredients for a database error, and logs it', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const dbError = Object.assign(new Error('relation "food_item_portions" does not exist'), {
      code: '42P01',
      severity: 'ERROR',
    })
    vi.mocked(dbPortions.getFoodItemPortionById).mockRejectedValueOnce(dbError)
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())

    expect(await callTool(tools.get('set_food_item_ingredients')!, params)).toBe('Internal server error')
    expect(log.mock.calls).toEqual([['MCP tool set_food_item_ingredients failed:', dbError]])
    expect(dbBarrel.setIngredients).not.toHaveBeenCalled()
    log.mockRestore()
  })

  const run = async (tool: string, args: Record<string, unknown>) => {
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())
    return callTool(tools.get(tool)!, args)
  }

  test('clear_food_item_ingredients removes the ingredients and empties the nutrient values', async () => {
    expect(JSON.parse(await run('clear_food_item_ingredients', { id }))).toMatchObject({
      data: { item: { id } },
      success: true,
    })
    expect(dbBarrel.clearIngredients).toHaveBeenCalledWith('tester', id)
    expect(dbFoodItems.updateFoodItem).toHaveBeenCalledWith(
      'tester',
      id,
      expect.objectContaining({ calories: null, protein: null }),
    )
    expect(dbBarrel.setIngredients).not.toHaveBeenCalled()
  })

  test('an empty list keeps the nutrient values', async () => {
    expect(JSON.parse(await run('set_food_item_ingredients', { id, ingredients: [] })).success).toBe(true)
    expect(dbBarrel.setIngredients).toHaveBeenCalledWith('tester', id, [])
    expect(dbBarrel.clearIngredients).not.toHaveBeenCalled()
    expect(dbFoodItems.updateFoodItem).not.toHaveBeenCalled()
  })

  test('clear_food_item_ingredients says so when the food is not there', async () => {
    setUserFoodItem(async () => null)
    expect(await run('clear_food_item_ingredients', { id })).toBe('Food item not found')
    expect(dbBarrel.clearIngredients).not.toHaveBeenCalled()
  })
})

describe('MCP set_shared_food_item_override', () => {
  const id = '11111111-1111-4111-8111-111111111111'

  beforeEach(() => {
    vi.clearAllMocks()
    setUserFoodItem(async () => null)
  })

  const run = async (args: Record<string, unknown>, shared = true) => {
    const central = fakeCentral()
    if (shared) vi.mocked(central.getSharedFoodItemById).mockResolvedValue(sharedItem(id))
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', central)
    return callTool(tools.get('set_shared_food_item_override')!, { id, ...args })
  }

  test('sets the given fields', async () => {
    vi.mocked(dbOverrides.setSharedFoodItemOverride).mockResolvedValue({ icon: null } as never)
    expect(JSON.parse(await run({ icon: null }))).toEqual({ data: { icon: null }, success: true })
    expect(dbOverrides.setSharedFoodItemOverride).toHaveBeenCalledWith('tester', id, { icon: null })
    expect(dbOverrides.clearSharedFoodItemOverride).not.toHaveBeenCalled()
  })

  test('reset removes the override', async () => {
    expect(JSON.parse(await run({ reset: true }))).toEqual({
      data: { cleared: true, shared_food_item_id: id },
      success: true,
    })
    expect(dbOverrides.clearSharedFoodItemOverride).toHaveBeenCalledWith('tester', id)
    expect(dbOverrides.setSharedFoodItemOverride).not.toHaveBeenCalled()
  })

  test.each([
    [{}, 'At least one override field must be supplied; use reset: true to revert'],
    [{ reset: false }, 'At least one override field must be supplied; use reset: true to revert'],
    [{ icon: null, reset: true }, 'reset does not take icon.'],
  ])('%j is refused, and changes nothing', async (args, error) => {
    expect(await run(args)).toBe(error)
    expect(dbOverrides.clearSharedFoodItemOverride).not.toHaveBeenCalled()
    expect(dbOverrides.setSharedFoodItemOverride).not.toHaveBeenCalled()
  })

  test('reset is for a central item only', async () => {
    expect(await run({ reset: true }, false)).toBe('Food item not found')
    expect(dbOverrides.clearSharedFoodItemOverride).not.toHaveBeenCalled()
  })
})

describe('MCP set_food_item_reference', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const refId = '22222222-2222-4222-8222-222222222222'

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('rejects when self item is not found', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(null)
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', central)

    const text = await callTool(tools.get('set_food_item_reference')!, {
      id,
      reference_food_item_id: refId,
    })
    expect(text).toMatch(/not found/i)
  })

  test('rejects when self resolves to a central shared library row', async () => {
    setUserFoodItem(async () => null)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(sharedItem('shared'))
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', central)

    const text = await callTool(tools.get('set_food_item_reference')!, {
      id,
      reference_food_item_id: refId,
    })
    expect(text).toMatch(/shared library/i)
  })

  test('rejects self-reference', async () => {
    setUserFoodItem(async (_u, fid) => (fid === id ? userItem(id) : null))
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())

    const text = await callTool(tools.get('set_food_item_reference')!, {
      id,
      reference_food_item_id: id,
    })
    expect(text).toMatch(/cannot reference itself/i)
  })

  test('rejects when self is composite', async () => {
    setUserFoodItem(async (_u, fid) => (fid === id ? userItem(id, { is_composite: true }) : null))
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())

    const text = await callTool(tools.get('set_food_item_reference')!, {
      id,
      reference_food_item_id: refId,
    })
    expect(text).toMatch(/composite/i)
  })

  test('rejects when reference target does not exist', async () => {
    setUserFoodItem(async (_u, fid) => (fid === id ? userItem(id) : null))
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(null)
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', central)

    const text = await callTool(tools.get('set_food_item_reference')!, {
      id,
      reference_food_item_id: refId,
    })
    expect(text).toMatch(/reference food item not found/i)
  })

  test('rejects when reference target is itself a composite', async () => {
    setUserFoodItem(async (_u, fid) => {
      if (fid === id) return userItem(id)
      if (fid === refId) return userItem(refId, { is_composite: true })
      return null
    })
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())

    const text = await callTool(tools.get('set_food_item_reference')!, {
      id,
      reference_food_item_id: refId,
    })
    expect(text).toMatch(/composite recipe/i)
  })

  test('sets reference on success and returns enriched detail', async () => {
    const self = userItem(id, { reference_food_item_id: refId })
    const ref = sharedItem(refId, { name: 'Ref' })
    setUserFoodItem(async (_u, fid) => (fid === id ? self : null))
    vi.mocked(dbBarrel.setFoodItemReference).mockResolvedValue(self)
    const central = fakeCentral()
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(ref)
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', central)

    const text = await callTool(tools.get('set_food_item_reference')!, {
      id,
      reference_food_item_id: refId,
    })
    const json = JSON.parse(text) as { success: boolean; data?: { reference?: { food: { id: string } } } }
    expect(json.success).toBe(true)
    expect(json.data?.reference?.food.id).toBe(refId)
    expect(dbBarrel.setFoodItemReference).toHaveBeenCalledWith('tester', id, refId)
  })

  test('clears reference when reference_food_item_id is null', async () => {
    const self = userItem(id)
    setUserFoodItem(async (_u, fid) => (fid === id ? self : null))
    vi.mocked(dbBarrel.setFoodItemReference).mockResolvedValue(self)
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())

    const text = await callTool(tools.get('set_food_item_reference')!, {
      id,
      reference_food_item_id: null,
    })
    const json = JSON.parse(text) as { success: boolean }
    expect(json.success).toBe(true)
    expect(dbBarrel.setFoodItemReference).toHaveBeenCalledWith('tester', id, null)
  })
})

describe('MCP resnapshot_meals_for_food_item', () => {
  const id = '11111111-1111-4111-8111-111111111111'

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns the counts on success', async () => {
    const meals = await import('../services/meals.ts')
    vi.mocked(meals.resnapshotMealsForFoodItem).mockResolvedValue({ meals_updated: 2, rows_updated: 4 })

    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())
    const text = await callTool(tools.get('resnapshot_meals_for_food_item')!, { id })
    const json = JSON.parse(text) as {
      success: boolean
      data: { meals_updated: number; rows_updated: number }
    }
    expect(json.success).toBe(true)
    expect(json.data).toEqual({ meals_updated: 2, rows_updated: 4 })
    expect(meals.resnapshotMealsForFoodItem).toHaveBeenCalledWith('tester', id)
  })

  test('surfaces "Food item not found" as an error response', async () => {
    const meals = await import('../services/meals.ts')
    vi.mocked(meals.resnapshotMealsForFoodItem).mockRejectedValue(new Error('Food item not found'))

    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral())
    const text = await callTool(tools.get('resnapshot_meals_for_food_item')!, { id })
    expect(text).toMatch(/not found/i)
  })
})

describe('MCP find_food_by_barcode', () => {
  const OFF_ID = '44444444-4444-4444-8444-444444444444'

  beforeEach(() => {
    vi.clearAllMocks()
    setUserFoodItem(async () => null)
  })

  test('returns the product as a food item detail', async () => {
    const central = fakeCentral()
    const item = sharedItem(OFF_ID, { name: 'Nutella (Ferrero)', source: 'openfoodfacts' })
    vi.mocked(central.getSharedFoodItemById).mockResolvedValue(item)
    const lookup = vi.fn(async (): Promise<BarcodeLookupResult> => ({ item, kind: 'found' }))
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', central, lookup)

    const json = JSON.parse(await callTool(tools.get('find_food_by_barcode')!, { barcode: '3017624010701' }))
    expect(lookup).toHaveBeenCalledWith('3017624010701')
    expect(json.success).toBe(true)
    expect(json.data.is_shared).toBe(true)
    expect(json.data.item).toMatchObject({ id: OFF_ID, name: 'Nutella (Ferrero)', source: 'openfoodfacts' })
  })

  test('says so when Open Food Facts has no such product', async () => {
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral(), async () => ({ kind: 'not_found' }))
    expect(await callTool(tools.get('find_food_by_barcode')!, { barcode: '12345678' })).toBe(
      'No product with this barcode at Open Food Facts',
    )
  })

  test('says so when Open Food Facts cannot be reached', async () => {
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral(), async () => ({ kind: 'upstream_error' }))
    expect(await callTool(tools.get('find_food_by_barcode')!, { barcode: '12345678' })).toMatch(
      /could not be reached/i,
    )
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
    food_item_id: '11111111-1111-4111-8111-111111111111',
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

describe('MCP recipe tools', () => {
  const setup = (recipes: RecipesService) => {
    const { server, tools } = buildFakeServer()
    registerFoodItemTools(server, 'tester', fakeCentral(), undefined, recipes)
    return (name: string, params: Record<string, unknown>) => callTool(tools.get(name)!, params)
  }

  test('preview answers the recipe', async () => {
    const recipes = fakeRecipes()
    const json = JSON.parse(await setup(recipes)('preview_recipe', { url: RECIPE_URL }))
    expect(recipes.preview).toHaveBeenCalledWith('tester', RECIPE_URL)
    expect(json).toMatchObject({ data: { nutrition_state: 'full', title: 'Moon buns' }, success: true })
  })

  test('import answers the food item detail', async () => {
    setUserFoodItem(async (_user, id) => userItem(id, { name: 'Moon buns', source: 'recipe' }))
    const recipes = fakeRecipes()
    const params = { nutrients: { calories: 90 }, url: RECIPE_URL }
    const json = JSON.parse(await setup(recipes)('import_recipe', params))
    expect(recipes.import).toHaveBeenCalledWith('tester', params)
    expect(json).toMatchObject({ data: { item: { name: 'Moon buns', source: 'recipe' } }, success: true })
  })

  test('match_recipe_ingredients answers the lines with their candidates', async () => {
    const recipes = fakeRecipes()
    const json = JSON.parse(await setup(recipes)('match_recipe_ingredients', { url: RECIPE_URL }))
    expect(recipes.ingredients).toHaveBeenCalledWith('tester', RECIPE_URL)
    expect(json).toEqual({ data: { lines: [RECIPE_LINE], servings: 4, title: 'Moon buns' }, success: true })
  })

  test('list_recent_recipes answers the recipes', async () => {
    const recipes = fakeRecipes()
    const json = JSON.parse(await setup(recipes)('list_recent_recipes', { limit: 3 }))
    expect(recipes.recent).toHaveBeenCalledWith('tester', 3)
    expect(json).toEqual({ data: [RECENT_RECIPE], success: true })
  })

  test('a refusal reads the same as over REST', async () => {
    const call = setup(
      fakeRecipes({
        import: async () => ({ kind: 'not_allowed' }),
        ingredients: async () => ({ kind: 'unreadable' }),
        preview: async () => ({ kind: 'no_recipe' }),
      }),
    )
    expect(await call('preview_recipe', { url: RECIPE_URL })).toBe('No recipe was found on the page')
    expect(await call('import_recipe', { url: RECIPE_URL })).toBe('Only public https addresses can be read')
    expect(await call('match_recipe_ingredients', { url: RECIPE_URL })).toBe('The page could not be read')
  })

  test('import says which food cannot be used', async () => {
    const error = '"Vetemjöl" cannot be used for "3 dl flour": dl cannot be converted to g'
    const call = setup(fakeRecipes({ import: async () => ({ error, kind: 'bad_ingredients' }) }))
    expect(await call('import_recipe', { url: RECIPE_URL })).toBe(error)
  })
})
