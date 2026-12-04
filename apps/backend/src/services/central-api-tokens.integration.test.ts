import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'

import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import { hashApiToken, MAX_API_TOKENS_PER_USER } from './api-tokens.ts'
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

const create = async (
  username: string,
  name: string,
  secret = `${username}-${name}`,
  limit = MAX_API_TOKENS_PER_USER,
) => {
  const row = await centralDb.createApiTokenWithinLimit(
    { name, token_hash: hashApiToken(secret), username },
    limit,
  )
  if (!row) throw new Error(`no room for another token for ${username}`)
  return row
}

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
    expect(
      await centralDb.createApiTokenWithinLimit(
        { name: 'c', token_hash: hashApiToken('c'), username: 'alice' },
        2,
      ),
    ).toBeUndefined()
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
          centralDb.createApiTokenWithinLimit(
            { name: `race${i}`, token_hash: hashApiToken(`race${i}`), username: 'alice' },
            limit,
          ),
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

  test('finds a token by its hash and touches it', async () => {
    const token = await create('alice', 'OwnTracks', 'secret')
    expect(await centralDb.findApiTokenByHash(hashApiToken('other'))).toBeNull()
    expect(await centralDb.findApiTokenByHash(hashApiToken('secret'))).toEqual({
      id: token.id,
      last_used_at: null,
      username: 'alice',
    })

    await centralDb.touchApiToken(token.id)
    const touched = await centralDb.findApiTokenByHash(hashApiToken('secret'))
    expect(touched?.last_used_at).toBeInstanceOf(Date)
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
