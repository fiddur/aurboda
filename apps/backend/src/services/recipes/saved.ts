import type { RecipeNumbers, RecipePageStatus, RecipePreview, RecipeSaved } from '@aurboda/api-spec'

import type { RecipeIdentity, RecipeSourceRow } from '../../db/food-item-recipe-sources.ts'
import type { Queryable } from '../../db/pool.ts'
import type { FoodItemEntity } from '../../db/types.ts'
import type { RecipeRead } from './types.ts'

import { listPortionsForFoodItem } from '../../db/food-item-portions.ts'
import {
  findRecipeSource,
  getFoodItemIdsByRecipeUrlKeys,
  getRecipeSourceByFoodItemId,
} from '../../db/food-item-recipe-sources.ts'
import { getFoodItemById } from '../../db/food-items.ts'
import { getMinimumFieldsByFood } from '../food-items.ts'
import { compareRecipe, isEditedByHand, isSameRecipe, storedNumbers } from './changes.ts'
import { recipeUrlKey } from './food-item.ts'
import { byggvirRecipeAddress } from './read-signed-in.ts'

const readStored = async (
  user: string,
  source: RecipeSourceRow,
): Promise<{ food: FoodItemEntity; numbers: RecipeNumbers } | null> => {
  const [food, portions] = await Promise.all([
    getFoodItemById(user, source.food_item_id),
    listPortionsForFoodItem(user, source.food_item_id),
  ])
  if (!food) return null
  const composite = food.is_composite ? await getMinimumFieldsByFood(user, [food]) : undefined
  const minimum_fields = composite?.get(food.id) ?? source.minimum_fields
  return { food, numbers: storedNumbers(food, portions, { ...source, minimum_fields }) }
}

/** The saved recipe beside what its page says now. */
export const savedBeside = async (
  user: string,
  source: RecipeSourceRow,
  fresh: RecipeRead,
): Promise<RecipeSaved | undefined> => {
  const stored = await readStored(user, source)
  if (!stored) return undefined
  const { food, numbers } = stored
  return {
    ...numbers,
    ...compareRecipe({ food, fresh, numbers, source }),
    fetched_at: source.fetched_at.toISOString(),
    food_item_id: food.id,
    name: food.name,
    page_status: 'read',
  }
}

/**
 * The saved recipe that a read of `url` is. Without an id at the site, one whose address now leads elsewhere is
 * known only by the address it was asked for with. `other` is a different recipe that has the address reached.
 */
export const findSaved = async (
  db: Queryable | string,
  url: string,
  identity: RecipeIdentity,
): Promise<{ other?: RecipeSourceRow; saved?: RecipeSourceRow }> => {
  const known = await findRecipeSource(db, identity)
  if (known) return isSameRecipe(known, identity) ? { saved: known } : { other: known }
  const former = await findSourceByAddress(db, url)
  return former && isSameRecipe(former, identity) ? { saved: former } : {}
}

/** The recipe saved from this address; for a Byggvir recipe also when the address is that of its JSON. */
export const findSourceByAddress = async (
  db: Queryable | string,
  url: string,
): Promise<RecipeSourceRow | null> => {
  const byggvir = byggvirRecipeAddress(url)
  const keys = [url, ...(byggvir ? [`${byggvir.origin}/r/${byggvir.slug}`] : [])].map(recipeUrlKey)
  const ids = await getFoodItemIdsByRecipeUrlKeys(db, keys)
  const id = keys.map((key) => ids.get(key)).find((found) => found !== undefined)
  return id === undefined ? null : getRecipeSourceByFoodItemId(db, id)
}

/** A preview of nothing but what is stored, for a page that cannot be read. */
export const previewFromStored = async (
  user: string,
  source: RecipeSourceRow,
  page_status: Exclude<RecipePageStatus, 'read'>,
): Promise<RecipePreview | null> => {
  const stored = await readStored(user, source)
  if (!stored) return null
  const { food, numbers } = stored
  return {
    ...numbers,
    food_item_id: food.id,
    format: source.format,
    host: source.host,
    image_url: source.image_url,
    ingredients: [],
    missing_ingredients: [],
    saved: {
      ...numbers,
      changed: false,
      changed_fields: [],
      edited_by_hand: isEditedByHand(numbers, source),
      fetched_at: source.fetched_at.toISOString(),
      food_item_id: food.id,
      name: food.name,
      page_status,
    },
    title: food.name,
    url: source.url,
  }
}
