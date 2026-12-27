/** Recipes read from a web address and kept as food items. See docs/features/recipes.md. */

import type { ImportRecipeBody, RecentRecipe, RecipePreview } from '@aurboda/api-spec'

import type { Queryable } from '../../db/pool.ts'
import type { RecipeRead } from './types.ts'

import { query, withUserTransaction } from '../../db/connection.ts'
import { insertFoodItemPortion } from '../../db/food-item-portions.ts'
import {
  findRecipeSource,
  insertRecipeSource,
  type RecipeIdentity,
} from '../../db/food-item-recipe-sources.ts'
import { getFoodItemByName, upsertFoodItem } from '../../db/food-items.ts'
import { createUserBudget, type UserBudget } from './budget.ts'
import { recipeContentHash, recipeFoodItem, recipeUrlKey } from './food-item.ts'
import { type ReadRecipeResult, readRecipeFromWeb } from './read.ts'
import { listRecentRecipes } from './recent.ts'

const READS_PER_MINUTE = 30
const MAX_NAME = 255
const MAX_HOST_IN_NAME = 100

export type RecipeRefusal = 'no_recipe' | 'not_allowed' | 'rate_limited' | 'unreadable'

export type RecipePreviewResult = { kind: 'found'; preview: RecipePreview } | { kind: RecipeRefusal }

export type ImportRecipeResult = { kind: 'found'; food_item_id: string } | { kind: RecipeRefusal }

export interface RecipesService {
  preview: (user: string, url: string) => Promise<RecipePreviewResult>
  import: (user: string, body: ImportRecipeBody) => Promise<ImportRecipeResult>
  recent: (user: string, limit: number) => Promise<RecentRecipe[]>
}

export interface RecipesServiceDeps {
  readRecipe: (url: string) => Promise<ReadRecipeResult>
  budget?: UserBudget
  now?: () => Date
}

const RECIPE_FAILURES: Readonly<Record<RecipeRefusal, { error: string; status: number }>> = {
  no_recipe: { error: 'No recipe was found on the page', status: 422 },
  not_allowed: { error: 'Only public https addresses can be read', status: 400 },
  rate_limited: { error: 'Too many recipes read at once. Try again in a minute.', status: 429 },
  unreadable: { error: 'The page could not be read', status: 502 },
}

export const recipeFailure = (kind: RecipeRefusal): { error: string; status: number } => RECIPE_FAILURES[kind]

const identityOf = (recipe: RecipeRead): RecipeIdentity => ({
  host: recipe.host,
  site_recipe_id: recipe.site_recipe_id,
  url_key: recipeUrlKey(recipe.url),
})

const withSuffix = (name: string, suffix: string): string =>
  `${name.slice(0, MAX_NAME - suffix.length).toWellFormed()}${suffix}`

/** `upsertFoodItem` overwrites the food item that has the name, so a recipe needs one of its own. */
const freeName = async (tx: Queryable, name: string, host: string): Promise<string> => {
  const site = ` (${host.slice(0, MAX_HOST_IN_NAME)})`
  let candidate = name
  for (let n = 1; await getFoodItemByName(tx, candidate); n++) {
    candidate = withSuffix(name, n === 1 ? site : `${site} ${n}`)
  }
  return candidate
}

const storeRecipe = async (
  tx: Queryable,
  recipe: RecipeRead,
  { name, nutrients }: ImportRecipeBody,
  fetchedAt: Date,
): Promise<string> => {
  const identity = identityOf(recipe)
  const food = recipeFoodItem(recipe, nutrients)
  const item = await upsertFoodItem(tx, {
    ...food.nutrients,
    default_quantity: food.default_quantity,
    default_unit: food.default_unit,
    name: await freeName(tx, name ?? recipe.title, recipe.host),
    source: 'recipe',
  })
  for (const [sort_order, portion] of food.portions.entries()) {
    await insertFoodItemPortion(tx, { ...portion, food_item_id: item.id, sort_order })
  }
  await insertRecipeSource(tx, {
    ...identity,
    content_hash: recipeContentHash(recipe),
    fetched_at: fetchedAt,
    food_item_id: item.id,
    format: recipe.format,
    image_url: recipe.image_url,
    minimum_fields: recipe.minimum_fields,
    nutrition_state: food.nutrition_state,
    servings_text: recipe.servings_text,
    source_updated_at: recipe.source_updated_at ? new Date(recipe.source_updated_at) : undefined,
    url: recipe.url,
  })
  return item.id
}

const createRecipeBudget = (now: () => number): UserBudget =>
  createUserBudget({ limit: READS_PER_MINUTE, now, windowMs: 60_000 })

export const createRecipesService = ({
  readRecipe,
  now = () => new Date(),
  budget = createRecipeBudget(() => now().getTime()),
}: RecipesServiceDeps): RecipesService => {
  const read = async (user: string, url: string): Promise<ReadRecipeResult | { kind: 'rate_limited' }> =>
    budget.take(user) ? readRecipe(url) : { kind: 'rate_limited' }

  return {
    import: async (user, body) => {
      const result = await read(user, body.url)
      if (result.kind !== 'found') return result
      const { recipe } = result
      return withUserTransaction(user, async (tx) => {
        // Two imports at once would both find the recipe missing and its name free.
        await query(tx, "SELECT pg_advisory_xact_lock(hashtext('aurboda:recipes:import'))")
        const known = await findRecipeSource(tx, identityOf(recipe))
        if (known) return { food_item_id: known.food_item_id, kind: 'found' }
        return { food_item_id: await storeRecipe(tx, recipe, body, now()), kind: 'found' }
      })
    },
    preview: async (user, url) => {
      const result = await read(user, url)
      if (result.kind !== 'found') return result
      const known = await findRecipeSource(user, identityOf(result.recipe))
      return { kind: 'found', preview: { ...result.recipe, food_item_id: known?.food_item_id } }
    },
    recent: listRecentRecipes,
  }
}

/** One budget per person for recipes read and sites asked (`sites.ts`), over REST and MCP alike. */
export const recipeBudget = createRecipeBudget(Date.now)

export const recipesService = createRecipesService({ budget: recipeBudget, readRecipe: readRecipeFromWeb })
