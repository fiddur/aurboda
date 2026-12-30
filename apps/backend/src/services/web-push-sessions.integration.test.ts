import { randomBytes } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, beforeAll, beforeEach, describe, expect, inject, test } from 'vitest'

import { createAuth, sessionAfter } from '../auth.ts'
import { insertNotification } from '../db/index.ts'
import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { createAccountRecovery } from './account-recovery.ts'
import { type CentralDb, createCentralDb } from './central-db.ts'
import { createPasswordChange, createPasswordRemoval } from './password-change.ts'
import { createTokenBucketLimiter } from './rate-limit.ts'
import { createSessionConfirmations } from './session-confirmations.ts'
import { createSessionRevocation } from './session-revocation.ts'
import { createSessionsValidFrom } from './sessions-valid-from.ts'
import { createWaysIn } from './ways-in.ts'
import { createWebPush, pushEndpointHash } from './web-push.ts'

const CONTAINER_TIMEOUT = 120_000
const SECRET = 'test-secret-key-32-bytes-long!!!'
const HERE = 'https://push.example/send/here'
const ELSEWHERE = 'https://push.example/send/elsewhere'

const centralDatabase = `central_push_${randomBytes(4).toString('hex')}`
let admin: Client
let centralPool: UserDb
let centralDb: CentralDb

beforeAll(async () => {
  await startTestDb()
  const uri = new URL(inject('pgAdminUri')!)
  admin = new Client({ connectionString: uri.toString() })
  await admin.connect()
  await admin.query(format('CREATE DATABASE %I', centralDatabase))
  uri.pathname = `/${centralDatabase}`
  centralPool = createRolePool({ connectionString: uri.toString(), max: 3 })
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
  await stopTestDb()
})

beforeEach(async () => {
  await cleanTestDb()
  await centralPool.query('TRUNCATE TABLE account_email_tokens, session_confirmations, user_accounts')
})

/** What one backend process holds: the times it has read, the session check and push. */
const startProcess = async () => {
  const cache = createSessionsValidFrom({ list: centralDb.listSessionsValidFrom })
  await cache.load()
  const auth = createAuth(SECRET, { sessionsValidFrom: cache.get })
  const sent: string[] = []
  const lookup = { during: async () => {} }
  const webPush = createWebPush({
    assertPublic: () => lookup.during(),
    auth,
    getVapidKeys: async () => ({ private_key: 'private', public_key: 'public' }),
    send: async ({ endpoint }) => void sent.push(endpoint),
    sessionsValidFrom: cache.get,
    webHost: 'https://aurboda.example',
  })
  const subscribe = (endpoint: string, askingToken: string) =>
    webPush.subscribe(getTestUser(), { endpoint, keys: { auth: 'a', p256dh: 'p' } }, { askingToken })
  const reachedByPush = async () => {
    const notification = await insertNotification(getTestUser(), {
      in_app: true,
      push: true,
      title: 'Stretch',
      type: 'reminder',
    })
    sent.length = 0
    await webPush.deliverNotification(getTestUser(), notification!.id)
    return sent.toSorted()
  }
  const isSignedIn = (token: string) => {
    try {
      return auth.getUsernameFromToken(token) === getTestUser()
    } catch {
      return false
    }
  }
  return { auth, cache, isSignedIn, lookup, reachedByPush, subscribe, webPush }
}

type Process = Awaited<ReturnType<typeof startProcess>>

/** The account's owner is signed in and gets pushes in two browsers. */
const twoBrowsers = async () => {
  const user = getTestUser()
  await centralDb.ensureUserAccount(user, { createdAt: new Date(), preExisting: false })
  await centralDb.setUserEmail(user, 'owner@example.com', new Date())
  await centralDb.markEmailVerified(user, 'owner@example.com')
  const server = await startProcess()
  const [here, elsewhere] = [2000, 1000].map((ago) =>
    server.auth.createToken(user, { issuedAt: new Date(Date.now() - ago), renewable: true }),
  )
  await server.subscribe(HERE, here)
  await server.subscribe(ELSEWHERE, elsewhere)
  expect(await server.reachedByPush()).toEqual([ELSEWHERE, HERE])
  return { elsewhere, here, server }
}

