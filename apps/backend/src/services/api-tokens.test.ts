import { describe, expect, test } from 'vitest'

import type { ApiTokenRow } from './central-api-tokens.ts'

import {
  API_TOKEN_PREFIX,
  type ApiTokensDeps,
  createApiToken,
  hashApiToken,
  isApiToken,
  listApiTokens,
  MAX_API_TOKENS_PER_USER,
  resolveApiToken,
  revokeApiToken,
} from './api-tokens.ts'

const NOW = new Date('2026-12-01T12:00:00Z')
const ID_A = '0b6c1f0e-3f7e-4a43-9a51-3c1d7d1f2a10'

interface StoredRow extends ApiTokenRow {
  token_hash: string
}

const fakeDeps = (initial: StoredRow[] = []) => {
  const rows = [...initial]
  const calls = { find: 0, touched: [] as string[] }
  let nextId = 1
  const deps: ApiTokensDeps = {
    centralDb: {
      createApiTokenWithinLimit: async ({ username, name, token_hash }, limit) => {
        if (rows.filter((r) => r.username === username).length >= limit) return undefined
        const row: StoredRow = {
          created_at: NOW,
          id: `00000000-0000-4000-8000-${String(nextId++).padStart(12, '0')}`,
          last_used_at: null,
          name,
          token_hash,
          username,
        }
        rows.push(row)
        return row
      },
      deleteApiToken: async (username, id) => {
        const index = rows.findIndex((r) => r.username === username && r.id === id)
        if (index < 0) return false
        rows.splice(index, 1)
        return true
      },
      findApiTokenByHash: async (tokenHash) => {
        calls.find += 1
        const row = rows.find((r) => r.token_hash === tokenHash)
        return row ? { id: row.id, last_used_at: row.last_used_at, username: row.username } : null
      },
      listApiTokens: async (username) => rows.filter((r) => r.username === username),
      touchApiToken: async (id) => {
        calls.touched.push(id)
      },
    },
    now: () => NOW,
  }
  return { calls, deps, rows }
}

const stored = (overrides: Partial<StoredRow> & { token: string }): StoredRow => {
  const { token, ...rest } = overrides
  return {
    created_at: NOW,
    id: ID_A,
    last_used_at: null,
    name: 'OwnTracks',
    token_hash: hashApiToken(token),
    username: 'alice',
    ...rest,
  }
}

describe('isApiToken', () => {
  test('is a prefix check', () => {
    expect(isApiToken(`${API_TOKEN_PREFIX}abc`)).toBe(true)
    expect(isApiToken('YWxpY2U=-abc-def')).toBe(false)
    expect(isApiToken('aur_at_abc')).toBe(false)
  })
})

describe('createApiToken', () => {
  test('answers a prefixed secret with 32 random bytes, and stores only its hash', async () => {
    const { deps, rows } = fakeDeps()
    const result = await createApiToken(deps, 'alice', 'OwnTracks')
    if (!result.ok) throw new Error('expected a token')
    expect(result.token.startsWith(API_TOKEN_PREFIX)).toBe(true)
    expect(Buffer.from(result.token.slice(API_TOKEN_PREFIX.length), 'base64url')).toHaveLength(32)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.token_hash).toBe(hashApiToken(result.token))
    expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(rows)).not.toContain(result.token)
    expect(result.api_token).toEqual({
      created_at: NOW.toISOString(),
      id: rows[0]!.id,
      last_used_at: null,
      name: 'OwnTracks',
    })
  })

  test('two tokens differ', async () => {
    const { deps } = fakeDeps()
    const a = await createApiToken(deps, 'alice', 'a')
    const b = await createApiToken(deps, 'alice', 'b')
    if (!a.ok || !b.ok) throw new Error('expected tokens')
    expect(a.token).not.toBe(b.token)
  })

  test('refuses at the cap, counting only the user’s own tokens', async () => {
    const { deps, rows } = fakeDeps()
    for (let i = 0; i < MAX_API_TOKENS_PER_USER; i++) await createApiToken(deps, 'alice', `t${i}`)
    expect(await createApiToken(deps, 'alice', 'one more')).toEqual({ ok: false, reason: 'too_many' })
    expect(rows).toHaveLength(MAX_API_TOKENS_PER_USER)
    expect((await createApiToken(deps, 'bob', 'mine')).ok).toBe(true)
  })
})

describe('listApiTokens', () => {
  test('serializes dates to ISO strings', async () => {
    const used = new Date('2026-11-30T08:00:00Z')
    const { deps } = fakeDeps([stored({ last_used_at: used, token: `${API_TOKEN_PREFIX}x` })])
    expect(await listApiTokens(deps, 'alice')).toEqual([
      { created_at: NOW.toISOString(), id: ID_A, last_used_at: used.toISOString(), name: 'OwnTracks' },
    ])
    expect(await listApiTokens(deps, 'bob')).toEqual([])
  })
})

describe('revokeApiToken', () => {
  test("revokes only the user's own token", async () => {
    const { deps, rows } = fakeDeps([stored({ token: `${API_TOKEN_PREFIX}x` })])
    expect(await revokeApiToken(deps, 'bob', ID_A)).toBe(false)
    expect(rows).toHaveLength(1)
    expect(await revokeApiToken(deps, 'alice', ID_A)).toBe(true)
    expect(rows).toHaveLength(0)
    expect(await revokeApiToken(deps, 'alice', ID_A)).toBe(false)
  })

  test('a non-UUID id is not found', async () => {
    const { deps } = fakeDeps()
    expect(await revokeApiToken(deps, 'alice', 'not-a-uuid')).toBe(false)
  })
})

describe('resolveApiToken', () => {
  const token = `${API_TOKEN_PREFIX}secret`

  test('finds the user and touches a never-used token', async () => {
    const { calls, deps } = fakeDeps([stored({ token })])
    expect(await resolveApiToken(deps, token)).toBe('alice')
    expect(calls.touched).toEqual([ID_A])
  })

  test('touches a token last used more than five minutes ago', async () => {
    const { calls, deps } = fakeDeps([stored({ last_used_at: new Date(NOW.getTime() - 6 * 60_000), token })])
    expect(await resolveApiToken(deps, token)).toBe('alice')
    expect(calls.touched).toEqual([ID_A])
  })

  test('does not touch a token used within five minutes', async () => {
    const { calls, deps } = fakeDeps([stored({ last_used_at: new Date(NOW.getTime() - 60_000), token })])
    expect(await resolveApiToken(deps, token)).toBe('alice')
    expect(calls.touched).toEqual([])
  })

  test('a failing touch does not fail the lookup', async () => {
    const { deps } = fakeDeps([stored({ token })])
    deps.centralDb.touchApiToken = async () => {
      throw new Error('central database unavailable')
    }
    const errors: unknown[] = []
    const original = console.error
    console.error = (...args: unknown[]) => errors.push(args)
    try {
      expect(await resolveApiToken(deps, token)).toBe('alice')
      await new Promise((resolve) => setImmediate(resolve))
    } finally {
      console.error = original
    }
    expect(errors).toHaveLength(1)
  })

  test('an unknown prefixed token is null', async () => {
    const { calls, deps } = fakeDeps([stored({ token })])
    expect(await resolveApiToken(deps, `${API_TOKEN_PREFIX}other`)).toBeNull()
    expect(calls.find).toBe(1)
  })

  test('a token without the prefix is null without a lookup', async () => {
    const { calls, deps } = fakeDeps([stored({ token })])
    expect(await resolveApiToken(deps, 'secret')).toBeNull()
    expect(calls.find).toBe(0)
  })
})
