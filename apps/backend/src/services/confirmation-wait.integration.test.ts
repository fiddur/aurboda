import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, expect, inject, test, vi } from 'vitest'

import { countUnreadNotifications, listNotifications } from '../db/notifications.ts'
import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import { getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { type CentralDb, createCentralDb } from './central-db.ts'
import { createConfirmationWait } from './confirmation-wait.ts'
import { notifier, setNotificationPushEnqueuer } from './notifications.ts'

const CONTAINER_TIMEOUT = 120_000
const CENTRAL_CONNECTIONS = 2
const STARTS = 12

const centralDatabase = `central_wait_${randomBytes(4).toString('hex')}`
let admin: Client
let centralPool: UserDb
let centralDb: CentralDb

beforeAll(async () => {
  await startTestDb()
  const uri = new URL(inject('pgAdminUri') ?? '')
  admin = new Client({ connectionString: uri.toString() })
  await admin.connect()
  await admin.query(format('CREATE DATABASE %I', centralDatabase))
  uri.pathname = `/${centralDatabase}`
  centralPool = createRolePool({ connectionString: uri.toString(), max: CENTRAL_CONNECTIONS })
  centralDb = createCentralDb({
    getClient: async () => centralPool,
    withTransaction: (fn) => withTransaction(centralPool, fn),
  })
  await centralDb.initializeCentralDb()
}, CONTAINER_TIMEOUT)

afterAll(async () => {
  setNotificationPushEnqueuer(null)
  await centralPool?.end()
  await admin?.query(format('DROP DATABASE IF EXISTS %I WITH (FORCE)', centralDatabase)).catch(() => {})
  await admin?.end()
  await stopTestDb()
})

// Each start holds a central connection until the notice is stored. Should storing it take one too, these wait
// for each other for ever.
test('more starts at once than there are central connections are all told and stored', async () => {
  const user = getTestUser()
  const enqueuePush = vi.fn(() => new Promise<void>(() => {}))
  setNotificationPushEnqueuer(enqueuePush)
  let now = Date.now()
  const { start } = createConfirmationWait({
    audit: async () => {},
    limiter: { giveBack: () => {}, take: () => ({ allowed: true }) },
    now: () => new Date(now++),
    raise: notifier.raise,
    sendAccountEmail: async () => 'not_configured',
    store: centralDb,
  })
  const tokens = Array.from({ length: STARTS }, (_, nth) => `token-${nth}`)

  const started = await Promise.all(tokens.map((token) => start(user, token)))

  expect(started).toEqual(tokens.map(() => ({ ok: true })))
  expect(await countUnreadNotifications(user)).toBe(STARTS)
  expect(await listNotifications(user, { limit: 1 })).toMatchObject([
    { in_app: true, push: true, read_at: null, type: 'confirm_wait' },
  ])
  expect(enqueuePush).toHaveBeenCalledTimes(STARTS)
  const { rows } = await centralPool.query('SELECT count(*)::int AS waits FROM session_confirmations')
  expect(rows).toEqual([{ waits: STARTS }])
})
