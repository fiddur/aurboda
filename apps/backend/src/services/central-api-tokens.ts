import type { Queryable } from '../db/pool.ts'

/** Only the SHA-256 of a token is stored: the secret is shown to the user once, at creation. */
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

export interface ApiTokenRow {
  id: string
  username: string
  name: string
  created_at: Date
  last_used_at: Date | null
}

export interface ApiTokenOwner {
  id: string
  username: string
  last_used_at: Date | null
}

export interface ApiTokensApi {
  createApiToken: (token: { username: string; name: string; token_hash: string }) => Promise<ApiTokenRow>
  /** Newest first. */
  listApiTokens: (username: string) => Promise<ApiTokenRow[]>
  countApiTokens: (username: string) => Promise<number>
  /** Only the user's own token; resolves false when there is none with that id. */
  deleteApiToken: (username: string, id: string) => Promise<boolean>
  findApiTokenByHash: (tokenHash: string) => Promise<ApiTokenOwner | null>
  touchApiToken: (id: string) => Promise<void>
}

const ROW_COLUMNS = 'id, username, name, created_at, last_used_at'

export const createApiTokensApi = (getClient: () => Promise<Queryable>): ApiTokensApi => ({
  countApiTokens: async (username) => {
    const client = await getClient()
    const result = await client.query<{ count: number }>(
      'SELECT COUNT(*)::integer AS count FROM api_tokens WHERE username = $1',
      [username],
    )
    return result.rows[0]?.count ?? 0
  },

  createApiToken: async ({ username, name, token_hash }) => {
    const client = await getClient()
    const result = await client.query<ApiTokenRow>(
      `INSERT INTO api_tokens (username, name, token_hash) VALUES ($1, $2, $3) RETURNING ${ROW_COLUMNS}`,
      [username, name, token_hash],
    )
    return result.rows[0]!
  },

  deleteApiToken: async (username, id) => {
    const client = await getClient()
    const result = await client.query('DELETE FROM api_tokens WHERE username = $1 AND id = $2', [
      username,
      id,
    ])
    return (result.rowCount ?? 0) > 0
  },

  findApiTokenByHash: async (tokenHash) => {
    const client = await getClient()
    const result = await client.query<ApiTokenOwner>(
      'SELECT id, username, last_used_at FROM api_tokens WHERE token_hash = $1',
      [tokenHash],
    )
    return result.rows[0] ?? null
  },

  listApiTokens: async (username) => {
    const client = await getClient()
    const result = await client.query<ApiTokenRow>(
      `SELECT ${ROW_COLUMNS} FROM api_tokens WHERE username = $1 ORDER BY created_at DESC, id`,
      [username],
    )
    return result.rows
  },

  touchApiToken: async (id) => {
    const client = await getClient()
    await client.query('UPDATE api_tokens SET last_used_at = NOW() WHERE id = $1', [id])
  },
})
