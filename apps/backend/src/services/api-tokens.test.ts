import {
  type CreateApiTokenBody,
  sourceTokenScopes,
  type TokenNeed,
  type UpdateApiTokenBody,
} from '@aurboda/api-spec'
import { describe, expect, test, vi } from 'vitest'

import {
  type ApiTokenSeed,
  createFakeApiTokensDb,
  createTestApiTokenAuth,
} from '../test/fake-api-tokens-db.ts'
import { limitedTokenHash, plainTokenHash } from './api-token-hash.ts'
import {
  API_TOKEN_EXPIRED_MESSAGE,
  API_TOKEN_PREFIX,
  apiTokenScopeMessage,
  apiTokenToolMessage,
  createApiToken,
  isApiToken,
  listApiTokens,
  MAX_API_TOKENS_PER_USER,
  revokeApiToken,
  updateApiToken,
} from './api-tokens.ts'

const NOW = new Date('2026-12-01T12:00:00Z')
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const at = (offset: number) => new Date(NOW.getTime() + offset)
const ID_A = '0b6c1f0e-3f7e-4a43-9a51-3c1d7d1f2a10'
const TOKEN = `${API_TOKEN_PREFIX}secret`

const setup = (seeds: ApiTokenSeed[] = []) => {
  const db = createFakeApiTokensDb(() => NOW)
  for (const token of seeds) db.seed(token)
  return { ...db, deps: { centralDb: db.centralDb, isAdmin: async () => false, now: () => NOW } }
}

type Deps = ReturnType<typeof setup>['deps']

const created = async (deps: Deps, body: CreateApiTokenBody = { name: 'OwnTracks' }) => {
  const result = await createApiToken(deps, 'alice', body)
  if (!result.ok) throw new Error(`expected a token, got ${result.reason}`)
  return result
}

const updated = async (deps: Deps, id: string, body: UpdateApiTokenBody) => {
  const result = await updateApiToken(deps, 'alice', id, body)
  if (!result.ok) throw new Error(`expected a change, got ${result.reason}`)
  return result
}

describe('isApiToken', () => {
  test('is a prefix check', () => {
    expect(isApiToken(`${API_TOKEN_PREFIX}abc`)).toBe(true)
    expect(isApiToken('YWxpY2U=-abc-def')).toBe(false)
    expect(isApiToken('aur_at_abc')).toBe(false)
  })
})

describe('createApiToken', () => {
  test('answers a prefixed secret with 32 random bytes, and stores a full token under its plain hash', async () => {
    const { deps, rows } = setup()
    const { api_token, token } = await created(deps)
    expect(token.startsWith(API_TOKEN_PREFIX)).toBe(true)
    expect(Buffer.from(token.slice(API_TOKEN_PREFIX.length), 'base64url')).toHaveLength(32)
    expect(rows).toHaveLength(1)
    expect(rows[0]!.token_hash).toBe(plainTokenHash(token))
    expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/)
    expect(JSON.stringify(rows)).not.toContain(token)
    expect(api_token).toEqual({
      created_at: NOW.toISOString(),
      expired: false,
      expires_at: null,
      id: rows[0]!.id,
      last_used_at: null,
      name: 'OwnTracks',
      scopes: null,
      used_scopes: [],
      used_scopes_since: NOW.toISOString(),
    })
  })

  test('stores a scoped token under the form a version before scopes never looks up', async () => {
    const { deps, rows } = setup()
    const { api_token, token } = await created(deps, { name: 'Phone', scopes: ['source:owntracks'] })
    expect(rows[0]!.token_hash).toBe(limitedTokenHash(plainTokenHash(token)))
    expect(api_token.scopes).toEqual(['source:owntracks'])
  })

  test('and a full token with an expiry too, which that version would not see pass', async () => {
    const { deps, rows } = setup()
    const { api_token, token } = await created(deps, {
      expires_at: at(24 * HOUR).toISOString(),
      name: 'Script',
    })
    expect(rows[0]!.token_hash).toBe(limitedTokenHash(plainTokenHash(token)))
    expect(api_token.scopes).toBeNull()
  })

  test('null scopes and a null expiry are the same as leaving them out', async () => {
    const { deps, rows } = setup()
    const { api_token, token } = await created(deps, { expires_at: null, name: 'Script', scopes: null })
    expect(rows[0]).toMatchObject({ expires_at: null, scopes: null, token_hash: plainTokenHash(token) })
    expect(api_token).toMatchObject({ expired: false, expires_at: null, scopes: null })
  })

  test('two tokens differ', async () => {
    const { deps } = setup()
    expect((await created(deps)).token).not.toBe((await created(deps)).token)
  })

  test('refuses at the cap, counting only the user’s own tokens', async () => {
    const { deps, rows } = setup()
    for (let i = 0; i < MAX_API_TOKENS_PER_USER; i++) await created(deps, { name: `t${i}` })
    expect(await createApiToken(deps, 'alice', { name: 'one more' })).toEqual({
      ok: false,
      reason: 'too_many',
    })
    expect(rows).toHaveLength(MAX_API_TOKENS_PER_USER)
    expect((await createApiToken(deps, 'bob', { name: 'mine' })).ok).toBe(true)
  })
})

