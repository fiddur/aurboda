import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'

import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import { limitedTokenHash, plainTokenHash, tokenHashCandidates } from './api-token-hash.ts'
import { MAX_API_TOKENS_PER_USER } from './api-tokens.ts'
import { type ApiTokenPatch, CREATE_API_TOKENS_TABLE, type NewApiToken } from './central-api-tokens.ts'
import { type CentralDb, createCentralDb } from './central-db.ts'

const CONTAINER_TIMEOUT = 120_000

const adminUri = () => {
  const uri = inject('pgAdminUri')
  if (!uri) {
    throw new Error('Test database not available: this run started without the integration global setup')
  }
  return new URL(uri)
}

const databaseUri = (database: string) => {
  const uri = adminUri()
  uri.pathname = `/${database}`
  return uri.toString()
}

const centralDatabase = `central_api_tokens_${randomBytes(4).toString('hex')}`
let admin: Client
let centralPool: UserDb
let centralDb: CentralDb

beforeAll(async () => {
  admin = new Client({ connectionString: adminUri().toString() })
  await admin.connect()
  await admin.query(format('CREATE DATABASE %I', centralDatabase))
  centralPool = createRolePool({ connectionString: databaseUri(centralDatabase), max: 3 })
  centralDb = createCentralDb({
    getClient: async () => centralPool,
    withTransaction: (fn) => withTransaction(centralPool, fn),
  })
  // Twice, as every start runs it: the table and index are created once and kept.
  await centralDb.initializeCentralDb()
  await centralDb.initializeCentralDb()
}, CONTAINER_TIMEOUT)

afterAll(async () => {
  await centralPool?.end()
  await admin?.query(format('DROP DATABASE IF EXISTS %I WITH (FORCE)', centralDatabase)).catch(() => {})
  await admin?.end()
})

beforeEach(async () => {
  await centralPool.query('TRUNCATE TABLE api_tokens')
})

const newToken = (username: string, name: string, secret: string): NewApiToken => ({
  expires_at: null,
  name,
  scopes: null,
  token_hash: plainTokenHash(secret),
  username,
})

const create = async (
  username: string,
  name: string,
  secret = `${username}-${name}`,
  limit = MAX_API_TOKENS_PER_USER,
) => {
  const row = await centralDb.createApiTokenWithinLimit(newToken(username, name, secret), limit)
  if (!row) throw new Error(`no room for another token for ${username}`)
  return row
}

const createScoped = async (
  username: string,
  name: string,
  secret: string,
  { expires_at = null }: { expires_at?: Date | null } = {},
) => {
  const row = await centralDb.createApiTokenWithinLimit(
    {
      expires_at,
      name,
      scopes: ['source:owntracks'],
      token_hash: limitedTokenHash(plainTokenHash(secret)),
      username,
    },
    MAX_API_TOKENS_PER_USER,
  )
  if (!row) throw new Error(`no room for another token for ${username}`)
  return row
}

const find = (secret: string) => centralDb.findApiTokenByHash(tokenHashCandidates(secret))

/** As every version before scopes looks a token up. */
const findAsBeforeScopes = async (secret: string) =>
  (
    await centralPool.query<{ id: string }>(
      'SELECT id, username, last_used_at FROM api_tokens WHERE token_hash = $1',
      [plainTokenHash(secret)],
    )
  ).rows[0]

const usesOf = async (id: string) =>
  (
    await centralPool.query<{ used_scopes: string[] | null; used_scopes_since: Date | null }>(
      'SELECT used_scopes, used_scopes_since, last_used_at, created_at FROM api_tokens WHERE id = $1',
      [id],
    )
  ).rows[0]!

const countOf = async (username: string) => (await centralDb.listApiTokens(username)).length

