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
  /** Whether only the person's sign-in at the site could read it. */
  needs_connection: boolean
  /** Of the food's numbers as the last read left them. Absent when not known. */
  stored_numbers_hash?: string
  /**
   * How many of the recipe's ingredient lines there are to count, for a food whose numbers are worked out from them:
   * they are minimums while it has fewer ingredients.
   */
  ingredient_lines?: number
}

export type NewRecipeSource = Omit<RecipeSourceRow, 'needs_connection'> &
  Partial<Pick<RecipeSourceRow, 'needs_connection'>>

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
  'needs_connection',
  'stored_numbers_hash',
  'ingredient_lines',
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
  needs_connection: row.needs_connection as boolean,
  stored_numbers_hash: (row.stored_numbers_hash as string | null) ?? undefined,
  ingredient_lines: (row.ingredient_lines as number | null) ?? undefined,
})

export const insertRecipeSource = async (
  db: Queryable | string,
  { needs_connection = false, ...source }: NewRecipeSource,
): Promise<RecipeSourceRow> => {
  const input: RecipeSourceRow = { ...source, needs_connection }
  const result = await query(
    db,
    `INSERT INTO food_item_recipe_sources (${COLUMNS})
     VALUES (${COLUMN_NAMES.map((_, i) => `$${i + 1}`).join(', ')})
     RETURNING ${COLUMNS}`,
    COLUMN_NAMES.map((column) => input[column] ?? null),
  )
  return mapRow(result.rows[0])
}

/** Replaces the row after a new read. The old `url_key` stays when another recipe has the new one. */
export const updateRecipeSource = async (
  db: Queryable | string,
  source: RecipeSourceRow,
): Promise<RecipeSourceRow | null> => {
  const assignments = COLUMN_NAMES.map((column, i) =>
    column === 'url_key'
      ? `url_key = CASE WHEN EXISTS (
           SELECT 1 FROM food_item_recipe_sources other
            WHERE other.url_key = $${i + 1} AND other.food_item_id <> $1
         ) THEN food_item_recipe_sources.url_key ELSE $${i + 1} END`
      : `${column} = $${i + 1}`,
  )
  const result = await query(
    db,
    `UPDATE food_item_recipe_sources SET ${assignments.join(', ')}
      WHERE food_item_id = $1
      RETURNING ${COLUMNS}`,
    COLUMN_NAMES.map((column) => source[column] ?? null),
  )
  return result.rows.length > 0 ? mapRow(result.rows[0]) : null
}

/** Frees its address for another recipe. A real key has no fragment, so this one is never another address's. */
export const retireRecipeUrlKey = async (db: Queryable | string, foodItemId: string): Promise<void> => {
  await query(
    db,
    `UPDATE food_item_recipe_sources SET url_key = url_key || '#replaced-' || food_item_id
      WHERE food_item_id = $1`,
    [foodItemId],
  )
}

export const getRecipeSourceByFoodItemId = async (
  db: Queryable | string,
  foodItemId: string,
): Promise<RecipeSourceRow | null> => {
  const result = await query(db, `SELECT ${COLUMNS} FROM food_item_recipe_sources WHERE food_item_id = $1`, [
    foodItemId,
  ])
  return result.rows.length > 0 ? mapRow(result.rows[0]) : null
}

export type RecipeMinimums = Pick<RecipeSourceRow, 'ingredient_lines' | 'minimum_fields'>

/** What says which of the foods' values are minimums; a food for which nothing does is left out. */
export const getRecipeMinimumsByFoodItemIds = async (
  user: string,
  foodItemIds: string[],
): Promise<Map<string, RecipeMinimums>> => {
  if (foodItemIds.length === 0) return new Map()
  const result = await query(
    user,
    `SELECT food_item_id, minimum_fields, ingredient_lines FROM food_item_recipe_sources
      WHERE food_item_id = ANY($1::uuid[])
        AND (cardinality(minimum_fields) > 0 OR ingredient_lines IS NOT NULL)`,
    [foodItemIds],
  )
  return new Map(
    result.rows.map((row) => [
      row.food_item_id as string,
      {
        ingredient_lines: (row.ingredient_lines as number | null) ?? undefined,
        minimum_fields: row.minimum_fields as string[],
      },
    ]),
  )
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

/** The food items imported from these addresses, by `url_key`; an address that was not imported is left out. */
export const getFoodItemIdsByRecipeUrlKeys = async (
  db: Queryable | string,
  urlKeys: string[],
): Promise<Map<string, string>> => {
  if (urlKeys.length === 0) return new Map()
  const result = await query(
    db,
    'SELECT url_key, food_item_id FROM food_item_recipe_sources WHERE url_key = ANY($1::text[])',
    [urlKeys],
  )
  return new Map(result.rows.map((row) => [row.url_key as string, row.food_item_id as string]))
}

export interface RecentRecipeRow extends Pick<
  RecipeSourceRow,
  'fetched_at' | 'food_item_id' | 'host' | 'image_url' | 'minimum_fields' | 'nutrition_state' | 'url'
> {
  name: string
  default_quantity?: number
  default_unit?: string
  calories?: number
  last_used_at?: Date
  is_composite: boolean
}

/** The latest used first; a recipe that was never logged is placed by when it was read. */
export const listRecentRecipeRows = async (user: string, limit: number): Promise<RecentRecipeRow[]> => {
  const result = await query(
    user,
    `SELECT s.food_item_id, s.url, s.host, s.image_url, s.nutrition_state, s.minimum_fields, s.fetched_at,
            f.name, f.default_quantity, f.default_unit, f.calories, f.is_composite, used.last_used_at
       FROM food_item_recipe_sources s
       JOIN food_items f ON f.id = s.food_item_id
       LEFT JOIN LATERAL (
         SELECT MAX(m.time) AS last_used_at
           FROM meal_food_items mfi
           JOIN meals m ON m.id = mfi.meal_id
          WHERE mfi.food_item_id = s.food_item_id
       ) used ON TRUE
      ORDER BY COALESCE(used.last_used_at, s.fetched_at) DESC, f.name
      LIMIT $1`,
    [limit],
  )
  return result.rows.map((row) => ({
    calories: (row.calories as number | null) ?? undefined,
    default_quantity: (row.default_quantity as number | null) ?? undefined,
    default_unit: (row.default_unit as string | null) ?? undefined,
    fetched_at: row.fetched_at as Date,
    food_item_id: row.food_item_id as string,
    host: row.host as string,
    image_url: (row.image_url as string | null) ?? undefined,
    is_composite: row.is_composite as boolean,
    last_used_at: (row.last_used_at as Date | null) ?? undefined,
    minimum_fields: row.minimum_fields as string[],
    name: row.name as string,
    nutrition_state: row.nutrition_state as RecipeSourceNutritionState,
    url: row.url as string,
  }))
}
