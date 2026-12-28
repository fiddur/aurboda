import type { TokenNeed } from '@aurboda/api-spec'

import { LEGACY_FULL_USE, tokenScopesWiden } from '@aurboda/api-spec'

import type { Queryable } from '../db/pool.ts'

import { storedTokenHash } from './api-token-hash.ts'

/** Only a hash of a token is stored: the secret is shown to the user once, at creation. */
export const CREATE_API_TOKENS_TABLE = `
  CREATE TABLE IF NOT EXISTS api_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    username VARCHAR(255) NOT NULL,
    name VARCHAR(100) NOT NULL,
    token_hash CHAR(64) NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_used_at TIMESTAMPTZ
  )
`

export const CREATE_API_TOKENS_INDEX =
  'CREATE INDEX IF NOT EXISTS idx_api_tokens_username ON api_tokens (username)'

export const ALTER_API_TOKENS_COLUMNS = `
  ALTER TABLE api_tokens
    ADD COLUMN IF NOT EXISTS scopes TEXT[],
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS used_scopes TEXT[],
    ADD COLUMN IF NOT EXISTS used_scopes_since TIMESTAMPTZ
`

/** What a token may do and has done. `scopes` null, and nothing else, is full access. */
interface ApiTokenAccess {
  last_used_at: Date | null
  scopes: string[] | null
  expires_at: Date | null
  used_scopes: string[] | null
}

export interface ApiTokenRow extends ApiTokenAccess {
  id: string
  username: string
  name: string
  created_at: Date
  used_scopes_since: Date | null
}

export interface FoundApiToken extends ApiTokenAccess {
  id: string
  username: string
}

export interface NewApiToken {
  username: string
  name: string
  token_hash: string
  scopes: readonly string[] | null
  expires_at: Date | null
}

/** A field left out is unchanged. */
export interface ApiTokenPatch {
  name?: string
  scopes?: readonly string[] | null
  expires_at?: Date | null
}

export interface ExpiringApiToken {
  id: string
  username: string
  name: string
  expires_at: Date
}

export interface ExpiringApiTokensQuery {
  now: Date
  /** The last expiry to list; one at or before `now` has passed and is left out. */
  before: Date
  usedSince: Date
  /** Only tokens whose expiry is further than this from their creation. */
  minLifetimeMs: number
}

export interface ApiTokensApi {
  /** Resolves undefined, storing nothing, when the user already has `limit` tokens. */
  createApiTokenWithinLimit: (token: NewApiToken, limit: number) => Promise<ApiTokenRow | undefined>
  /** Newest first. */
  listApiTokens: (username: string) => Promise<ApiTokenRow[]>
  /** Only the user's own token; resolves false when there is none with that id. */
  deleteApiToken: (username: string, id: string) => Promise<boolean>
  /** Only the user's own token; resolves undefined when there is none with that id. */
  updateApiToken: (
    username: string,
    id: string,
    patch: ApiTokenPatch,
  ) => Promise<{ before: ApiTokenRow; after: ApiTokenRow } | undefined>
  /** The token stored under any of the hashes. */
  findApiTokenByHash: (hashes: readonly string[]) => Promise<FoundApiToken | null>
  recordApiTokenUse: (id: string, needs: readonly TokenNeed[]) => Promise<void>
  /** Resolves undefined when the token is gone. */
  findApiTokenExpiry: (id: string) => Promise<{ expires_at: Date | null } | undefined>
  /** Every user's, soonest first. A token without an expiry is never among them. */
  listExpiringApiTokens: (query: ExpiringApiTokensQuery) => Promise<ExpiringApiToken[]>
  /** Every user's; a token without an expiry always stays. Resolves to the number deleted. */
  deleteApiTokensExpiredBefore: (date: Date) => Promise<number>
}

const ROW_COLUMNS =
  'id, username, name, created_at, last_used_at, scopes, expires_at, used_scopes, used_scopes_since'

/** An undefined that slipped through as `scopes` would be stored as NULL, which is full access. */
const patched = <T>(value: T | undefined, current: T): T => (value === undefined ? current : value)