const waitForLockWaiters = async (count: number) => {
  for (let tries = 0; tries < 400; tries++) {
    const waiting = await admin.query<{ count: number }>(
      "SELECT COUNT(*)::integer AS count FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock'",
      [centralDatabase],
    )
    if ((waiting.rows[0]?.count ?? 0) >= count) return
    await sleep(25)
  }
  throw new Error(`never saw ${count} sessions waiting on a lock`)
}

describe('central API tokens', () => {
  test('create, list newest first, and count, per user', async () => {
    const first = await create('alice', 'OwnTracks')
    expect(first).toMatchObject({ last_used_at: null, name: 'OwnTracks', username: 'alice' })
    expect(first.created_at).toBeInstanceOf(Date)
    await centralPool.query("UPDATE api_tokens SET created_at = NOW() - INTERVAL '1 hour' WHERE id = $1", [
      first.id,
    ])
    const second = await create('alice', 'ActivityWatch')
    await create('bob', 'Script')

    expect((await centralDb.listApiTokens('alice')).map((row) => row.id)).toEqual([second.id, first.id])
    expect(await countOf('alice')).toBe(2)
    expect(await countOf('bob')).toBe(1)
    expect(await countOf('carol')).toBe(0)
  })

  test('stores nothing past the limit, counting only the user’s own tokens', async () => {
    await create('alice', 'a', undefined, 2)
    await create('alice', 'b', undefined, 2)
    expect(await centralDb.createApiTokenWithinLimit(newToken('alice', 'c', 'c'), 2)).toBeUndefined()
    expect(await countOf('alice')).toBe(2)
    await create('bob', 'a', undefined, 2)
    expect(await countOf('bob')).toBe(1)
  })

  test('concurrent creates at one below the limit store exactly one', async () => {
    const limit = 5
    for (let i = 0; i < limit - 1; i++) await create('alice', `t${i}`, undefined, limit)

    // The table held in SHARE mode lets the creates count but not insert until the COMMIT: without the
    // per-user lock, the two the pool runs side by side would both count room for one more.
    const blocker = await centralPool.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query('LOCK TABLE api_tokens IN SHARE MODE')
      const creating = Promise.all(
        Array.from({ length: 3 }, (_, i) =>
          centralDb.createApiTokenWithinLimit(newToken('alice', `race${i}`, `race${i}`), limit),
        ),
      )
      await waitForLockWaiters(2)
      await blocker.query('COMMIT')

      const results = await creating
      expect(results.filter((row) => row !== undefined)).toHaveLength(1)
      expect(await countOf('alice')).toBe(limit)
    } finally {
      // Destroyed rather than pooled: a failure before the COMMIT leaves its transaction open.
      blocker.release(true)
    }
  })

  test('the hash is unique', async () => {
    await create('alice', 'a', 'same')
    await expect(create('bob', 'b', 'same')).rejects.toThrow()
  })

  test("deletes only the user's own token", async () => {
    const token = await create('alice', 'OwnTracks')
    expect(await centralDb.deleteApiToken('bob', token.id)).toBe(false)
    expect(await countOf('alice')).toBe(1)
    expect(await centralDb.deleteApiToken('alice', token.id)).toBe(true)
    expect(await countOf('alice')).toBe(0)
    expect(await centralDb.deleteApiToken('alice', token.id)).toBe(false)
  })

  test('finds a token by either form of its hash', async () => {
    const token = await create('alice', 'OwnTracks', 'secret')
    expect(await find('other')).toBeNull()
    expect(await find('secret')).toEqual({
      expires_at: null,
      id: token.id,
      last_used_at: null,
      scopes: null,
      used_scopes: [],
      username: 'alice',
    })

    const expires_at = new Date('2027-06-01T21:59:59.999Z')
    const scoped = await createScoped('alice', 'Phone', 'phone', { expires_at })
    expect(await find('phone')).toMatchObject({ expires_at, id: scoped.id, scopes: ['source:owntracks'] })
  })

  test('reads the expiry of a token by its id, and nothing for one that is gone', async () => {
    const expires_at = new Date('2027-06-01T21:59:59.999Z')
    const { id } = await createScoped('alice', 'Phone', 'phone', { expires_at })
    const { id: other } = await create('alice', 'Script')
    expect(await centralDb.findApiTokenExpiry(id)).toEqual({ expires_at })
    expect(await centralDb.findApiTokenExpiry(other)).toEqual({ expires_at: null })
    await centralDb.deleteApiToken('alice', id)
    expect(await centralDb.findApiTokenExpiry(id)).toBeUndefined()
  })

  test('the lookup uses the index of the hash', async () => {
    const client = await centralPool.connect()
    try {
      await client.query('SET enable_seqscan = off')
      const plan = await client.query<{ 'QUERY PLAN': string }>(
        'EXPLAIN SELECT id FROM api_tokens WHERE token_hash = ANY($1)',
        [tokenHashCandidates('secret')],
      )
      expect(plan.rows.map((row) => row['QUERY PLAN']).join('\n')).toContain('api_tokens_token_hash_key')
    } finally {
      client.release(true)
    }
  })

  test("revoking and deleting the account remove a scoped token's row", async () => {
    const revoked = await createScoped('alice', 'Phone', 'phone')
    expect(await centralDb.deleteApiToken('alice', revoked.id)).toBe(true)
    expect(await find('phone')).toBeNull()

    await createScoped('alice', 'Phone', 'phone')
    expect((await centralDb.deleteAllCentralUserData('alice')).api_tokens).toBe(1)
    expect(await find('phone')).toBeNull()
  })

  test("deleting the account's central data removes its tokens and no one else's", async () => {
    await create('alice', 'a')
    await create('alice', 'b')
    await create('bob', 'c')
    expect((await centralDb.deleteAllCentralUserData('alice')).api_tokens).toBe(2)
    expect(await countOf('alice')).toBe(0)
    expect(await countOf('bob')).toBe(1)
  })
})