const TOO_SOON = 'The expiry has to be at least an hour from now.'
const TOO_LATE = 'The expiry can be at most 10 years from now. Leave it out for a token that never expires.'

describe.each(['create', 'update'] as const)('the bounds of the expiry on %s', (action) => {
  const attempt = async (expires_at: string) => {
    const { deps, rows, seed } = setup()
    if (action === 'create') {
      return { result: await createApiToken(deps, 'alice', { expires_at, name: 'x' }), rows }
    }
    const { id } = seed({ token: TOKEN, username: 'alice' })
    return { result: await updateApiToken(deps, 'alice', id, { expires_at }), rows }
  }

  test.each([
    ['in the past', at(-HOUR).toISOString(), TOO_SOON],
    ['59 minutes ahead', at(59 * MINUTE).toISOString(), TOO_SOON],
    ['a millisecond past 10 years', '2036-12-01T12:00:00.001Z', TOO_LATE],
    ['a mistyped year', '3026-12-01T12:00:00Z', TOO_LATE],
    ['no date at all', 'soon', TOO_SOON],
  ])('refuses one %s, storing nothing', async (_name, expiresAt, message) => {
    const { result, rows } = await attempt(expiresAt)
    expect(result).toEqual({ message, ok: false, reason: 'bad_expiry' })
    expect(rows.filter((row) => row.expires_at !== null)).toEqual([])
  })

  test.each([
    ['an hour', at(HOUR).toISOString()],
    ['10 years', '2036-12-01T12:00:00.000Z'],
  ])('takes one %s ahead', async (_name, expiresAt) => {
    const { result, rows } = await attempt(expiresAt)
    expect(result).toMatchObject({ api_token: { expired: false, expires_at: expiresAt }, ok: true })
    expect(rows[0]!.expires_at?.toISOString()).toBe(expiresAt)
  })
})

describe('listApiTokens', () => {
  test('serializes dates to ISO strings, and a row from before the columns as a full token', async () => {
    const used = new Date('2026-11-30T08:00:00Z')
    const { deps } = setup([
      { id: ID_A, last_used_at: used, name: 'OwnTracks', token: TOKEN, username: 'alice' },
    ])
    expect(await listApiTokens(deps, 'alice')).toEqual([
      {
        created_at: NOW.toISOString(),
        expired: false,
        expires_at: null,
        id: ID_A,
        last_used_at: used.toISOString(),
        name: 'OwnTracks',
        scopes: null,
        used_scopes: [],
        used_scopes_since: null,
      },
    ])
    expect(await listApiTokens(deps, 'bob')).toEqual([])
  })

  test('keeps listing an expired token, saying so', async () => {
    const { deps } = setup([
      { expires_at: NOW, name: 'now', token: `${TOKEN}1`, username: 'alice' },
      { expires_at: at(1), name: 'in a moment', token: `${TOKEN}2`, username: 'alice' },
    ])
    expect((await listApiTokens(deps, 'alice')).map(({ expired, name }) => [name, expired])).toEqual([
      ['now', true],
      ['in a moment', false],
    ])
  })
})

