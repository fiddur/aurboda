import type { ImportRecipeInput } from '@aurboda/api-spec'

import { NUTRIENT_FIELD_NAMES } from '@aurboda/api-spec'

import type { Queryable } from '../../db/pool.ts'
import type { RecipeRead } from './types.ts'

import {
  countBaseUnitInPortion,
  deleteFoodItemPortion,
  insertFoodItemPortion,
  listPortionsForFoodItem,
  updateFoodItemPortion,
} from '../../db/food-item-portions.ts'
import {
  insertRecipeSource,
  type RecipeIdentity,
  type RecipeSourceRow,
  updateRecipeSource,
} from '../../db/food-item-recipe-sources.ts'
import { getFoodItemById, getFoodItemByName, updateFoodItem, upsertFoodItem } from '../../db/food-items.ts'
import { refreshedPortions, storedNumbers, storedNumbersHash } from './changes.ts'
import { recipeContentHash, type RecipeFoodItem, recipeFoodItem, recipeUrlKey } from './food-item.ts'

const MAX_NAME = 255
const MAX_HOST_IN_NAME = 100

type ReadInfo = Pick<RecipeSourceRow, 'fetched_at' | 'needs_connection'>

export const identityOf = (recipe: RecipeRead): RecipeIdentity => ({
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

const sourceOf = (
  recipe: RecipeRead,
  { nutrition_state }: Pick<RecipeFoodItem, 'nutrition_state'>,
  { fetched_at, needs_connection }: ReadInfo,
): Omit<RecipeSourceRow, 'food_item_id' | 'stored_numbers_hash'> => ({
  ...identityOf(recipe),
  content_hash: recipeContentHash(recipe),
  fetched_at,
  format: recipe.format,
  image_url: recipe.image_url,
  minimum_fields: recipe.minimum_fields,
  needs_connection,
  nutrition_state,
  servings_text: recipe.servings_text,
  source_updated_at: recipe.source_updated_at ? new Date(recipe.source_updated_at) : undefined,
  url: recipe.url,
})

export const storeRecipe = async (
  tx: Queryable,
  recipe: RecipeRead,
  { name, nutrients }: Pick<ImportRecipeInput, 'name' | 'nutrients'>,
  readInfo: ReadInfo,
): Promise<string> => {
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
  const source = sourceOf(recipe, food, readInfo)
  await insertRecipeSource(tx, {
    ...source,
    food_item_id: item.id,
    stored_numbers_hash: storedNumbersHash(storedNumbers(item, food.portions, source)),
  })
  return item.id
}

/**
 * Puts the numbers of a fresh read in the place of the food's. Left alone are a composite, whose numbers are its
 * ingredients', and a food whose page has none, so that a refresh never leaves a food without them.
 */
export const refreshRecipe = async (
  tx: Queryable,
  foodItemId: string,
  recipe: RecipeRead,
  { nutrients }: Pick<ImportRecipeInput, 'nutrients'>,
  readInfo: ReadInfo,
): Promise<void> => {
  const food = await getFoodItemById(tx, foodItemId)
  const fresh = recipeFoodItem(recipe, nutrients)
  if (!food || food.is_composite || Object.keys(fresh.nutrients).length === 0) return
  const portions = await listPortionsForFoodItem(tx, foodItemId)
  const { default_unit, has_new_base, inserted, removed, updated } = refreshedPortions({
    food,
    fresh,
    portion_weight_g: recipe.portion_weight_g,
    portions,
  })

  for (const id of removed) await deleteFoodItemPortion(tx, id)
  for (const { base_equivalent, id } of updated) await updateFoodItemPortion(tx, id, { base_equivalent })
  const nextPlace = Math.max(-1, ...portions.map(({ sort_order }) => sort_order)) + 1
  for (const [i, portion] of inserted.entries()) {
    await insertFoodItemPortion(tx, { ...portion, food_item_id: foodItemId, sort_order: nextPlace + i })
  }

  const sizes = await listPortionsForFoodItem(tx, foodItemId)
  const formerUnit = has_new_base
    ? sizes.find(({ label_unit }) => label_unit === food.default_unit)
    : undefined
  if (formerUnit) await countBaseUnitInPortion(tx, formerUnit)
  const isLoggedInBaseUnit = !food.default_portion_id || removed.includes(food.default_portion_id)
  const item = await updateFoodItem(tx, foodItemId, {
    ...Object.fromEntries(NUTRIENT_FIELD_NAMES.map((field) => [field, fresh.nutrients[field] ?? null])),
    default_quantity: fresh.default_quantity,
    default_unit,
    ...(has_new_base &&
      isLoggedInBaseUnit &&
      (formerUnit && food.default_log_quantity
        ? { default_portion_id: formerUnit.id }
        : { default_log_quantity: null })),
  })
  if (!item) return
  const source = sourceOf(recipe, fresh, readInfo)
  await updateRecipeSource(tx, {
    ...source,
    food_item_id: foodItemId,
    stored_numbers_hash: storedNumbersHash(storedNumbers(item, sizes, source)),
  })
}