describe('central API tokens during a deploy overlap', () => {
  test('a table from before the columns gets them, and its token keeps full access', async () => {
    await centralPool.query('DROP TABLE api_tokens')
    await centralPool.query(CREATE_API_TOKENS_TABLE)
    await centralPool.query('INSERT INTO api_tokens (username, name, token_hash) VALUES ($1, $2, $3)', [
      'alice',
      'From before',
      plainTokenHash('old'),
    ])

    await centralDb.initializeCentralDb()

    expect(await find('old')).toMatchObject({ expires_at: null, scopes: null, username: 'alice' })
    expect(await centralDb.listApiTokens('alice')).toMatchObject([
      { expires_at: null, scopes: null, used_scopes: null, used_scopes_since: null },
    ])
  })

  test('the lookup of the version before scopes does not find a scoped token', async () => {
    await create('alice', 'Full', 'full')
    await createScoped('alice', 'Phone', 'phone')
    expect(await findAsBeforeScopes('full')).toBeDefined()
    expect(await findAsBeforeScopes('phone')).toBeUndefined()
    expect(await find('phone')).not.toBeNull()
  })

  test('a narrowed token is no longer found by its plain hash', async () => {
    const { id } = await create('alice', 'Phone', 'phone')
    expect(await findAsBeforeScopes('phone')).toBeDefined()
    await centralDb.updateApiToken('alice', id, { scopes: ['source:owntracks'] })
    expect(await findAsBeforeScopes('phone')).toBeUndefined()
  })

  test('nor is one that was given an expiry, also when it is taken away again', async () => {
    const { id } = await create('alice', 'Script', 'script')
    await centralDb.updateApiToken('alice', id, { name: 'Renamed' })
    expect(await findAsBeforeScopes('script')).toBeDefined()
    for (const expires_at of [new Date('2027-06-01T00:00:00Z'), null]) {
      await centralDb.updateApiToken('alice', id, { expires_at })
      expect(await findAsBeforeScopes('script')).toBeUndefined()
      expect(await find('script')).toMatchObject({ expires_at, id, scopes: null })
    }
  })

  test('narrowing, widening and narrowing again keep the token working', async () => {
    const { id } = await create('alice', 'Phone', 'phone')
    for (const scopes of [['source:owntracks'], null, ['source:scrobbles'], null]) {
      await centralDb.updateApiToken('alice', id, { scopes })
      expect(await find('phone')).toMatchObject({ id, scopes })
    }
  })
})

