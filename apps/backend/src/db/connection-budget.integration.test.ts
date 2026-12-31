import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { type AddressInfo, connect, createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client, Pool } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, describe, expect, inject, test, vi } from 'vitest'

import { createTestDatabase, type TestDatabase } from '../test/db-test-helper.ts'
import { createConnectionBudget } from './connection-budget.ts'
import { createRolePool } from './pool.ts'

const SETUP_TIMEOUT = 120_000
const MAX = 4
// Sessions are server-wide, and the server is shared by every file of the run.
const APPLICATION = `budget_${randomBytes(4).toString('hex')}`

describe('connection budget against real Postgres', () => {
  let database: TestDatabase
  let admin: Client

  beforeAll(async () => {
    database = await createTestDatabase()
    admin = new Client({ connectionString: database.uri })
    await admin.connect()
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    await admin?.end()
    await database?.drop()
  })

  const sessions = async (): Promise<number> => {
    const result = await admin.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM pg_stat_activity WHERE application_name = $1',
      [APPLICATION],
    )
    return result.rows[0]!.count
  }

  test('parallel queries over several pools all answer within the cap', async () => {
    const budget = createConnectionBudget(MAX)
    const pools = Array.from({ length: 6 }, () =>
      createRolePool(
        {
          application_name: APPLICATION,
          connectionString: database.uri,
          connectionTimeoutMillis: 30_000,
          max: 3,
        },
        undefined,
        budget.makePool,
      ),
    )

    let running = true
    const samples: number[] = []
    const sampling = (async () => {
      while (running) {
        samples.push(await sessions())
        await sleep(2)
      }
    })()

    const answers = await Promise.all(
      pools.flatMap((pool, index) =>
        Array.from({ length: 6 }, async () => {
          const result = await pool.query<{ index: number }>('SELECT $1::int AS index, pg_sleep(0.02)', [
            index,
          ])
          return result.rows[0]!.index
        }),
      ),
    )
    running = false
    await sampling

    expect(answers).toEqual(pools.flatMap((_, index) => Array.from({ length: 6 }, () => index)))
    expect(Math.max(...samples)).toBe(MAX)
    expect(await sessions()).toBeLessThanOrEqual(MAX)

    await Promise.all(pools.map((pool) => pool.end()))
  })

  test('a connection whose other end never closes gives its place back', async () => {
    const target = new URL(database.uri)
    const { hostname: host, port: targetPort } = target
    // Passes everything on except that either side is done, as when the host has gone.
    const proxy = createServer({ allowHalfOpen: true }, (inbound) => {
      const outbound = connect({ allowHalfOpen: true, host, port: Number(targetPort) })
      inbound.on('error', () => outbound.destroy())
      inbound.on('close', () => outbound.destroy())
      outbound.on('error', () => {})
      inbound.pipe(outbound, { end: false })
      outbound.pipe(inbound, { end: false })
    })
    proxy.listen(0, '127.0.0.1')
    await once(proxy, 'listening')
    target.hostname = '127.0.0.1'
    target.port = String((proxy.address() as AddressInfo).port)

    const budget = createConnectionBudget(1, (config) => new Pool(config), 100)
    const [first, second] = [0, 1].map(() =>
      createRolePool(
        { connectionString: target.toString(), connectionTimeoutMillis: 5000 },
        undefined,
        budget.makePool,
      ),
    )

    await first!.query('SELECT 1')
    expect((await second!.query('SELECT 2 AS n')).rows).toEqual([{ n: 2 }])

    await Promise.all([first!.end(), second!.end()])
    proxy.close()
  })
})

describe('the pools of getDbForUser', () => {
  const run = randomBytes(4).toString('hex')
  const users = ['a', 'b', 'c'].map((name) => `cap_${run}_${name}`)
  let admin: Client

  beforeAll(async () => {
    const adminUri = new URL(inject('pgAdminUri')!)
    admin = new Client({ connectionString: adminUri.toString() })
    await admin.connect()
    for (const user of users) {
      await admin.query(format('CREATE ROLE %I', user))
      await admin.query(format('CREATE DATABASE %I', `aurboda_${user}`))
    }
    vi.stubEnv('PGHOST', adminUri.hostname)
    vi.stubEnv('PGPORT', adminUri.port)
    vi.stubEnv('PGUSER', decodeURIComponent(adminUri.username))
    vi.stubEnv('PGPASSWORD', decodeURIComponent(adminUri.password))
    vi.stubEnv('USER_DB_CONNECTIONS_MAX', '6')
    vi.resetModules()
  }, SETUP_TIMEOUT)

  afterAll(async () => {
    vi.unstubAllEnvs()
    for (const user of users) {
      await admin.query(format('DROP DATABASE IF EXISTS %I', `aurboda_${user}`))
      await admin.query(format('DROP ROLE IF EXISTS %I', user))
    }
    await admin.end()
  })

  test('share USER_DB_CONNECTIONS_MAX', async () => {
    const { closeAllUserPools, getDbForUser } = await import('./connection.ts')

    for (const user of users) {
      const db = await getDbForUser(user)
      await Promise.all(Array.from({ length: 5 }, () => db.query('SELECT pg_sleep(0.02)')))
    }

    const held = await admin.query<{ count: number }>(
      'SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = ANY($1)',
      [users.map((user) => `aurboda_${user}`)],
    )
    expect(held.rows).toEqual([{ count: 6 }])
    await closeAllUserPools()
  })
})
