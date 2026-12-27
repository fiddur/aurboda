/** The recipe sites a person keeps in their list (docs/features/recipes.md). */

import type { RecipeSiteKind, RecipeSiteSearchKind } from '@aurboda/api-spec'

import type { Queryable } from './pool.ts'

import { query } from './connection.ts'

export interface RecipeSiteRow {
  id: string
  origin: string
  host: string
  name: string
  kind: RecipeSiteKind
  search_kind: RecipeSiteSearchKind | null
  sort_order: number
  created_at: Date
}

export type NewRecipeSite = Pick<RecipeSiteRow, 'host' | 'kind' | 'name' | 'origin' | 'search_kind'>

export type RecipeSitePatch = Partial<Pick<RecipeSiteRow, 'name' | 'sort_order'>>

export interface UnlistedRecipeHost {
  host: string
  recipe_count: number
  last_fetched_at: Date
}

const COLUMNS = 'id, origin, host, name, kind, search_kind, sort_order, created_at'

const mapRow = (row: Record<string, unknown>): RecipeSiteRow => ({
  created_at: row.created_at as Date,
  host: row.host as string,
  id: row.id as string,
  kind: row.kind as RecipeSiteKind,
  name: row.name as string,
  origin: row.origin as string,
  search_kind: row.search_kind as RecipeSiteSearchKind | null,
  sort_order: row.sort_order as number,
})

const firstRow = (rows: Record<string, unknown>[]): RecipeSiteRow | null =>
  rows.length > 0 ? mapRow(rows[0]) : null

export const listRecipeSites = async (db: Queryable | string): Promise<RecipeSiteRow[]> => {
  const result = await query(db, `SELECT ${COLUMNS} FROM recipe_sites ORDER BY sort_order, created_at, id`)
  return result.rows.map(mapRow)
}

export const getRecipeSiteById = async (db: Queryable | string, id: string): Promise<RecipeSiteRow | null> =>
  firstRow((await query(db, `SELECT ${COLUMNS} FROM recipe_sites WHERE id = $1`, [id])).rows)

export const getRecipeSiteByOrigin = async (
  db: Queryable | string,
  origin: string,
): Promise<RecipeSiteRow | null> =>
  firstRow((await query(db, `SELECT ${COLUMNS} FROM recipe_sites WHERE origin = $1`, [origin])).rows)

/** Places the site last. Null when its origin is already listed. */
export const insertRecipeSite = async (
  db: Queryable | string,
  { host, kind, name, origin, search_kind }: NewRecipeSite,
): Promise<RecipeSiteRow | null> => {
  const result = await query(
    db,
    `INSERT INTO recipe_sites (origin, host, name, kind, search_kind, sort_order)
     VALUES ($1, $2, $3, $4, $5, (SELECT COALESCE(MAX(sort_order) + 1, 0) FROM recipe_sites))
     ON CONFLICT (origin) DO NOTHING
     RETURNING ${COLUMNS}`,
    [origin, host, name, kind, search_kind],
  )
  return firstRow(result.rows)
}

export const updateRecipeSite = async (
  db: Queryable | string,
  id: string,
  { name, sort_order }: RecipeSitePatch,
): Promise<RecipeSiteRow | null> => {
  const result = await query(
    db,
    `UPDATE recipe_sites
        SET name = COALESCE($2, name), sort_order = COALESCE($3, sort_order)
      WHERE id = $1
      RETURNING ${COLUMNS}`,
    [id, name ?? null, sort_order ?? null],
  )
  return firstRow(result.rows)
}

export const deleteRecipeSite = async (db: Queryable | string, id: string): Promise<boolean> => {
  const result = await query(db, 'DELETE FROM recipe_sites WHERE id = $1', [id])
  return (result.rowCount ?? 0) > 0
}

/** The hosts recipes were imported from that are not in the list, with or without `www.`, the latest first. */
export const listUnlistedRecipeHosts = async (db: Queryable | string): Promise<UnlistedRecipeHost[]> => {
  const result = await query(
    db,
    `SELECT s.host, COUNT(*)::int AS recipe_count, MAX(s.fetched_at) AS last_fetched_at
       FROM food_item_recipe_sources s
      WHERE NOT EXISTS (
        SELECT 1 FROM recipe_sites r
         WHERE regexp_replace(r.origin, '^https://(www[.])?', '') = regexp_replace(s.host, '^www[.]', '')
      )
      GROUP BY s.host
      ORDER BY last_fetched_at DESC, s.host`,
  )
  return result.rows.map((row) => ({
    host: row.host as string,
    last_fetched_at: row.last_fetched_at as Date,
    recipe_count: row.recipe_count as number,
  }))
}
