import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, describe, expect, inject, test } from 'vitest'

import { getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { listUserNames, query, queryWithTimeLimit, userDbName, userExists } from './connection.ts'
import { isStatementTimeout } from './pg-errors.ts'
import { queryUserPattern } from './user-pattern.ts'

describe('userExists', () => {
  const user = `exists_${randomBytes(4).toString('hex')}`
  let admin: Client

  beforeAll(async () => {
    admin = new Client({ connectionString: inject('pgAdminUri') })
    await admin.connect()
    await admin.query(format('CREATE DATABASE %I', userDbName(user)))
  })

  afterAll(async () => {
    await admin.query(format('DROP DATABASE IF EXISTS %I', userDbName(user)))
    await admin.end()
  })

  test('is true for a user with a per-user database, as listUserNames lists it', async () => {
    expect(await listUserNames(admin)).toContain(user)
    expect(await userExists(admin, user)).toBe(true)
  })

  test('is false for a name with no per-user database', async () => {
    expect(await userExists(admin, `missing_${randomBytes(4).toString('hex')}`)).toBe(false)
  })

  test('compares the name exactly, as listUserNames(...).includes does', async () => {
    expect(await userExists(admin, user.toUpperCase())).toBe(false)
    expect(await userExists(admin, user.slice(0, -1))).toBe(false)
    expect(await userExists(admin, `${user}x`)).toBe(false)
  })
})

describe('queryWithTimeLimit', () => {
  beforeAll(startTestDb, 120_000)
  afterAll(stopTestDb)

  test('cancels a statement over its limit; later statements have none', async () => {
    const user = getTestUser()

    await expect(queryWithTimeLimit(user, 'SELECT pg_sleep($1)', [2], 200)).rejects.toSatisfy(
      isStatementTimeout,
    )

    expect((await query(user, 'SHOW statement_timeout')).rows).toEqual([{ statement_timeout: '0' }])
  })

  test('answers a statement within its limit', async () => {
    const result = await queryWithTimeLimit(getTestUser(), 'SELECT $1::int AS n', [7], 5000)
    expect(result.rows).toEqual([{ n: 7 }])
  })

  test('queryUserPattern answers a 400 for a slow pattern', async () => {
    await expect(queryUserPattern(getTestUser(), 'SELECT pg_sleep($1)', [2], 200)).rejects.toMatchObject({
      message: 'The pattern took too long to match',
      status: 400,
    })
  })
})