const accountServices = (
  { auth, cache }: Process,
  setSessionsValidFrom: CentralDb['setSessionsValidFrom'] = centralDb.setSessionsValidFrom,
) => {
  const confirmations = createSessionConfirmations({ auth, store: centralDb })
  const createSessionToken = (user: string, issuedAt: Date) => confirmations.signIn(user, { issuedAt })
  const shared = {
    audit: async () => {},
    carryOver: confirmations.carryOver,
    createToken: auth.createToken,
    hasAccountRow: async () => true,
    sessionsEnded: cache.set,
    setSessionsValidFrom,
  }
  const passwords = {
    ...shared,
    auth,
    checkPassword: async () => true,
    createSessionToken,
    getPasswordLogin: async () => true,
    hasOtherWayIn: async () => true,
    mailer: { sendAccountEmail: async () => 'sent' as const },
    passwordSignIn: async () => true,
    setPassword: async () => {},
    setPasswordLogin: centralDb.setPasswordLogin,
  }
  const limiter = createTokenBucketLimiter({ capacity: 5, refill_per_second: 0 }, Date.now)
  return {
    changePassword: createPasswordChange(passwords),
    recovery: createAccountRecovery({
      ...passwords,
      centralDb,
      clearFailedLogins: () => {},
      isValidUsername: () => true,
      mailer: { isConfigured: async () => true, send: async () => ({ ok: true }) },
      newToken: () => 'reset-token',
      pruneAuditLog: async () => {},
      recoveryLimiter: limiter,
      verificationLimiter: limiter,
      waysIn: createWaysIn({ auth }),
      webHost: 'https://aurboda.example',
    }),
    removePassword: createPasswordRemoval(passwords),
    sessions: createSessionRevocation({ ...shared, userExists: async () => true }),
  }
}

type Services = ReturnType<typeof accountServices>

const attempt = () => ({ allowed: true as const, inconclusive: () => {}, succeeded: () => {} })

/** Each resolves to the answer that carries the new session, or to null when it hands out none. */
const ENDINGS: [
  string,
  (services: Services, user: string, here: string) => Promise<{ ok: boolean; token?: string } | null>,
][] = [
  ['"Sign out everywhere"', ({ sessions }, user, here) => sessions.signOutEverywhere(user, () => true, here)],
  [
    'an admin signing the user out',
    async ({ sessions }, user) => {
      expect(await sessions.signOutUser(user, 'admin')).toEqual({ ok: true })
      return null
    },
  ],
  [
    'a password change',
    ({ changePassword }, user, here) =>
      changePassword(user, { current_password: 'old', new_password: 'new' }, attempt, here),
  ],
  [
    'a password removal',
    ({ removePassword }, user, here) => removePassword(user, { current_password: 'old' }, attempt, here),
  ],
  [
    'a password reset by email',
    async ({ recovery }, user) => {
      await recovery.requestRecovery(user)
      return recovery.completeRecovery('reset-token', 'new password')
    },
  ],
]

describe('a push subscription counts as long as the session that made it', () => {
  test.each(ENDINGS)('after %s only the browser that goes on is pushed to', async (_name, end) => {
    const user = getTestUser()
    const { elsewhere, here, server } = await twoBrowsers()

    const answer = await end(accountServices(server), user, here)
    expect(await server.reachedByPush()).toEqual([])
    expect(await server.webPush.list(user)).toEqual([])
    expect(await server.webPush.list(user, pushEndpointHash(HERE))).toMatchObject([
      { current: true, session_ended: true },
    ])
    const otherProcess = await startProcess()
    expect(await otherProcess.reachedByPush()).toEqual([])

    if (answer && !answer.token) throw new Error(`not done: ${JSON.stringify(answer)}`)
    const goesOn =
      answer?.token ?? server.auth.createToken(user, { issuedAt: sessionAfter(server.cache.get(user)!) })
    expect(await server.subscribe(HERE, goesOn)).toMatchObject({ status: 'ok' })
    expect(await server.subscribe(ELSEWHERE, elsewhere)).toEqual({ status: 'signed_out' })
    expect(await server.reachedByPush()).toEqual([HERE])
    expect(await otherProcess.reachedByPush()).toEqual([HERE])
    const listed = await server.webPush.list(user, pushEndpointHash(HERE))
    expect(listed).toMatchObject([{ current: true }])
    expect(listed[0]).not.toHaveProperty('session_ended')
  })

  test('a browser that subscribes while the sessions are ended is not pushed to', async () => {
    const { here, server } = await twoBrowsers()
    server.lookup.during = async () => {
      server.lookup.during = async () => {}
      await accountServices(server).sessions.signOutUser(getTestUser(), 'admin')
      await sleep(5)
    }
    expect(await server.subscribe(HERE, here)).toEqual({ status: 'signed_out' })
    expect(await server.reachedByPush()).toEqual([])
  })

  test('also when storing the time fails: in every process the two agree', async () => {
    const { elsewhere, here, server } = await twoBrowsers()
    const { sessions } = accountServices(server, async () => {
      throw new Error('no connection')
    })
    await expect(sessions.signOutEverywhere(getTestUser(), () => true, here)).rejects.toThrow('no connection')

    expect([here, elsewhere].map(server.isSignedIn)).toEqual([false, false])
    expect(await server.reachedByPush()).toEqual([])

    const otherProcess = await startProcess()
    expect([here, elsewhere].map(otherProcess.isSignedIn)).toEqual([true, true])
    expect(await otherProcess.reachedByPush()).toEqual([ELSEWHERE, HERE])
  })
})