describe('the answers', () => {
  test('neither list, create nor update contains a hash', async () => {
    const { centralDb, deps, rows } = setup()
    // A row that carries its hash after all, as a widened query would hand it over.
    const leaky = {
      ...deps,
      centralDb: {
        ...centralDb,
        createApiTokenWithinLimit: async (
          ...args: Parameters<typeof centralDb.createApiTokenWithinLimit>
        ) => {
          await centralDb.createApiTokenWithinLimit(...args)
          return rows.at(-1)
        },
        listApiTokens: async () => rows,
        updateApiToken: async (...args: Parameters<typeof centralDb.updateApiToken>) => {
          const result = await centralDb.updateApiToken(...args)
          return result && { after: rows[0]!, before: { ...rows[0]!, ...result.before } }
        },
      },
    }
    const { api_token, token } = await created(leaky, { name: 'Phone', scopes: ['source:owntracks'] })
    const { changes, api_token: changed } = await updated(leaky, api_token.id, { name: 'Tablet' })
    const answers = JSON.stringify([api_token, changed, changes, await listApiTokens(leaky, 'alice')])
    expect(answers).toContain('Tablet')
    for (const secret of ['token_hash', 'v2:', plainTokenHash(token), token]) {
      expect(answers).not.toContain(secret)
    }
  })
})

describe('updateApiToken', () => {
  const seeded = (row: Partial<ApiTokenSeed> = {}) =>
    setup([{ id: ID_A, name: 'Phone', token: TOKEN, username: 'alice', ...row }])

  test('a field left out is unchanged', async () => {
    const { deps, rows } = seeded({ expires_at: at(24 * HOUR), scopes: ['source:owntracks'] })
    const { api_token, changes } = await updated(deps, ID_A, { name: 'Tablet' })
    expect(api_token).toMatchObject({
      expires_at: at(24 * HOUR).toISOString(),
      name: 'Tablet',
      scopes: ['source:owntracks'],
    })
    expect(changes).toEqual({ name: { from: 'Phone', to: 'Tablet' } })
    expect(rows[0]!.token_hash).toBe(limitedTokenHash(plainTokenHash(TOKEN)))
  })

  test('null clears the scope and the expiry', async () => {
    const { deps } = seeded({ expires_at: at(24 * HOUR), scopes: ['source:owntracks'] })
    const { api_token, changes } = await updated(deps, ID_A, { expires_at: null, scopes: null })
    expect(api_token).toMatchObject({ expires_at: null, name: 'Phone', scopes: null })
    expect(changes).toEqual({
      expires_at: { from: at(24 * HOUR).toISOString(), to: null },
      scopes: { from: ['source:owntracks'], to: null },
    })
  })

  test('limits a full token', async () => {
    const { deps } = seeded()
    const { changes } = await updated(deps, ID_A, { scopes: ['source:scrobbles'] })
    expect(changes).toEqual({ scopes: { from: null, to: ['source:scrobbles'] } })
  })

  test('renaming keeps the plain hash; an expiry moves the token to the other form, for good', async () => {
    const { deps, rows } = seeded()
    await updated(deps, ID_A, { name: 'Tablet' })
    expect(rows[0]!.token_hash).toBe(plainTokenHash(TOKEN))
    await updated(deps, ID_A, { expires_at: at(24 * HOUR).toISOString() })
    expect(rows[0]!.token_hash).toBe(limitedTokenHash(plainTokenHash(TOKEN)))
    await updated(deps, ID_A, { expires_at: null })
    expect(rows[0]!.token_hash).toBe(limitedTokenHash(plainTokenHash(TOKEN)))
  })

  test('renews an expired token', async () => {
    const { deps } = seeded({ expires_at: at(-HOUR) })
    const { api_token } = await updated(deps, ID_A, { expires_at: at(24 * HOUR).toISOString() })
    expect(api_token.expired).toBe(false)
  })

  test('changes lists only what changed', async () => {
    const { deps } = seeded({ expires_at: at(24 * HOUR), scopes: ['source:owntracks'] })
    const { changes } = await updated(deps, ID_A, {
      expires_at: '2026-12-02T12:00:00Z',
      name: 'Phone',
      scopes: ['source:owntracks'],
    })
    expect(changes).toEqual({})
  })

  test("another user's id and a non-UUID are not found", async () => {
    const { deps, rows } = seeded()
    for (const [user, id] of [
      ['bob', ID_A],
      ['alice', 'not-a-uuid'],
      ['alice', '0b6c1f0e-3f7e-4a43-9a51-3c1d7d1f2a11'],
    ] as const) {
      expect(await updateApiToken(deps, user, id, { name: 'Mine now' })).toEqual({
        ok: false,
        reason: 'not_found',
      })
    }
    expect(rows[0]!.name).toBe('Phone')
  })
})

