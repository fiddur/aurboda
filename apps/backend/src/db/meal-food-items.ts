/**
 * Meal ↔ Food Item junction table operations.
 *
 * Each junction row snapshots the canonical food item's nutrient values at
 * insertion time so historical totals stay frozen. Name, icon, and
 * sensitivity flags are resolved live against the canonical food item
 * (per-user `food_items` or central `shared_food_items`, with per-user
 * overrides) and the `food_item_sensitivities` junction at meal read time.
 *
 * `food_item_name` + `food_item_icon` still record the item's name and icon
 * as of writing, as a fallback for when the id resolves nowhere: a food item
 * hard-deleted without a merge re-pointer, or a central item missing from the
 * server a dump was restored into. Live resolution always wins. food_item_id
 * is a soft pointer across user and central DBs, so we never JOIN food_items
 * here.
 */

import { NUTRIENT_FIELD_NAMES } from '@aurboda/api-spec'

import type { MealFoodItemLink } from './types.ts'

import { query } from './connection.ts'

const JUNCTION_COLUMNS = [
  'id',
  'meal_id',
  'food_item_id',
  'food_item_name',
  'food_item_icon',
  'quantity',
  'unit',
  'food_item_portion_id',
  'portion_count',
  'sort_order',
  'minimum_fields',
  ...NUTRIENT_FIELD_NAMES,
].join(', ')

const mapJunctionRow = (row: Record<string, unknown>): MealFoodItemLink => {
  const link: Record<string, unknown> = {
    id: row.id,
    meal_id: row.meal_id,
    food_item_id: row.food_item_id,
    legacy_food_item_name: row.food_item_name ?? undefined,
    legacy_food_item_icon: row.food_item_icon ?? undefined,
    quantity: row.quantity ?? undefined,
    unit: row.unit ?? undefined,
    food_item_portion_id: (row.food_item_portion_id as string | null) ?? undefined,
    portion_count: (row.portion_count as number | null) ?? undefined,
    sort_order: row.sort_order ?? 0,
  }
  if (row.minimum_fields) link.minimum_fields = row.minimum_fields
  for (const field of NUTRIENT_FIELD_NAMES) {
    const val = row[field]
    if (val !== null && val !== undefined) link[field] = val
  }
  return link as unknown as MealFoodItemLink
}

export interface MealFoodItemInput {
  food_item_id: string
  /** Fallback label, see the module comment. */
  food_item_name?: string
  food_item_icon?: string
  quantity?: number
  unit?: string
  /** When set, ties this row to a food_item_portions entry. */
  food_item_portion_id?: string
  /** How many of `food_item_portion_id` were logged (e.g. 3 for "3 ruta"). */
  portion_count?: number
  sort_order?: number
  /** Nutrients whose snapshot value is a minimum. */
  minimum_fields?: string[]
  [nutrient: string]: string | number | string[] | undefined
}

export const getMealFoodItems = async (user: string, mealId: string): Promise<MealFoodItemLink[]> => {
  const result = await query(
    user,
    `SELECT ${JUNCTION_COLUMNS}
     FROM meal_food_items
     WHERE meal_id = $1
     ORDER BY sort_order`,
    [mealId],
  )
  return result.rows.map(mapJunctionRow)
}

export const setMealFoodItems = async (
  user: string,
  mealId: string,
  items: MealFoodItemInput[],
): Promise<void> => {
  await query(user, 'DELETE FROM meal_food_items WHERE meal_id = $1', [mealId])

  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const fields = [
      'meal_id',
      'food_item_id',
      'food_item_name',
      'food_item_icon',
      'quantity',
      'unit',
      'food_item_portion_id',
      'portion_count',
      'sort_order',
      'minimum_fields',
    ]
    const values: unknown[] = [
      mealId,
      item.food_item_id,
      item.food_item_name ?? null,
      item.food_item_icon ?? null,
      item.quantity ?? null,
      item.unit ?? null,
      item.food_item_portion_id ?? null,
      item.portion_count ?? null,
      item.sort_order ?? i,
      item.minimum_fields?.length ? item.minimum_fields : null,
    ]

    for (const field of NUTRIENT_FIELD_NAMES) {
      fields.push(field)
      values.push(item[field] ?? null)
    }

    const placeholders = values.map((_, j) => `$${j + 1}`).join(', ')
    await query(user, `INSERT INTO meal_food_items (${fields.join(', ')}) VALUES (${placeholders})`, values)
  }
}

/**
 * Find every distinct meal_id that has at least one junction row pointing at
 * the given food_item_id. Used by the re-snapshot flow to know which meals
 * to recompute when a food item's effective nutrients change.
 */
export const findMealsContainingFoodItem = async (user: string, foodItemId: string): Promise<string[]> => {
  const result = await query(
    user,
    'SELECT DISTINCT meal_id FROM meal_food_items WHERE food_item_id = $1 ORDER BY meal_id',
    [foodItemId],
  )
  return result.rows.map((row) => row.meal_id as string)
}

export const getMealFoodItemsBatch = async (
  user: string,
  mealIds: string[],
): Promise<Map<string, MealFoodItemLink[]>> => {
  if (mealIds.length === 0) return new Map()

  const placeholders = mealIds.map((_, i) => `$${i + 1}`).join(', ')
  const result = await query(
    user,
    `SELECT ${JUNCTION_COLUMNS}
     FROM meal_food_items
     WHERE meal_id IN (${placeholders})
     ORDER BY meal_id, sort_order`,
    mealIds,
  )

  const map = new Map<string, MealFoodItemLink[]>()
  for (const row of result.rows) {
    const link = mapJunctionRow(row)
    map.getOrInsert(link.meal_id, []).push(link)
  }
  return map
}
