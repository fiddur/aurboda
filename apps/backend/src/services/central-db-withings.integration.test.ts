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
const centralDatabase = `central_withings_${suffix}`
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
  await centralPool.query('TRUNCATE TABLE withings_user_mappings')
})

describe('withings_user_mappings', () => {
  test('maps a Withings user id to a user', async () => {
    await centralDb.upsertWithingsUserMapping('1234567', 'alice')
    await expect(centralDb.getUsernameByWithingsUserId('1234567')).resolves.toBe('alice')
    await expect(centralDb.getUsernameByWithingsUserId('7654321')).resolves.toBeNull()
  })

  test('reconnecting the same account to another user moves the mapping', async () => {
    await centralDb.upsertWithingsUserMapping('1234567', 'alice')
    await centralDb.upsertWithingsUserMapping('1234567', 'bob')
    await expect(centralDb.getUsernameByWithingsUserId('1234567')).resolves.toBe('bob')
  })

  test('a user reconnecting with a different Withings account drops the old mapping', async () => {
    await centralDb.upsertWithingsUserMapping('1234567', 'alice')
    await centralDb.upsertWithingsUserMapping('7654321', 'alice')
    await expect(centralDb.getUsernameByWithingsUserId('1234567')).resolves.toBeNull()
    await expect(centralDb.getUsernameByWithingsUserId('7654321')).resolves.toBe('alice')
  })

  test('answers the Withings user id only for the user who holds the mapping', async () => {
    await centralDb.upsertWithingsUserMapping('1234567', 'alice')
    await expect(centralDb.getWithingsUserIdByUsername('alice')).resolves.toBe('1234567')
    await centralDb.upsertWithingsUserMapping('1234567', 'bob')
    await expect(centralDb.getWithingsUserIdByUsername('bob')).resolves.toBe('1234567')
    await expect(centralDb.getWithingsUserIdByUsername('alice')).resolves.toBeNull()
  })

  test('deletes the mapping of a user', async () => {
    await centralDb.upsertWithingsUserMapping('1234567', 'alice')
    await expect(centralDb.deleteWithingsUserMappingByUsername('alice')).resolves.toBe(true)
    await expect(centralDb.getUsernameByWithingsUserId('1234567')).resolves.toBeNull()
    await expect(centralDb.deleteWithingsUserMappingByUsername('alice')).resolves.toBe(false)
  })
})