describe('revokeApiToken', () => {
  test("revokes only the user's own token", async () => {
    const { deps, rows } = setup([{ id: ID_A, token: TOKEN, username: 'alice' }])
    expect(await revokeApiToken(deps, 'bob', ID_A)).toBe(false)
    expect(rows).toHaveLength(1)
    expect(await revokeApiToken(deps, 'alice', ID_A)).toBe(true)
    expect(rows).toHaveLength(0)
    expect(await revokeApiToken(deps, 'alice', ID_A)).toBe(false)
  })

  test('a non-UUID id is not found', async () => {
    const { deps } = setup()
    expect(await revokeApiToken(deps, 'alice', 'not-a-uuid')).toBe(false)
  })
})

describe('apiTokenScopeMessage', () => {
  test('names what the token is for, and nothing for a scope it does not know', () => {
    expect(apiTokenScopeMessage(['source:scrobbles'], 'read')).toBe(
      'This API token is only for scrobbler apps and is refused here. Create another token in Settings under API tokens.',
    )
    for (const scopes of [[], ['read'], ['constructor']]) {
      expect(apiTokenScopeMessage(scopes, 'write:food')).toBe(
        'This API token is limited and may not do this. It needs "Change meals and food items" (write:food). Change the token, or create another, in Settings under API tokens.',
      )
      expect(apiTokenScopeMessage(scopes, 'account')).toBe(
        'This API token is limited and may not do this. It needs "Read and change all your data" (account). Change the token, or create another, in Settings under API tokens.',
      )
      expect(apiTokenScopeMessage(scopes, 'unlisted')).toBe(
        'This API token is limited, and this needs a signed-in session.',
      )
    }
  })
})

test('a token that lacks admin is told what is true for someone who is no admin too', () => {
  expect(apiTokenScopeMessage(['read'], 'admin')).toBe(
    'This API token is limited and may not do this. It needs "Run this server" (admin), which only an admin can give a token, in Settings under API tokens.',
  )
})

describe('apiTokenToolMessage', () => {
  test('says of a tool no scope opens that a token without scopes may call it', () => {
    expect(apiTokenToolMessage(['account'], 'unlisted')).toBe(
      'This API token is limited, and no scope opens this tool: it needs a token without scopes.',
    )
    expect(apiTokenToolMessage(['read'], 'write:food')).toBe(apiTokenScopeMessage(['read'], 'write:food'))
  })
})

