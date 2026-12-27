/** Recipes read from a web address and kept as food items. See docs/features/recipes.md. */

import type { ImportRecipeInput, RecentRecipe, RecipePageStatus, RecipePreview } from '@aurboda/api-spec'

import type { RecipeRead } from './types.ts'

import { query, withUserTransaction } from '../../db/connection.ts'
import { type RecipeSourceRow, retireRecipeUrlKey } from '../../db/food-item-recipe-sources.ts'
import { listRecipeSites } from '../../db/recipe-sites.ts'
import { createRecipeBudget, RATE_LIMITED, recipeBudget, type UserBudget } from './budget.ts'
import { recipeSiteConnections } from './connection.ts'
import { createSignedInReader, createSignInCheck, type SignedInRead } from './read-signed-in.ts'
import { type ReadRecipeResult, readRecipeFromWeb } from './read.ts'
import { listRecentRecipes } from './recent.ts'
import { findSaved, findSourceByAddress, previewFromStored, savedBeside } from './saved.ts'
import { identityOf, refreshRecipe, storeRecipe } from './store.ts'

export type RecipeRefusal = 'needs_sign_in' | 'no_recipe' | 'not_allowed' | 'rate_limited' | 'unreadable'

type UnreadPage = Exclude<RecipeRefusal, 'not_allowed' | 'rate_limited'> | 'missing'

/** A private recipe is missing to anyone else too, so without a saved one there is no more to say than this. */
const refusalOf = (kind: RecipeRefusal | 'missing'): { kind: RecipeRefusal } => ({
  kind: kind === 'missing' ? 'unreadable' : kind,
})

export type RecipePreviewResult = { kind: 'found'; preview: RecipePreview } | { kind: RecipeRefusal }

export type ImportRecipeResult = { kind: 'found'; food_item_id: string } | { kind: RecipeRefusal }

export interface RecipesService {
  preview: (user: string, url: string) => Promise<RecipePreviewResult>
  import: (user: string, body: ImportRecipeInput) => Promise<ImportRecipeResult>
  recent: (user: string, limit: number) => Promise<RecentRecipe[]>
}

export interface RecipesServiceDeps {
  readRecipe: (url: string) => Promise<ReadRecipeResult>
  /** Reads with the person's sign-in at the site what cannot be read without. */
  readSignedIn?: (user: string, url: string) => Promise<SignedInRead | null>
  /** Whether the person has a sign-in that works where the recipe is. */
  isSignedIn?: (user: string, url: string) => Promise<boolean>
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

export const createRecipesService = ({
  readRecipe,
  readSignedIn = async () => null,
  isSignedIn = async () => false,
  now = () => new Date(),
  budget = createRecipeBudget(() => now().getTime()),
}: RecipesServiceDeps): RecipesService => {
  const read = async (
    user: string,
    url: string,
  ): Promise<
    { kind: 'found'; needs_connection: boolean; recipe: RecipeRead } | { kind: RecipeRefusal | 'missing' }
  > => {
    if (!budget.take(user)) return { kind: 'rate_limited' }
    const result = await readRecipe(url)
    if (result.kind === 'found') return { ...result, needs_connection: false }
    if (result.kind === 'not_allowed') return result
    const signedIn = await readSignedIn(user, url)
    if (signedIn?.kind === 'found') return { ...signedIn, needs_connection: true }
    return result.kind !== 'no_recipe' && signedIn ? signedIn : result
  }

  const pageStatus = async (
    user: string,
    { needs_connection, url }: RecipeSourceRow,
    failure: UnreadPage,
  ): Promise<Exclude<RecipePageStatus, 'read'>> => {
    if (needs_connection && !(await isSignedIn(user, url))) return 'needs_sign_in'
    return failure === 'missing' || failure === 'no_recipe' ? 'gone' : 'unreadable'
  }

  /** The saved food works without its page, so its recipe can still be shown and logged. */
  const previewWithoutPage = async (
    user: string,
    url: string,
    failure: UnreadPage,
  ): Promise<RecipePreview | null> => {
    const source = await findSourceByAddress(user, url)
    return source && previewFromStored(user, source, await pageStatus(user, source, failure))
  }

  return {
    import: async (user, body) => {
      const result = await read(user, body.url)
      if (result.kind !== 'found') return refusalOf(result.kind)
      const { needs_connection, recipe } = result
      return withUserTransaction(user, async (tx) => {
        // Two imports at once would both find the recipe missing and its name free.
        await query(tx, "SELECT pg_advisory_xact_lock(hashtext('aurboda:recipes:import'))")
        const { other, saved } = await findSaved(tx, body.url, identityOf(recipe))
        const readInfo = { fetched_at: now(), needs_connection }
        if (saved) {
          if (body.refresh) await refreshRecipe(tx, saved.food_item_id, recipe, body, readInfo)
          return { food_item_id: saved.food_item_id, kind: 'found' }
        }
        if (other) await retireRecipeUrlKey(tx, other.food_item_id)
        return { food_item_id: await storeRecipe(tx, recipe, body, readInfo), kind: 'found' }
      })
    },
    preview: async (user, url) => {
      const result = await read(user, url)
      if (result.kind === 'not_allowed' || result.kind === 'rate_limited') return { kind: result.kind }
      if (result.kind !== 'found') {
        const preview = await previewWithoutPage(user, url, result.kind)
        return preview ? { kind: 'found', preview } : refusalOf(result.kind)
      }
      const { recipe } = result
      const source = (await findSaved(user, url, identityOf(recipe))).saved
      if (!source) return { kind: 'found', preview: recipe }
      const saved = await savedBeside(user, source, recipe)
      return { kind: 'found', preview: { ...recipe, food_item_id: saved?.food_item_id, saved } }
    },
    recent: listRecentRecipes,
  }
}

export const recipesService = createRecipesService({
  budget: recipeBudget,
  isSignedIn: createSignInCheck({ listSites: listRecipeSites, states: recipeSiteConnections.states }),
  readRecipe: readRecipeFromWeb,
  readSignedIn: createSignedInReader({
    listSites: listRecipeSites,
    readJson: recipeSiteConnections.readJson,
  }),
})
