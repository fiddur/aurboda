import type { RecentRecipe } from '@aurboda/api-spec'

import { listRecentRecipeRows, type RecentRecipeRow } from '../../db/food-item-recipe-sources.ts'

export const recentRecipeFromRow = ({
  default_unit,
  fetched_at,
  last_used_at,
  minimum_fields,
  ...row
}: RecentRecipeRow): RecentRecipe => ({
  ...row,
  calories_is_minimum: row.calories !== undefined && minimum_fields.includes('calories'),
  fetched_at: fetched_at.toISOString(),
  last_used_at: last_used_at?.toISOString(),
  unit: default_unit,
})

export const listRecentRecipes = async (user: string, limit: number): Promise<RecentRecipe[]> =>
  (await listRecentRecipeRows(user, limit)).map(recentRecipeFromRow)
