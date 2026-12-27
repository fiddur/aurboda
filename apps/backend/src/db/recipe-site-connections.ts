/** The person's sign-ins to Byggvir collections, one per recipe site (docs/features/recipes.md). */

import type { Queryable } from './pool.ts'

import { query } from './connection.ts'

export interface RecipeSiteConnectionRow {
  site_id: string
  client_id: string
  token_endpoint: string
  revocation_endpoint?: string
  access_token: string
  refresh_token?: string
  expires_at?: Date
  scope: string
  connected_at: Date
  needs_sign_in: boolean
}

export type NewRecipeSiteConnection = Omit<RecipeSiteConnectionRow, 'needs_sign_in'>

export type RecipeSiteTokens = Pick<RecipeSiteConnectionRow, 'access_token' | 'expires_at' | 'refresh_token'>

export type RecipeSiteConnectionState = Pick<
  RecipeSiteConnectionRow,
  'connected_at' | 'needs_sign_in' | 'site_id'
>

const COLUMNS =
  'site_id, client_id, token_endpoint, revocation_endpoint, access_token, refresh_token, expires_at, scope, connected_at, needs_sign_in'

const mapRow = (row: Record<string, unknown>): RecipeSiteConnectionRow => ({
  access_token: row.access_token as string,
  client_id: row.client_id as string,
  connected_at: row.connected_at as Date,
  expires_at: (row.expires_at as Date | null) ?? undefined,
  needs_sign_in: row.needs_sign_in as boolean,
  refresh_token: (row.refresh_token as string | null) ?? undefined,
  revocation_endpoint: (row.revocation_endpoint as string | null) ?? undefined,
  scope: row.scope as string,
  site_id: row.site_id as string,
  token_endpoint: row.token_endpoint as string,
})

export const getRecipeSiteConnection = async (
  db: Queryable | string,
  siteId: string,
): Promise<RecipeSiteConnectionRow | null> => {
  const result = await query(db, `SELECT ${COLUMNS} FROM recipe_site_connections WHERE site_id = $1`, [
    siteId,
  ])
  return result.rows.length > 0 ? mapRow(result.rows[0]) : null
}

/** Without the tokens, for showing. */
export const listRecipeSiteConnectionStates = async (
  db: Queryable | string,
): Promise<RecipeSiteConnectionState[]> => {
  const result = await query(db, 'SELECT site_id, connected_at, needs_sign_in FROM recipe_site_connections')
  return result.rows.map((row) => ({
    connected_at: row.connected_at as Date,
    needs_sign_in: row.needs_sign_in as boolean,
    site_id: row.site_id as string,
  }))
}

/** Stores a completed sign-in, in place of a former one. */
export const storeRecipeSiteConnection = async (
  db: Queryable | string,
  connection: NewRecipeSiteConnection,
): Promise<void> => {
  await query(
    db,
    `INSERT INTO recipe_site_connections (${COLUMNS})
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, false)
     ON CONFLICT (site_id) DO UPDATE SET
       client_id = EXCLUDED.client_id,
       token_endpoint = EXCLUDED.token_endpoint,
       revocation_endpoint = EXCLUDED.revocation_endpoint,
       access_token = EXCLUDED.access_token,
       refresh_token = EXCLUDED.refresh_token,
       expires_at = EXCLUDED.expires_at,
       scope = EXCLUDED.scope,
       connected_at = EXCLUDED.connected_at,
       needs_sign_in = false`,
    [
      connection.site_id,
      connection.client_id,
      connection.token_endpoint,
      connection.revocation_endpoint ?? null,
      connection.access_token,
      connection.refresh_token ?? null,
      connection.expires_at ?? null,
      connection.scope,
      connection.connected_at,
    ],
  )
}

/** Stores what a refresh with `usedRefreshToken` gave. False when the row holds another one by now, or is gone. */
export const storeRefreshedRecipeSiteTokens = async (
  db: Queryable | string,
  siteId: string,
  usedRefreshToken: string,
  { access_token, expires_at, refresh_token }: RecipeSiteTokens,
): Promise<boolean> => {
  const result = await query(
    db,
    `UPDATE recipe_site_connections
        SET access_token = $3, refresh_token = $4, expires_at = $5, needs_sign_in = false
      WHERE site_id = $1 AND refresh_token = $2`,
    [siteId, usedRefreshToken, access_token, refresh_token ?? null, expires_at ?? null],
  )
  return (result.rowCount ?? 0) > 0
}

/** Only while the row still holds `accessToken`, so a new sign-in or a refresh meanwhile is not marked. */
export const markRecipeSiteNeedsSignIn = async (
  db: Queryable | string,
  siteId: string,
  accessToken: string,
): Promise<boolean> => {
  const result = await query(
    db,
    'UPDATE recipe_site_connections SET needs_sign_in = true WHERE site_id = $1 AND access_token = $2',
    [siteId, accessToken],
  )
  return (result.rowCount ?? 0) > 0
}

/** Answers the row as it was, or null when there was none. */
export const deleteRecipeSiteConnection = async (
  db: Queryable | string,
  siteId: string,
): Promise<RecipeSiteConnectionRow | null> => {
  const result = await query(
    db,
    `DELETE FROM recipe_site_connections WHERE site_id = $1 RETURNING ${COLUMNS}`,
    [siteId],
  )
  return result.rows.length > 0 ? mapRow(result.rows[0]) : null
}
