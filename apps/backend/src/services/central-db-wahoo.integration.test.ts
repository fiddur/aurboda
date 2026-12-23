import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'

import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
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

const suffix = randomBytes(4).toString('hex')
const centralDatabase = `central_wahoo_${suffix}`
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
  await centralDb.initializeCentralDb()
}, CONTAINER_TIMEOUT)

afterAll(async () => {
  await centralPool?.end()
  await admin?.query(format('DROP DATABASE IF EXISTS %I WITH (FORCE)', centralDatabase)).catch(() => {})
  await admin?.end()
})

beforeEach(async () => {
  await centralPool.query('TRUNCATE TABLE wahoo_user_mappings')
})

describe('wahoo_user_mappings', () => {
  test('maps a Wahoo user id to a user, and back', async () => {
    await centralDb.upsertWahooUserMapping('60462', 'alice')
    await expect(centralDb.getUsernameByWahooUserId('60462')).resolves.toBe('alice')
    await expect(centralDb.getWahooUserIdByUsername('alice')).resolves.toBe('60462')
    await expect(centralDb.getUsernameByWahooUserId('1')).resolves.toBeNull()
    await expect(centralDb.getWahooUserIdByUsername('bob')).resolves.toBeNull()
  })

  test('reconnecting the same account to another user moves the mapping', async () => {
    await centralDb.upsertWahooUserMapping('60462', 'alice')
    await centralDb.upsertWahooUserMapping('60462', 'bob')
    await expect(centralDb.getUsernameByWahooUserId('60462')).resolves.toBe('bob')
    await expect(centralDb.getWahooUserIdByUsername('alice')).resolves.toBeNull()
  })

  test('a user reconnecting with a different Wahoo account drops the old mapping', async () => {
    await centralDb.upsertWahooUserMapping('60462', 'alice')
    await centralDb.upsertWahooUserMapping('70000', 'alice')
    await expect(centralDb.getUsernameByWahooUserId('60462')).resolves.toBeNull()
    await expect(centralDb.getUsernameByWahooUserId('70000')).resolves.toBe('alice')
  })

  test('deletes a mapping by user', async () => {
    await centralDb.upsertWahooUserMapping('60462', 'alice')
    await expect(centralDb.deleteWahooUserMappingByUsername('alice')).resolves.toBe(true)
    await expect(centralDb.getUsernameByWahooUserId('60462')).resolves.toBeNull()
    await expect(centralDb.deleteWahooUserMappingByUsername('alice')).resolves.toBe(false)
  })
})
