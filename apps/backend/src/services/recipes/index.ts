/** Recipes read from a web address and kept as food items. See docs/features/recipes.md. */

import type { ImportRecipeBody, RecentRecipe, RecipePreview } from '@aurboda/api-spec'

import type { Queryable } from '../../db/pool.ts'
import type { RecipeRead } from './types.ts'

import { query, withUserTransaction } from '../../db/connection.ts'
import { insertFoodItemPortion } from '../../db/food-item-portions.ts'
import {
  findRecipeSource,
  insertRecipeSource,
  type NewRecipeSource,
  type RecipeIdentity,
} from '../../db/food-item-recipe-sources.ts'
import { getFoodItemByName, upsertFoodItem } from '../../db/food-items.ts'
import { getRecipeSiteByOrigin } from '../../db/recipe-sites.ts'
import { createRecipeBudget, RATE_LIMITED, recipeBudget, type UserBudget } from './budget.ts'
import { recipeSiteConnections } from './connection.ts'
import { recipeContentHash, recipeFoodItem, recipeUrlKey } from './food-item.ts'
import { createSignedInReader, type SignedInRead } from './read-signed-in.ts'
import { type ReadRecipeResult, readRecipeFromWeb } from './read.ts'
import { listRecentRecipes } from './recent.ts'

const MAX_NAME = 255
const MAX_HOST_IN_NAME = 100

export type RecipeRefusal = 'needs_sign_in' | 'no_recipe' | 'not_allowed' | 'rate_limited' | 'unreadable'

export type RecipePreviewResult = { kind: 'found'; preview: RecipePreview } | { kind: RecipeRefusal }

export type ImportRecipeResult = { kind: 'found'; food_item_id: string } | { kind: RecipeRefusal }

export interface RecipesService {
  preview: (user: string, url: string) => Promise<RecipePreviewResult>
  import: (user: string, body: ImportRecipeBody) => Promise<ImportRecipeResult>
  recent: (user: string, limit: number) => Promise<RecentRecipe[]>
}

export interface RecipesServiceDeps {
  readRecipe: (url: string) => Promise<ReadRecipeResult>
  /** Reads with the person's sign-in at the site what cannot be read without. */
  readSignedIn?: (user: string, url: string) => Promise<SignedInRead | null>
  budget?: UserBudget
  now?: () => Date
}

const RECIPE_FAILURES: Readonly<Record<RecipeRefusal, { error: string; status: number }>> = {
  needs_sign_in: {
    error: 'The recipe could not be read. If it is private, sign in to its collection under Recipe sites.',
    status: 502,
  },
  no_recipe: { error: 'No recipe was found on the page', status: 422 },
  not_allowed: { error: 'Only public https addresses can be read', status: 400 },
  rate_limited: RATE_LIMITED,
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
  { fetched_at, needs_connection }: Pick<NewRecipeSource, 'fetched_at' | 'needs_connection'>,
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
    fetched_at,
    food_item_id: item.id,
    format: recipe.format,
    image_url: recipe.image_url,
    minimum_fields: recipe.minimum_fields,
    needs_connection,
    nutrition_state: food.nutrition_state,
    servings_text: recipe.servings_text,
    source_updated_at: recipe.source_updated_at ? new Date(recipe.source_updated_at) : undefined,
    url: recipe.url,
  })
  return item.id
}

export const createRecipesService = ({
  readRecipe,
  readSignedIn = async () => null,
  now = () => new Date(),
  budget = createRecipeBudget(() => now().getTime()),
}: RecipesServiceDeps): RecipesService => {
  const read = async (
    user: string,
    url: string,
  ): Promise<
    | { kind: 'found'; needs_connection: boolean; recipe: RecipeRead }
    | { kind: RecipeRefusal }
  > => {
    if (!budget.take(user)) return { kind: 'rate_limited' }
    const result = await readRecipe(url)
    if (result.kind === 'found') return { ...result, needs_connection: false }
    if (result.kind === 'not_allowed') return result
    const signedIn = await readSignedIn(user, url)
    if (signedIn?.kind === 'found') return { ...signedIn, needs_connection: true }
    return result.kind === 'unreadable' && signedIn ? signedIn : result
  }

  return {
    import: async (user, body) => {
      const result = await read(user, body.url)
      if (result.kind !== 'found') return result
      const { needs_connection, recipe } = result
      return withUserTransaction(user, async (tx) => {
        // Two imports at once would both find the recipe missing and its name free.
        await query(tx, "SELECT pg_advisory_xact_lock(hashtext('aurboda:recipes:import'))")
        const known = await findRecipeSource(tx, identityOf(recipe))
        if (known) return { food_item_id: known.food_item_id, kind: 'found' }
        const source = { fetched_at: now(), needs_connection }
        return { food_item_id: await storeRecipe(tx, recipe, body, source), kind: 'found' }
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

export const recipesService = createRecipesService({
  budget: recipeBudget,
  readRecipe: readRecipeFromWeb,
  readSignedIn: createSignedInReader({
    getSiteByOrigin: getRecipeSiteByOrigin,
    readJson: recipeSiteConnections.readJson,
  }),
})
