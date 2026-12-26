/** Where a food item imported from a recipe page came from; one row per such food item. */

import type { RecipeFormat, RecipeSourceNutritionState } from '@aurboda/api-spec'

import type { Queryable } from './pool.ts'

import { query } from './connection.ts'

export interface RecipeSourceRow {
  food_item_id: string
  url: string
  url_key: string
  host: string
  site_recipe_id?: string
  format: RecipeFormat
  nutrition_state: RecipeSourceNutritionState
  minimum_fields: string[]
  image_url?: string
  servings_text?: string
  source_updated_at?: Date
  content_hash: string
  fetched_at: Date
}

export type RecipeIdentity = Pick<RecipeSourceRow, 'host' | 'site_recipe_id' | 'url_key'>

const COLUMN_NAMES = [
  'food_item_id',
  'url',
  'url_key',
  'host',
  'site_recipe_id',
  'format',
  'nutrition_state',
  'minimum_fields',
  'image_url',
  'servings_text',
  'source_updated_at',
  'content_hash',
  'fetched_at',
] as const satisfies readonly (keyof RecipeSourceRow)[]

const COLUMNS = COLUMN_NAMES.join(', ')

const mapRow = (row: Record<string, unknown>): RecipeSourceRow => ({
  food_item_id: row.food_item_id as string,
  url: row.url as string,
  url_key: row.url_key as string,
  host: row.host as string,
  site_recipe_id: (row.site_recipe_id as string | null) ?? undefined,
  format: row.format as RecipeFormat,
  nutrition_state: row.nutrition_state as RecipeSourceNutritionState,
  minimum_fields: row.minimum_fields as string[],
  image_url: (row.image_url as string | null) ?? undefined,
  servings_text: (row.servings_text as string | null) ?? undefined,
  source_updated_at: (row.source_updated_at as Date | null) ?? undefined,
  content_hash: row.content_hash as string,
  fetched_at: row.fetched_at as Date,
})

export const insertRecipeSource = async (
  db: Queryable | string,
  input: RecipeSourceRow,
): Promise<RecipeSourceRow> => {
  const result = await query(
    db,
    `INSERT INTO food_item_recipe_sources (${COLUMNS})
     VALUES (${COLUMN_NAMES.map((_, i) => `$${i + 1}`).join(', ')})
     RETURNING ${COLUMNS}`,
    COLUMN_NAMES.map((column) => input[column] ?? null),
  )
  return mapRow(result.rows[0])
}

export const getRecipeSourceByFoodItemId = async (
  user: string,
  foodItemId: string,
): Promise<RecipeSourceRow | null> => {
  const result = await query(
    user,
    `SELECT ${COLUMNS} FROM food_item_recipe_sources WHERE food_item_id = $1`,
    [foodItemId],
  )
  return result.rows.length > 0 ? mapRow(result.rows[0]) : null
}

/** The foods without minimum fields are left out. */
export const getMinimumFieldsByFoodItemIds = async (
  user: string,
  foodItemIds: string[],
): Promise<Map<string, string[]>> => {
  if (foodItemIds.length === 0) return new Map()
  const result = await query(
    user,
    `SELECT food_item_id, minimum_fields FROM food_item_recipe_sources
      WHERE food_item_id = ANY($1::uuid[]) AND cardinality(minimum_fields) > 0`,
    [foodItemIds],
  )
  return new Map(result.rows.map((row) => [row.food_item_id as string, row.minimum_fields as string[]]))
}

/** The recipe imported before: by its id at the site, which outlives a rename, else by its address. */
export const findRecipeSource = async (
  db: Queryable | string,
  { host, site_recipe_id, url_key }: RecipeIdentity,
): Promise<RecipeSourceRow | null> => {
  const result = await query(
    db,
    `SELECT ${COLUMNS} FROM food_item_recipe_sources
      WHERE (host = $1 AND site_recipe_id = $2) OR url_key = $3
      ORDER BY (host = $1 AND site_recipe_id IS NOT DISTINCT FROM $2) DESC
      LIMIT 1`,
    [host, site_recipe_id ?? null, url_key],
  )
  return result.rows.length > 0 ? mapRow(result.rows[0]) : null
}
