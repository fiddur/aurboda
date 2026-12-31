import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, test } from 'vitest'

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
})
