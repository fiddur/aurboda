import type { TokenNeed } from '@aurboda/api-spec'

import type { ApiTokenRow, ApiTokensApi } from '../services/central-api-tokens.ts'

import { plainTokenHash, scopedTokenHash } from '../services/api-token-hash.ts'
import { type ApiTokenAuthDeps, createApiTokenAuth } from '../services/api-tokens.ts'

export interface StoredApiToken extends ApiTokenRow {
  token_hash: string
}

export type ApiTokenSeed = Partial<StoredApiToken> & { token: string; username: string }

/** The `api_tokens` table of the central database in memory, by the clock `now`. */
export const createFakeApiTokensDb = (now: () => Date = () => new Date()) => {
  const rows: StoredApiToken[] = []
  const calls = { find: 0, recorded: [] as { id: string; need: TokenNeed }[] }

  const insert = (row: Omit<StoredApiToken, 'created_at' | 'id'> & { created_at?: Date; id?: string }) => {
    const stored: StoredApiToken = {
      created_at: now(),
      id: `00000000-0000-4000-8000-${String(rows.length + 1).padStart(12, '0')}`,
      ...row,
    }
    rows.push(stored)
    return stored
  }

  const withoutHash = ({ token_hash: _hash, ...row }: StoredApiToken): ApiTokenRow => row

  const centralDb: ApiTokensApi = {
    createApiTokenWithinLimit: async (token, limit) => {
      if (rows.filter((row) => row.username === token.username).length >= limit) return undefined
      const scopes = token.scopes && [...token.scopes]
      return withoutHash(
        insert({ ...token, last_used_at: null, scopes, used_scopes: [], used_scopes_since: now() }),
      )
    },
    deleteApiToken: async (username, id) => {
      const index = rows.findIndex((row) => row.username === username && row.id === id)
      if (index < 0) return false
      rows.splice(index, 1)
      return true
    },
    findApiTokenByHash: async (hashes) => {
      calls.find += 1
      const row = rows.find((candidate) => hashes.includes(candidate.token_hash))
      if (!row) return null
      const { expires_at, id, last_used_at, scopes, used_scopes, username } = row
      return { expires_at, id, last_used_at, scopes, used_scopes, username }
    },
    listApiTokens: async (username) => rows.filter((row) => row.username === username).map(withoutHash),
    recordApiTokenUse: async (id, need) => {
      calls.recorded.push({ id, need })
      const row = rows.find((candidate) => candidate.id === id)
      if (!row) return
      row.used_scopes_since ??= row.last_used_at === null ? row.created_at : now()
      row.last_used_at = now()
      row.used_scopes = [...new Set([...(row.used_scopes ?? []), need])]
    },
    updateApiToken: async (username, id, patch) => {
      const row = rows.find((candidate) => candidate.username === username && candidate.id === id)
      if (!row) return undefined
      const before = withoutHash(row)
      if (patch.name !== undefined) row.name = patch.name
      if (patch.expires_at !== undefined) row.expires_at = patch.expires_at
      if (patch.scopes !== undefined) row.scopes = patch.scopes && [...patch.scopes]
      if (row.scopes !== null) row.token_hash = scopedTokenHash(row.token_hash)
      return { after: withoutHash(row), before }
    },
  }

  /** Stores a token as the server would, unless the seed says otherwise: full access, never expiring, never used. */
  const seed = ({ token, ...row }: ApiTokenSeed): StoredApiToken => {
    const plain = plainTokenHash(token)
    return insert({
      expires_at: null,
      last_used_at: null,
      name: 'A token',
      scopes: null,
      token_hash: row.scopes ? scopedTokenHash(plain) : plain,
      used_scopes: null,
      used_scopes_since: null,
      ...row,
    })
  }

  return { calls, centralDb, rows, seed }
}

/** The real resolver over tokens held in memory. */
export const createTestApiTokenAuth = (
  seeds: readonly ApiTokenSeed[],
  {
    isDeletedUser = () => false,
    now = () => new Date(),
  }: Partial<Pick<ApiTokenAuthDeps, 'isDeletedUser' | 'now'>> = {},
) => {
  const db = createFakeApiTokensDb(now)
  for (const token of seeds) db.seed(token)
  return { ...db, apiTokenAuth: createApiTokenAuth({ centralDb: db.centralDb, isDeletedUser, now }) }
}
