import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, expect, inject, test } from 'vitest'

import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import { type CentralDb, createCentralDb } from './central-db.ts'
import { readInvitationsCancelledAt } from './invitation.ts'

const CONTAINER_TIMEOUT = 120_000
const centralDatabase = `central_invitation_${randomBytes(4).toString('hex')}`
let admin: Client
let centralPool: UserDb
let centralDb: CentralDb

beforeAll(async () => {
  const uri = inject('pgAdminUri')
  if (!uri) {
    throw new Error('Test database not available: this run started without the integration global setup')
  }
  admin = new Client({ connectionString: uri })
  await admin.connect()
  await admin.query(format('CREATE DATABASE %I', centralDatabase))
  const centralUri = new URL(uri)
  centralUri.pathname = `/${centralDatabase}`
  centralPool = createRolePool({ connectionString: centralUri.toString(), max: 3 })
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

test('the cancellation is null until stored, then the last one stored, to the millisecond', async () => {
  expect(await readInvitationsCancelledAt(centralDb)).toBeNull()

  for (const at of ['2026-12-26T10:00:00.123Z', '2026-12-26T11:00:00.456Z']) {
    await centralDb.setServerSetting('invitations_cancelled_at', at)
    expect(await readInvitationsCancelledAt(centralDb)).toEqual(new Date(at))
  }
})