describe('createApiTokenAuth', () => {
  const NEEDS: TokenNeed[] = [...sourceTokenScopes, 'read', 'write:food', 'admin', 'account', 'unlisted']
  const authFor = (seed: Partial<ApiTokenSeed> = {}, isDeletedUser?: (user: string) => boolean) =>
    createTestApiTokenAuth([{ id: ID_A, token: TOKEN, username: 'alice', ...seed }], {
      isDeletedUser,
      now: () => NOW,
    })
  const accepted = { outcome: 'accepted', scopes: null, user: 'alice' }
  const expired = {
    message: API_TOKEN_EXPIRED_MESSAGE,
    outcome: 'refused',
    reason: 'expired',
    status: 401,
  }
  const wrongScope = (scopes: string[], need: TokenNeed) => ({
    message: apiTokenScopeMessage(scopes, need),
    outcome: 'refused',
    reason: 'wrong_scope',
    status: 403,
  })

  test.each(NEEDS)('a full token is accepted for %s, and an expired one is not', async (need) => {
    expect(await authFor().apiTokenAuth.authorize(TOKEN, need)).toEqual(accepted)
    expect(await authFor({ expires_at: at(HOUR) }).apiTokenAuth.authorize(TOKEN, need)).toEqual(accepted)
    expect(await authFor({ expires_at: at(-HOUR) }).apiTokenAuth.authorize(TOKEN, need)).toEqual(expired)
  })

  test.each(sourceTokenScopes)('a token for %s is accepted for that alone', async (scope) => {
    for (const need of NEEDS) {
      expect(await authFor({ scopes: [scope] }).apiTokenAuth.authorize(TOKEN, need)).toEqual(
        need === scope ? { ...accepted, scopes: [scope] } : wrongScope([scope], need),
      )
    }
  })

  test('an expired token of the wrong scope is expired', async () => {
    const { apiTokenAuth } = authFor({ expires_at: at(-HOUR), scopes: ['source:scrobbles'] })
    expect(await apiTokenAuth.authorize(TOKEN, 'account')).toEqual(expired)
  })

  test('an unknown stored scope and an empty list are refused everywhere', async () => {
    for (const scopes of [[], ['read:everything'], ['full'], ['unlisted']]) {
      for (const need of NEEDS) {
        expect(await authFor({ scopes }).apiTokenAuth.authorize(TOKEN, need)).toEqual(
          wrongScope(scopes, need),
        )
      }
    }
  })

  test('the scopes decide, never the form of the hash', async () => {
    const widened = authFor({ token_hash: limitedTokenHash(plainTokenHash(TOKEN)) })
    expect(await widened.apiTokenAuth.authorize(TOKEN, 'account')).toEqual(accepted)
    const limited = authFor({ scopes: ['source:owntracks'], token_hash: plainTokenHash(TOKEN) })
    expect(await limited.apiTokenAuth.authorize(TOKEN, 'account')).toEqual(
      wrongScope(['source:owntracks'], 'account'),
    )
  })

  test('expires exactly at expires_at', async () => {
    expect(await authFor({ expires_at: at(1) }).apiTokenAuth.authorize(TOKEN, 'account')).toEqual(accepted)
    expect(await authFor({ expires_at: NOW }).apiTokenAuth.authorize(TOKEN, 'account')).toEqual(expired)
  })

  test('an unknown token, and one without the prefix, which costs no lookup, are unknown', async () => {
    const { apiTokenAuth, calls } = authFor()
    expect(await apiTokenAuth.authorize(`${API_TOKEN_PREFIX}other`, 'account')).toEqual({
      outcome: 'unknown',
    })
    expect(calls.find).toBe(1)
    expect(await apiTokenAuth.authorize('secret', 'account')).toEqual({ outcome: 'unknown' })
    expect(await apiTokenAuth.find('secret')).toBeNull()
    expect(calls.find).toBe(1)
  })

  test("a deleted user's token is unknown, whatever its state", async () => {
    for (const seed of [{}, { expires_at: at(-HOUR) }, { scopes: ['source:owntracks'] }]) {
      const { apiTokenAuth, calls } = authFor(seed, (user) => user === 'alice')
      expect(await apiTokenAuth.find(TOKEN)).toBeNull()
      expect(await apiTokenAuth.authorize(TOKEN, 'account')).toEqual({ outcome: 'unknown' })
      expect(calls.recorded).toEqual([])
    }
  })

  test("with an owner, anyone else's token is unknown whatever its state, and no use of it is recorded", async () => {
    for (const seed of [{}, { expires_at: at(-HOUR) }, { scopes: ['source:scrobbles'] }]) {
      const { apiTokenAuth, calls } = authFor(seed)
      expect(await apiTokenAuth.authorize(TOKEN, 'source:owntracks', 'bob')).toEqual({ outcome: 'unknown' })
      expect(calls.recorded).toEqual([])
    }
    expect(await authFor().apiTokenAuth.authorize(TOKEN, 'source:owntracks', 'alice')).toEqual(accepted)
  })

  test('records a new need once and not again within five minutes', async () => {
    const { apiTokenAuth, calls, rows } = authFor()
    await apiTokenAuth.authorize(TOKEN, 'source:owntracks')
    await apiTokenAuth.authorize(TOKEN, 'source:owntracks')
    expect(calls.recorded).toEqual([{ id: ID_A, needs: ['source:owntracks'] }])
    expect(rows[0]).toMatchObject({ last_used_at: NOW, used_scopes: ['source:owntracks'] })
  })

  test.each([
    ['exactly five minutes ago', 5 * MINUTE, 0],
    ['more than five minutes ago', 5 * MINUTE + 1, 1],
  ])('a use last recorded %s', async (_name, ago, writes) => {
    const { apiTokenAuth, calls } = authFor({ last_used_at: at(-ago), used_scopes: ['read'] })
    await apiTokenAuth.authorize(TOKEN, 'read')
    expect(calls.recorded).toHaveLength(writes)
  })

  test('records a second need at once', async () => {
    const { apiTokenAuth, calls, rows } = authFor()
    await apiTokenAuth.authorize(TOKEN, 'account')
    await apiTokenAuth.authorize(TOKEN, 'source:scrobbles')
    expect(calls.recorded.map(({ needs }) => needs)).toEqual([['account'], ['source:scrobbles']])
    expect(rows[0]!.used_scopes).toEqual(['account', 'source:scrobbles'])
  })

  test('a refused use records nothing', async () => {
    for (const seed of [{ scopes: ['source:owntracks'] }, { expires_at: at(-HOUR) }]) {
      const { apiTokenAuth, calls, rows } = authFor(seed)
      await apiTokenAuth.authorize(TOKEN, 'account')
      expect(calls.recorded).toEqual([])
      expect(rows[0]!.last_used_at).toBeNull()
    }
  })

  describe('authorizeTools', () => {
    const recorded = async (seed: Partial<ApiTokenSeed>, needs: TokenNeed[]) => {
      const { apiTokenAuth, rows } = authFor(seed)
      const verdict = await apiTokenAuth.authorizeTools(TOKEN)
      if (verdict.outcome === 'accepted') verdict.recordUse(needs)
      const { last_used_at, used_scopes } = rows[0]!
      return { last_used_at, outcome: verdict.outcome, used_scopes }
    }

    test('records what the tools ask for, each once', async () => {
      for (const scopes of [null, ['read', 'write:food']]) {
        expect(await recorded({ scopes }, ['write:food', 'read', 'write:food'])).toEqual({
          last_used_at: NOW,
          outcome: 'accepted',
          used_scopes: ['write:food', 'read'],
        })
      }
    })

    test('without tools, records reading for full access and only the time for a limited token', async () => {
      for (const scopes of [null, ['account']]) {
        expect(await recorded({ scopes }, [])).toMatchObject({ last_used_at: NOW, used_scopes: ['read'] })
      }
      const old = { last_used_at: at(-HOUR), used_scopes: ['write:food'] }
      expect(await recorded({ ...old, scopes: ['read', 'write:food'] }, [])).toMatchObject({
        last_used_at: NOW,
        used_scopes: ['write:food'],
      })
    })

    test('accepts nothing but full access, and a scope it knows that is not a source', async () => {
      for (const scopes of [null, ['read'], ['admin'], ['account'], ['write:dreams', 'read']]) {
        expect((await recorded({ scopes }, [])).outcome).toBe('accepted')
      }
      for (const scopes of [[], ['source:owntracks'], ['write:dreams'], ['full'], ['unlisted']]) {
        expect(await recorded({ scopes }, [])).toMatchObject({ last_used_at: null, outcome: 'refused' })
      }
    })
  })

  test('check and find record nothing', async () => {
    const { apiTokenAuth, calls } = authFor()
    const found = await apiTokenAuth.find(TOKEN)
    expect(found?.username).toBe('alice')
    expect(apiTokenAuth.check(found, 'account')).toEqual(accepted)
    expect(calls.recorded).toEqual([])
    expect(apiTokenAuth.use(found, 'account')).toEqual(accepted)
    expect(calls.recorded).toHaveLength(1)
  })

  test('a failing record does not fail the request', async () => {
    const { apiTokenAuth, centralDb } = authFor()
    centralDb.recordApiTokenUse = async () => {
      throw new Error('central database unavailable')
    }
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await apiTokenAuth.authorize(TOKEN, 'account')).toEqual(accepted)
      await new Promise((resolve) => setImmediate(resolve))
      expect(logged).toHaveBeenCalledTimes(1)
    } finally {
      logged.mockRestore()
    }
  })
})