describe('updateApiToken', () => {
  test('changes the fields given, leaves the others, and hands out no hash', async () => {
    const expires_at = new Date('2027-06-01T21:59:59.999Z')
    const { id } = await createScoped('alice', 'Phone', 'phone', { expires_at })

    const renamed = await centralDb.updateApiToken('alice', id, { name: 'Tablet' })
    expect(renamed?.before).toMatchObject({ expires_at, name: 'Phone', scopes: ['source:owntracks'] })
    expect(renamed?.after).toMatchObject({ expires_at, name: 'Tablet', scopes: ['source:owntracks'] })
    expect(renamed?.before).not.toHaveProperty('token_hash')
    expect(renamed?.after).not.toHaveProperty('token_hash')

    const cleared = await centralDb.updateApiToken('alice', id, { expires_at: null })
    expect(cleared?.after).toMatchObject({ expires_at: null, name: 'Tablet', scopes: ['source:owntracks'] })
    expect(await find('phone')).toMatchObject({ expires_at: null, scopes: ['source:owntracks'] })
  })

  test('the record of uses starts over when the token may do more or had expired, and stays otherwise', async () => {
    const past = new Date('2026-01-01T00:00:00Z')
    const { id } = await createScoped('alice', 'Script', 'script')
    const isKept = async (patch: ApiTokenPatch) => {
      await centralPool.query(
        `UPDATE api_tokens SET used_scopes = '{source:owntracks}', used_scopes_since = $2 WHERE id = $1`,
        [id, past],
      )
      const result = await centralDb.updateApiToken('alice', id, patch)
      const { used_scopes, used_scopes_since } = await usesOf(id)
      expect(result?.after).toMatchObject({ used_scopes, used_scopes_since })
      if (used_scopes_since!.getTime() === past.getTime()) {
        expect(used_scopes).toEqual(['source:owntracks'])
        return true
      }
      expect(used_scopes_since!.getTime()).toBeGreaterThan(past.getTime())
      expect(used_scopes).toEqual([])
      return false
    }
    expect(await isKept({ expires_at: null, name: 'Renamed' })).toBe(true)
    expect(await isKept({ scopes: ['source:owntracks'] })).toBe(true)
    expect(await isKept({ scopes: ['read'] })).toBe(false)
    expect(await isKept({ scopes: ['read', 'write:food'] })).toBe(false)
    expect(await isKept({ scopes: ['write:food'] })).toBe(true)
    expect(await isKept({ scopes: ['write:body'] })).toBe(false)
    expect(await isKept({ scopes: ['account'] })).toBe(false)
    expect(await isKept({ scopes: null })).toBe(false)
    expect(await isKept({ scopes: ['account'] })).toBe(true)
    expect(await isKept({ scopes: ['read'] })).toBe(true)

    const [running, later] = [new Date(Date.now() + 3_600_000), new Date(Date.now() + 7_200_000)]
    expect(await isKept({ expires_at: running })).toBe(true)
    expect(await isKept({ expires_at: later })).toBe(true)
    const expire = () => centralPool.query('UPDATE api_tokens SET expires_at = $2 WHERE id = $1', [id, past])
    await expire()
    expect(await isKept({ name: 'Still expired' })).toBe(true)
    expect(await isKept({ expires_at: later })).toBe(false)
    await expire()
    expect(await isKept({ expires_at: null })).toBe(false)
  })

  test('an undefined scope never widens a token', async () => {
    const { id } = await createScoped('alice', 'Phone', 'phone')
    const result = await centralDb.updateApiToken('alice', id, { name: 'Tablet', scopes: undefined })
    expect(result?.after.scopes).toEqual(['source:owntracks'])
  })

  test.each([
    ['narrowing first', [{ scopes: ['source:owntracks'] }, { name: 'Tablet' }]],
    ['renaming first', [{ name: 'Tablet' }, { scopes: ['source:owntracks'] }]],
  ])('changes at the same time both hold, %s', async (_name, patches) => {
    const { id } = await create('alice', 'Phone', 'phone')
    const blocker = await centralPool.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query('SELECT 1 FROM api_tokens WHERE id = $1 FOR UPDATE', [id])
      const updating: Promise<unknown>[] = []
      for (const patch of patches) {
        updating.push(centralDb.updateApiToken('alice', id, patch))
        await waitForLockWaiters(updating.length)
      }
      await blocker.query('COMMIT')
      await Promise.all(updating)

      expect((await centralDb.listApiTokens('alice'))[0]).toMatchObject({
        name: 'Tablet',
        scopes: ['source:owntracks'],
      })
      expect(await findAsBeforeScopes('phone')).toBeUndefined()
    } finally {
      // Destroyed rather than pooled: a failure before the COMMIT leaves its transaction open.
      blocker.release(true)
    }
  })

  test("an update touches only the user's own token", async () => {
    const mine = await create('alice', 'Phone', 'phone')
    const other = await create('alice', 'Script', 'script')
    expect(await centralDb.updateApiToken('bob', mine.id, { name: 'Bob’s' })).toBeUndefined()
    await centralDb.updateApiToken('alice', mine.id, { name: 'Tablet', scopes: ['source:owntracks'] })

    const rows = await centralDb.listApiTokens('alice')
    expect(rows.find(({ id }) => id === mine.id)?.name).toBe('Tablet')
    expect(rows.find(({ id }) => id === other.id)).toEqual(other)
  })
})

