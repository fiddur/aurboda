/** Which food the person last chose for an ingredient of a recipe, by the ingredient's folded name. */

import type { Queryable } from './pool.ts'

import { query } from './connection.ts'

export interface IngredientFoodMatchRow {
  name_key: string
  /** A soft pointer: the food can be one of the shared library, or gone. */
  food_item_id: string
  /** One `measure` of the ingredient was `base_amount` of the food's `base_unit`. All three, or none. */
  measure?: string
  base_amount?: number
  base_unit?: string
}

const mapRow = (row: Record<string, unknown>): IngredientFoodMatchRow => ({
  base_amount: (row.base_amount as number | null) ?? undefined,
  base_unit: (row.base_unit as string | null) ?? undefined,
  food_item_id: row.food_item_id as string,
  measure: (row.measure as string | null) ?? undefined,
  name_key: row.name_key as string,
})

/** The latest choice for a name replaces the one before, also within `matches`. */
export const upsertIngredientFoodMatches = async (
  db: Queryable | string,
  matches: IngredientFoodMatchRow[],
): Promise<void> => {
  const latest = [...new Map(matches.map((match) => [match.name_key, match])).values()]
  if (latest.length === 0) return
  await query(
    db,
    `INSERT INTO ingredient_food_matches (name_key, food_item_id, measure, base_amount, base_unit)
     SELECT * FROM UNNEST($1::text[], $2::uuid[], $3::text[], $4::double precision[], $5::text[])
     ON CONFLICT (name_key) DO UPDATE SET
       food_item_id = EXCLUDED.food_item_id,
       measure = EXCLUDED.measure,
       base_amount = EXCLUDED.base_amount,
       base_unit = EXCLUDED.base_unit,
       last_used_at = NOW()`,
    [
      latest.map((match) => match.name_key),
      latest.map((match) => match.food_item_id),
      latest.map((match) => match.measure ?? null),
      latest.map((match) => match.base_amount ?? null),
      latest.map((match) => match.base_unit ?? null),
    ],
  )
}

/** By `name_key`; a name that was never matched is left out. */
export const getIngredientFoodMatches = async (
  db: Queryable | string,
  nameKeys: string[],
): Promise<Map<string, IngredientFoodMatchRow>> => {
  if (nameKeys.length === 0) return new Map()
  const result = await query(
    db,
    `SELECT name_key, food_item_id, measure, base_amount, base_unit
       FROM ingredient_food_matches WHERE name_key = ANY($1::text[])`,
    [nameKeys],
  )
  return new Map(result.rows.map((row) => [row.name_key as string, mapRow(row)]))
}
