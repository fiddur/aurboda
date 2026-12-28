import { LEGACY_FULL_USE, type TokenNeed, tokenScopesWiden } from '@aurboda/api-spec'

import type { ApiTokenRow, ApiTokensApi } from '../services/central-api-tokens.ts'

import { plainTokenHash, storedTokenHash } from '../services/api-token-hash.ts'
import { type ApiTokenAuthDeps, createApiTokenAuth } from '../services/api-tokens.ts'

export interface StoredApiToken extends ApiTokenRow {
  token_hash: string
}

export type ApiTokenSeed = Partial<StoredApiToken> & { token: string; username: string }

/** The `api_tokens` table of the central database in memory, by the clock `now`. */
export const createFakeApiTokensDb = (now: () => Date = () => new Date()) => {
  const rows: StoredApiToken[] = []
  const calls = { find: 0, recorded: [] as { id: string; needs: readonly TokenNeed[] }[] }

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

  const centralDb: Omit<
    ApiTokensApi,
    'deleteApiTokensExpiredBefore' | 'findApiTokenExpiry' | 'listExpiringApiTokens'
  > = {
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
    recordApiTokenUse: async (id, needs) => {
      calls.recorded.push({ id, needs })
      const row = rows.find((candidate) => candidate.id === id)
      if (!row) return
      const startsOver = (row.used_scopes ?? []).includes(LEGACY_FULL_USE)
      if (startsOver) row.used_scopes_since = now()
      row.used_scopes_since ??= row.last_used_at === null ? row.created_at : now()
      row.last_used_at = now()
      row.used_scopes = startsOver ? [...needs] : [...new Set([...(row.used_scopes ?? []), ...needs])]
    },
    updateApiToken: async (username, id, patch) => {
      const row = rows.find((candidate) => candidate.username === username && candidate.id === id)
      if (!row) return undefined
      const before = withoutHash(row)
      if (patch.name !== undefined) row.name = patch.name
      if (patch.expires_at !== undefined) row.expires_at = patch.expires_at
      if (patch.scopes !== undefined) row.scopes = patch.scopes && [...patch.scopes]
      row.token_hash = storedTokenHash(row.token_hash, row)
      const isRenewed =
        patch.expires_at !== undefined && before.expires_at !== null && before.expires_at <= now()
      if (isRenewed || tokenScopesWiden(before.scopes, row.scopes)) {
        row.used_scopes = []
        row.used_scopes_since = now()
      }
      return { after: withoutHash(row), before }
    },
  }

  /** Stores a token as the server would, unless the seed says otherwise: full access, never expiring, never used. */
  const seed = ({ expires_at = null, scopes = null, token, ...row }: ApiTokenSeed): StoredApiToken =>
    insert({
      expires_at,
      last_used_at: null,
      name: 'A token',
      scopes,
      token_hash: storedTokenHash(plainTokenHash(token), { expires_at, scopes }),
      used_scopes: null,
      used_scopes_since: null,
      ...row,
    })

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
