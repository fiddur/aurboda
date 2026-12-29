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

const centralDatabase = `central_confirmations_${randomBytes(4).toString('hex')}`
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
  await centralPool.query('TRUNCATE TABLE session_confirmations')
})

const T0 = Date.UTC(2026, 11, 28, 12)
const at = (minutes: number) => new Date(T0 + minutes * 60_000)

const row = (token_hash: string, from = 0, username = 'alice') => ({
  confirmed_from: at(from),
  confirmed_until: at(from + 30),
  token_hash,
  username,
})

const hashes = async () =>
  (
    await centralPool.query<{ token_hash: string }>(
      'SELECT token_hash FROM session_confirmations ORDER BY token_hash',
    )
  ).rows.map(({ token_hash }) => token_hash)

describe('session_confirmations', () => {
  test('answers the row saved for a token, and null for another', async () => {
    await centralDb.saveSessionConfirmation(row('a'), at(0))
    expect(await centralDb.getSessionConfirmation('a')).toEqual(row('a'))
    expect(await centralDb.getSessionConfirmation('b')).toBeNull()
  })

  test("saving drops every account's ended rows and keeps the others", async () => {
    await centralDb.saveSessionConfirmation(row('ended', 0), at(0))
    await centralDb.saveSessionConfirmation(row('ended-bob', 0, 'bob'), at(0))
    await centralDb.saveSessionConfirmation(row('running', 1), at(1))
    expect(await hashes()).toEqual(['ended', 'ended-bob', 'running'])

    await centralDb.saveSessionConfirmation(row('new', 30), at(30))
    expect(await hashes()).toEqual(['new', 'running'])
  })

  test('saving does not wait for an ended row someone else has locked', async () => {
    await centralDb.saveSessionConfirmation(row('locked', 0, 'bob'), at(0))
    await centralDb.saveSessionConfirmation(row('ended', 0), at(0))
    await withTransaction(centralPool, async (other) => {
      await other.query("DELETE FROM session_confirmations WHERE token_hash = 'locked'")
      await centralDb.saveSessionConfirmation(row('new', 30), at(30))
      expect(await hashes()).toEqual(['locked', 'new'])
    })
    expect(await hashes()).toEqual(['new'])
  })

  test('copies a running row with the same times, and leaves the first', async () => {
    await centralDb.saveSessionConfirmation(row('a'), at(0))
    await centralDb.copySessionConfirmation('a', 'b', at(29))
    expect(await centralDb.getSessionConfirmation('b')).toEqual(row('b'))
    expect(await centralDb.getSessionConfirmation('a')).toEqual(row('a'))
  })

  test('copies nothing of an ended row or of a token without one', async () => {
    await centralDb.saveSessionConfirmation(row('a'), at(0))
    await centralDb.copySessionConfirmation('a', 'b', at(30))
    await centralDb.copySessionConfirmation('unknown', 'c', at(0))
    expect(await hashes()).toEqual(['a'])
  })

  test('copying onto a token that has a row keeps that one', async () => {
    await centralDb.saveSessionConfirmation(row('a', 0), at(0))
    await centralDb.saveSessionConfirmation(row('b', 10), at(10))
    await centralDb.copySessionConfirmation('b', 'a', at(10))
    expect(await centralDb.getSessionConfirmation('a')).toEqual(row('a', 0))
  })

  test("deleting an account's central data removes its rows only", async () => {
    await centralDb.saveSessionConfirmation(row('a'), at(0))
    await centralDb.saveSessionConfirmation(row('b', 0, 'bob'), at(0))
    expect(await centralDb.deleteAllCentralUserData('alice')).toMatchObject({ session_confirmations: 1 })
    expect(await hashes()).toEqual(['b'])
  })
})
