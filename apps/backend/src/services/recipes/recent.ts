import type { RecentRecipe } from '@aurboda/api-spec'

import { listRecentRecipeRows, type RecentRecipeRow } from '../../db/food-item-recipe-sources.ts'
import { getFoodItemsByIds } from '../../db/food-items.ts'
import { getMinimumFieldsByFood } from '../food-items.ts'

/** `minimumFields` are those of a composite, which follow its ingredients and not the page. */
export const recentRecipeFromRow = (
  { fetched_at, is_composite: _, last_used_at, minimum_fields, ...row }: RecentRecipeRow,
  minimumFields = minimum_fields,
): RecentRecipe => ({
  ...row,
  calories_is_minimum: row.calories !== undefined && minimumFields.includes('calories'),
  fetched_at: fetched_at.toISOString(),
  last_used_at: last_used_at?.toISOString(),
})

export const listRecentRecipes = async (user: string, limit: number): Promise<RecentRecipe[]> => {
  const rows = await listRecentRecipeRows(user, limit)
  const compositeIds = rows.filter((row) => row.is_composite).map((row) => row.food_item_id)
  const composites = await getFoodItemsByIds(user, compositeIds)
  const minimums = await getMinimumFieldsByFood(user, [...composites.values()])
  return rows.map((row) => recentRecipeFromRow(row, minimums.get(row.food_item_id)))
}
