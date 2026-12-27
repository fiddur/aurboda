import type { NutrientFields, RecipeSource, RecipeSourceNutritionState } from '@aurboda/api-spec'

import { createHash } from 'node:crypto'

import type { RecipeSourceRow } from '../../db/food-item-recipe-sources.ts'
import type { RecipeRead } from './types.ts'

const DEFAULT_UNIT = 'portion'

export interface RecipeFoodItem {
  default_quantity: number
  default_unit: string
  nutrients: NutrientFields
  nutrition_state: RecipeSourceNutritionState
  portions: { base_equivalent: number; label_unit: string }[]
}

const isPer100g = (recipe: RecipeRead): boolean =>
  recipe.per_portion === undefined && recipe.per_100_g !== undefined

const ownNutrients = (recipe: RecipeRead): NutrientFields => recipe.per_portion ?? recipe.per_100_g ?? {}

/**
 * How a recipe is stored as a food item: per portion, or per 100 g when its page has numbers but does
 * not say how many portions it makes. `typed` counts only when the page has no numbers.
 */
export const recipeFoodItem = (recipe: RecipeRead, typed: NutrientFields = {}): RecipeFoodItem => {
  const typedCounts =
    recipe.nutrition_state === 'none' && Object.values(typed).some((value) => value !== undefined)
  const shared = {
    nutrients: typedCounts ? typed : ownNutrients(recipe),
    nutrition_state: typedCounts ? ('typed' as const) : recipe.nutrition_state,
  }
  if (isPer100g(recipe)) {
    const grams = recipe.total_weight_g
    return {
      ...shared,
      default_quantity: 100,
      default_unit: 'g',
      // The base unit is the gram, whatever the base quantity (docs/features/meals.md, "Additional units").
      portions: grams === undefined ? [] : [{ base_equivalent: grams, label_unit: 'recipe' }],
    }
  }
  const unit = recipe.servings_text ?? DEFAULT_UNIT
  return {
    ...shared,
    default_quantity: 1,
    default_unit: unit,
    portions: [
      ...(recipe.portion_weight_g === undefined
        ? []
        : [{ base_equivalent: 1 / recipe.portion_weight_g, label_unit: 'g' }]),
      ...(recipe.servings === undefined ? [] : [{ base_equivalent: recipe.servings, label_unit: 'recipe' }]),
    ].filter(({ label_unit }) => label_unit !== unit),
  }
}

/** Changes when what is stored of the recipe would; `updated_at` at the site does not tell that. */
export const recipeContentHash = (recipe: RecipeRead): string =>
  createHash('sha256')
    .update(
      JSON.stringify([
        recipe.title,
        recipe.servings ?? null,
        recipe.servings_text ?? null,
        recipe.portion_weight_g ?? null,
        recipe.total_weight_g ?? null,
        recipe.nutrition_state,
        isPer100g(recipe) ? 'per_100_g' : 'per_portion',
        Object.entries(ownNutrients(recipe)).toSorted(([a], [b]) => (a < b ? -1 : 1)),
        recipe.minimum_fields.toSorted(),
      ]),
    )
    .digest('hex')

/** What recognises an address again: without its fragment and its private key. */
export const recipeUrlKey = (url: string): string => {
  const key = new URL(url)
  key.hash = ''
  if (key.searchParams.has('key')) key.searchParams.delete('key')
  return key.href
}

export const toRecipeSource = (row: RecipeSourceRow): RecipeSource => ({
  fetched_at: row.fetched_at.toISOString(),
  format: row.format,
  host: row.host,
  image_url: row.image_url,
  minimum_fields: row.minimum_fields,
  nutrition_state: row.nutrition_state,
  servings_text: row.servings_text,
  site_recipe_id: row.site_recipe_id,
  source_updated_at: row.source_updated_at?.toISOString(),
  url: row.url,
})
