import type { ImportRecipeInput } from '@aurboda/api-spec'

import { NUTRIENT_FIELD_NAMES } from '@aurboda/api-spec'

import type { Queryable } from '../../db/pool.ts'
import type { FoodItemEntity } from '../../db/types.ts'
import type { RecipeRead } from './types.ts'

import { setIngredientsIn } from '../../db/food-item-ingredients.ts'
import {
  countBaseUnitInPortion,
  countPortionIn,
  deleteFoodItemPortion,
  type FoodItemPortionRow,
  insertFoodItemPortion,
  listPortionsForFoodItem,
  nameBaseUnitInAmounts,
  updateFoodItemPortion,
} from '../../db/food-item-portions.ts'
import {
  insertRecipeSource,
  type RecipeIdentity,
  type RecipeSourceRow,
  updateRecipeSource,
} from '../../db/food-item-recipe-sources.ts'
import { getFoodItemById, getFoodItemByName, updateFoodItem, upsertFoodItem } from '../../db/food-items.ts'
import { upsertIngredientFoodMatches } from '../../db/ingredient-food-matches.ts'
import { type RefreshedPortions, refreshedPortions, storedNumbers, storedNumbersHash } from './changes.ts'
import { recipeContentHash, type RecipeFoodItem, recipeFoodItem, recipeUrlKey } from './food-item.ts'
import {
  countIngredientLines,
  matchedFoodItem,
  type MatchedIngredient,
  matchesToRemember,
} from './matched.ts'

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
): Omit<RecipeSourceRow, 'food_item_id' | 'ingredient_lines' | 'stored_numbers_hash'> => ({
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

/** As a composite of the ingredients. Its values are to be worked out after the commit. */
export const storeMatchedRecipe = async (
  tx: Queryable,
  recipe: RecipeRead,
  { ingredients, name }: { ingredients: MatchedIngredient[]; name?: string },
  readInfo: ReadInfo,
): Promise<string> => {
  const { default_log_quantity, default_quantity, default_unit, portions } = matchedFoodItem(recipe)
  const { id } = await upsertFoodItem(tx, {
    default_quantity,
    default_unit,
    name: await freeName(tx, name ?? recipe.title, recipe.host),
    source: 'recipe',
  })
  if (default_log_quantity !== undefined) await updateFoodItem(tx, id, { default_log_quantity })
  for (const [sort_order, portion] of portions.entries()) {
    await insertFoodItemPortion(tx, { ...portion, food_item_id: id, sort_order })
  }
  await setIngredientsIn(
    tx,
    id,
    ingredients.map(({ input }, sort_order) => ({ ...input, sort_order })),
  )
  await insertRecipeSource(tx, {
    ...sourceOf(recipe, { nutrition_state: 'matched' }, readInfo),
    food_item_id: id,
    ingredient_lines: countIngredientLines(recipe.ingredient_rows, ingredients),
  })
  await upsertIngredientFoodMatches(tx, matchesToRemember(recipe.ingredient_rows, ingredients))
  return id
}

/** Counts what was in the food's old base unit in the portion that unit is now, if its size is known. */
const leaveBaseUnit = async (
  tx: Queryable,
  { default_quantity, default_unit, id }: FoodItemEntity,
  portions: FoodItemPortionRow[],
): Promise<FoodItemPortionRow | undefined> => {
  const formerUnit = portions.find(({ label_unit }) => label_unit === default_unit)
  if (formerUnit) await countBaseUnitInPortion(tx, formerUnit, default_quantity)
  else if (default_unit) await nameBaseUnitInAmounts(tx, id, default_unit)
  return formerUnit
}

/** Stores the food's units after a fresh read, with what was counted in them, and gives the one its old base unit is. */
const followPortions = async (
  tx: Queryable,
  food: FoodItemEntity,
  portions: FoodItemPortionRow[],
  { default_unit, has_new_base, inserted, removed, same_as_base, updated }: RefreshedPortions,
): Promise<FoodItemPortionRow | undefined> => {
  const food_item_id = food.id
  for (const id of removed) await deleteFoodItemPortion(tx, id)
  for (const { base_equivalent, id, label_unit } of updated) {
    await updateFoodItemPortion(tx, id, { base_equivalent, label_unit })
    if (label_unit) await countPortionIn(tx, { food_item_id, id }, { id, label_unit })
  }
  const nextPlace = Math.max(-1, ...portions.map(({ sort_order }) => sort_order)) + 1
  for (const [i, portion] of inserted.entries()) {
    await insertFoodItemPortion(tx, { ...portion, food_item_id, sort_order: nextPlace + i })
  }
  if (!has_new_base) return undefined
  const formerUnit = await leaveBaseUnit(tx, food, await listPortionsForFoodItem(tx, food_item_id))
  if (same_as_base && default_unit) {
    await countPortionIn(tx, { food_item_id, id: same_as_base }, { label_unit: default_unit })
    await deleteFoodItemPortion(tx, same_as_base)
  }
  return formerUnit
}

/**
 * Puts the numbers of a fresh read in the place of the food's. Left alone are a composite, whose numbers are its
 * ingredients', and a food whose page has none, so that a refresh never leaves a food without them.
 */
export const refreshRecipe = async (
  tx: Queryable,
  { food_item_id: foodItemId, servings_text }: Pick<RecipeSourceRow, 'food_item_id' | 'servings_text'>,
  recipe: RecipeRead,
  { nutrients }: Pick<ImportRecipeInput, 'nutrients'>,
  readInfo: ReadInfo,
): Promise<void> => {
  const food = await getFoodItemById(tx, foodItemId)
  const fresh = recipeFoodItem(recipe, nutrients)
  if (!food || food.is_composite || Object.keys(fresh.nutrients).length === 0) return
  const portions = await listPortionsForFoodItem(tx, foodItemId)
  const refreshed = refreshedPortions({
    food,
    fresh,
    portion_weight_g: recipe.portion_weight_g,
    portions,
    servings_text,
  })

  const formerUnit = await followPortions(tx, food, portions, refreshed)
  const { default_unit, has_new_base, removed } = refreshed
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
  const sizes = await listPortionsForFoodItem(tx, foodItemId)
  const source = sourceOf(recipe, fresh, readInfo)
  await updateRecipeSource(tx, {
    ...source,
    food_item_id: foodItemId,
    stored_numbers_hash: storedNumbersHash(storedNumbers(item, sizes, source)),
  })
}