export const createApiTokensApi = (
  getClient: () => Promise<Queryable>,
  withTransaction: <T>(fn: (tx: Queryable) => Promise<T>) => Promise<T>,
): ApiTokensApi => ({
  // The lock serialises one user's creates: under READ COMMITTED a count alone would let
  // concurrent creates all see room for one more.
  createApiTokenWithinLimit: ({ username, name, token_hash, scopes, expires_at }, limit) =>
    withTransaction(async (tx) => {
      await tx.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`api_tokens:${username}`])
      const counted = await tx.query<{ count: number }>(
        'SELECT COUNT(*)::integer AS count FROM api_tokens WHERE username = $1',
        [username],
      )
      if ((counted.rows[0]?.count ?? 0) >= limit) return undefined
      const result = await tx.query<ApiTokenRow>(
        `INSERT INTO api_tokens (username, name, token_hash, scopes, expires_at, used_scopes, used_scopes_since)
         VALUES ($1, $2, $3, $4, $5, '{}', NOW()) RETURNING ${ROW_COLUMNS}`,
        [username, name, token_hash, scopes, expires_at],
      )
      return result.rows[0]!
    }),

  deleteApiToken: async (username, id) => {
    const client = await getClient()
    const result = await client.query('DELETE FROM api_tokens WHERE username = $1 AND id = $2', [
      username,
      id,
    ])
    return (result.rowCount ?? 0) > 0
  },

  deleteApiTokensExpiredBefore: async (date) => {
    const client = await getClient()
    const result = await client.query('DELETE FROM api_tokens WHERE expires_at < $1', [date])
    return result.rowCount ?? 0
  },

  findApiTokenByHash: async (hashes) => {
    const client = await getClient()
    const result = await client.query<FoundApiToken>(
      `SELECT id, username, last_used_at, scopes, expires_at, used_scopes
       FROM api_tokens WHERE token_hash = ANY($1)`,
      [hashes],
    )
    return result.rows[0] ?? null
  },

  findApiTokenExpiry: async (id) => {
    const client = await getClient()
    const result = await client.query<{ expires_at: Date | null }>(
      'SELECT expires_at FROM api_tokens WHERE id = $1',
      [id],
    )
    return result.rows[0]
  },

  listApiTokens: async (username) => {
    const client = await getClient()
    const result = await client.query<ApiTokenRow>(
      `SELECT ${ROW_COLUMNS} FROM api_tokens WHERE username = $1 ORDER BY created_at DESC, id`,
      [username],
    )
    return result.rows
  },

  listExpiringApiTokens: async ({ before, minLifetimeMs, now, usedSince }) => {
    const client = await getClient()
    const result = await client.query<ExpiringApiToken>(
      `SELECT id, username, name, expires_at FROM api_tokens
       WHERE expires_at > $1 AND expires_at <= $2
         AND last_used_at >= $3
         AND expires_at - created_at > $4 * INTERVAL '1 millisecond'
       ORDER BY expires_at, id`,
      [now, before, usedSince, minLifetimeMs],
    )
    return result.rows
  },

  // One statement, which PostgreSQL re-evaluates on the locked row, so concurrent first uses neither
  // lose nor double an entry. `used_scopes_since` is the creation only where nothing went unrecorded.
  // `full` says that something was not told apart, so what is known starts over from now.
  recordApiTokenUse: async (id, needs) => {
    const client = await getClient()
    await client.query(
      `UPDATE api_tokens SET
         last_used_at = NOW(),
         used_scopes_since = CASE
           WHEN $3 = ANY(used_scopes) THEN NOW()
           ELSE COALESCE(used_scopes_since, CASE WHEN last_used_at IS NULL THEN created_at ELSE NOW() END) END,
         used_scopes = CASE
           WHEN $3 = ANY(used_scopes) THEN $2::text[]
           ELSE COALESCE(used_scopes, '{}') || ARRAY(
             SELECT need FROM unnest($2::text[]) AS need WHERE need <> ALL(COALESCE(used_scopes, '{}'))) END
       WHERE id = $1`,
      [id, needs, LEGACY_FULL_USE],
    )
  },

  updateApiToken: (username, id, patch) =>
    withTransaction(async (tx) => {
      const found = await tx.query<ApiTokenRow & { token_hash: string }>(
        `SELECT ${ROW_COLUMNS}, token_hash FROM api_tokens WHERE username = $1 AND id = $2 FOR UPDATE`,
        [username, id],
      )
      if (!found.rows[0]) return undefined
      const { token_hash, ...before } = found.rows[0]
      const limits = {
        expires_at: patched(patch.expires_at, before.expires_at),
        scopes: patched(patch.scopes, before.scopes),
      }
      const updated = await tx.query<ApiTokenRow>(
        `UPDATE api_tokens SET name = $2, scopes = $3, expires_at = $4, token_hash = $5,
           used_scopes = CASE WHEN $6 OR ($7 AND expires_at <= NOW()) THEN '{}' ELSE used_scopes END,
           used_scopes_since = CASE WHEN $6 OR ($7 AND expires_at <= NOW()) THEN NOW() ELSE used_scopes_since END
         WHERE id = $1 RETURNING ${ROW_COLUMNS}`,
        [
          id,
          patched(patch.name, before.name),
          limits.scopes,
          limits.expires_at,
          storedTokenHash(token_hash, limits),
          // While it was not allowed to, what a token did not do says nothing of what it needs.
          tokenScopesWiden(before.scopes, limits.scopes),
          patch.expires_at !== undefined,
        ],
      )
      return { after: updated.rows[0]!, before }
    }),
})