describe('the hourly job', () => {
  const now = new Date('2027-06-01T12:00:00Z')
  const DAY_MS = 86_400_000
  const at = (days: number, ms = 0) => new Date(now.getTime() + days * DAY_MS + ms)

  interface Dates {
    created_at: Date
    expires_at: Date | null
    last_used_at: Date | null
  }

  const createDated = async (name: string, dates: Dates, username = 'alice') => {
    const { id } = await create(username, name)
    await centralPool.query(
      'UPDATE api_tokens SET created_at = $2, expires_at = $3, last_used_at = $4 WHERE id = $1',
      [id, dates.created_at, dates.expires_at, dates.last_used_at],
    )
  }

  const names = async () =>
    (await centralPool.query<{ name: string }>('SELECT name FROM api_tokens ORDER BY name')).rows.map(
      ({ name }) => name,
    )

  const expiring = () =>
    centralDb.listExpiringApiTokens({
      before: at(3),
      minLifetimeMs: 3 * DAY_MS,
      now,
      usedSince: at(-30),
    })

  const neverExpiring: [string, Dates][] = [
    ['used now', { created_at: at(-400), expires_at: null, last_used_at: now }],
    ['used long ago', { created_at: at(-400), expires_at: null, last_used_at: at(-399) }],
    ['never used', { created_at: at(-400), expires_at: null, last_used_at: null }],
    ['new', { created_at: now, expires_at: null, last_used_at: now }],
  ]

  test('lists only tokens in the window, used lately and made to live longer than it', async () => {
    const listed: [string, Dates][] = [
      ['a ms left', { created_at: at(-90), expires_at: at(0, 1), last_used_at: at(-1) }],
      ['last used 30 days ago', { created_at: at(-90), expires_at: at(1), last_used_at: at(-30) }],
      ['made for 3 days and a ms', { created_at: at(-1, -1), expires_at: at(2), last_used_at: at(-1) }],
      ['3 days left', { created_at: at(-90), expires_at: at(3), last_used_at: at(-1) }],
    ]
    const leftOut: [string, Dates][] = [
      ['expired now', { created_at: at(-90), expires_at: now, last_used_at: at(-1) }],
      ['expired', { created_at: at(-90), expires_at: at(-1), last_used_at: at(-2) }],
      ['over 3 days left', { created_at: at(-90), expires_at: at(3, 1), last_used_at: at(-1) }],
      ['used over 30 days ago', { created_at: at(-90), expires_at: at(1), last_used_at: at(-30, -1) }],
      ['never used', { created_at: at(-90), expires_at: at(1), last_used_at: null }],
      ['made for 3 days', { created_at: at(-1), expires_at: at(2), last_used_at: at(-1) }],
    ]
    for (const [name, dates] of [...listed, ...leftOut]) await createDated(name, dates, 'alice')
    await createDated('of another', { created_at: at(-9), expires_at: at(2.5), last_used_at: now }, 'bob')

    const tokens = await expiring()
    expect(tokens.map(({ name }) => name)).toEqual([
      'a ms left',
      'last used 30 days ago',
      'made for 3 days and a ms',
      'of another',
      '3 days left',
    ])
    expect(tokens[3]).toEqual({
      expires_at: at(2.5),
      id: expect.any(String),
      name: 'of another',
      username: 'bob',
    })
  })

  test('deletes only tokens expired before the date', async () => {
    for (const [name, days, ms] of [
      ['expired before it', 0, -1],
      ['expired long before it', -300, 0],
      ['expires at it', 0, 0],
      ['expires after it', 0, 1],
    ] as const) {
      await createDated(name, {
        created_at: at(-400),
        expires_at: at(days, ms),
        last_used_at: at(-399),
      })
    }

    expect(await centralDb.deleteApiTokensExpiredBefore(now)).toBe(2)
    expect(await names()).toEqual(['expires after it', 'expires at it'])
    expect(await centralDb.deleteApiTokensExpiredBefore(now)).toBe(0)
  })

  test('a long-expired token renewed at the same moment is not deleted', async () => {
    const { id } = await createScoped('alice', 'Phone', 'phone', { expires_at: at(-300) })
    const blocker = await centralPool.connect()
    try {
      await blocker.query('BEGIN')
      await blocker.query('SELECT 1 FROM api_tokens WHERE id = $1 FOR UPDATE', [id])
      const renewing = centralDb.updateApiToken('alice', id, { expires_at: at(90) })
      await waitForLockWaiters(1)
      const deleting = centralDb.deleteApiTokensExpiredBefore(at(-30))
      await waitForLockWaiters(2)
      await blocker.query('COMMIT')

      expect((await renewing)?.after.expires_at).toEqual(at(90))
      expect(await deleting).toBe(0)
      expect(await find('phone')).toMatchObject({ expires_at: at(90), id })
    } finally {
      // Destroyed rather than pooled: a failure before the COMMIT leaves its transaction open.
      blocker.release(true)
    }
  })

  test('never lists or deletes a token without an expiry, whatever else is true of it', async () => {
    for (const [name, dates] of neverExpiring) await createDated(name, dates)
    const { id } = await createScoped('alice', 'once had an expiry', 'phone', { expires_at: at(1) })
    await centralDb.updateApiToken('alice', id, { expires_at: null })
    await centralPool.query('UPDATE api_tokens SET created_at = $2, last_used_at = $3 WHERE id = $1', [
      id,
      at(-400),
      now,
    ])
    const all = [...neverExpiring.map(([name]) => name), 'once had an expiry'].sort()

    expect(await expiring()).toEqual([])
    expect(await centralDb.deleteApiTokensExpiredBefore(now)).toBe(0)
    expect(await centralDb.deleteApiTokensExpiredBefore(at(36_500))).toBe(0)
    expect(await names()).toEqual(all)
  })
})

describe('recordApiTokenUse', () => {
  test('forty concurrent uses of three needs leave three entries', async () => {
    const { id } = await create('alice', 'Script')
    await Promise.all(
      Array.from({ length: 40 }, (_, i) =>
        centralDb.recordApiTokenUse(id, i % 2 === 0 ? ['read', 'write:food'] : ['source:owntracks', 'read']),
      ),
    )
    expect((await usesOf(id)).used_scopes?.sort()).toEqual(['read', 'source:owntracks', 'write:food'])
  })

  test('used_scopes_since is the creation for a new token and for an old one never used, and the first recorded use for one used before', async () => {
    const past = new Date('2026-01-01T00:00:00Z')
    const makeOld = (id: string, lastUsedAt: Date | null) =>
      centralPool.query(
        'UPDATE api_tokens SET created_at = $2, last_used_at = $3, used_scopes = NULL, used_scopes_since = NULL WHERE id = $1',
        [id, past, lastUsedAt],
      )
    const fresh = await create('alice', 'new')
    expect(fresh.used_scopes).toEqual([])
    expect(fresh.used_scopes_since).toEqual(fresh.created_at)

    const neverUsed = await create('alice', 'old, never used')
    await makeOld(neverUsed.id, null)
    const usedBefore = await create('alice', 'old, used')
    await makeOld(usedBefore.id, new Date('2026-06-01T00:00:00Z'))
    const before = (await centralPool.query<{ now: Date }>('SELECT NOW() AS now')).rows[0]!.now

    for (const { id } of [fresh, neverUsed, usedBefore]) {
      await centralDb.recordApiTokenUse(id, ['source:owntracks'])
      await centralDb.recordApiTokenUse(id, ['source:owntracks'])
      await centralDb.recordApiTokenUse(id, ['read'])
    }
    expect(await usesOf(fresh.id)).toMatchObject({ used_scopes_since: fresh.created_at })
    expect(await usesOf(neverUsed.id)).toMatchObject({
      used_scopes: ['source:owntracks', 'read'],
      used_scopes_since: past,
    })
    const recorded = await usesOf(usedBefore.id)
    expect(recorded.used_scopes).toEqual(['source:owntracks', 'read'])
    expect(recorded.used_scopes_since!.getTime()).toBeGreaterThanOrEqual(before.getTime())
    expect(await find('alice-new')).toMatchObject({ last_used_at: expect.any(Date) })
  })

  test('a use without a need moves the time of use and nothing else', async () => {
    const { created_at, id } = await create('alice', 'Lists tools')
    await centralDb.recordApiTokenUse(id, ['read'])
    await centralPool.query("UPDATE api_tokens SET last_used_at = '2026-01-01T00:00:00Z' WHERE id = $1", [id])
    await centralDb.recordApiTokenUse(id, [])
    expect(await usesOf(id)).toMatchObject({ used_scopes: ['read'], used_scopes_since: created_at })
    const { last_used_at } = (await centralDb.listApiTokens('alice'))[0]!
    expect(last_used_at!.getTime()).toBeGreaterThanOrEqual(created_at.getTime())
  })

  test('what was recorded as full access starts over with the next use', async () => {
    const past = new Date('2026-01-01T00:00:00Z')
    const { id } = await create('alice', 'old record')
    await centralPool.query(
      `UPDATE api_tokens SET created_at = $2, last_used_at = $2, used_scopes = '{source:owntracks,full}',
         used_scopes_since = $2 WHERE id = $1`,
      [id, past],
    )
    await Promise.all([
      centralDb.recordApiTokenUse(id, ['read']),
      centralDb.recordApiTokenUse(id, ['write:food']),
    ])
    const after = await usesOf(id)
    expect(after.used_scopes?.toSorted()).toEqual(['read', 'write:food'])
    expect(after.used_scopes_since!.getTime()).toBeGreaterThan(past.getTime())
  })
})
