/**
 * `/login` behaviour: what counts as a rejected credential, what counts as a
 * server fault, and what work the route is allowed to do on the way through.
 */
import type { AndroidApp } from '@aurboda/api-spec'

import { tokenScopes, writeTokenScopes } from '@aurboda/api-spec'
import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { SessionConfirmations } from '../services/session-confirmations.ts'

import { type Auth, createAuth } from '../auth.ts'
import { httpError, isHttpError } from '../http-error.ts'
import { plainTokenHash } from '../services/api-token-hash.ts'
import { createSignupBudget, createTokenBucketLimiter, RATE_LIMITS } from '../services/rate-limit.ts'
import { createSessionsValidFrom } from '../services/sessions-valid-from.ts'
import { createMemoryConfirmationStore, createTestConfirmations } from '../test/confirmations.ts'
import { createFakeApiTokensDb } from '../test/fake-api-tokens-db.ts'
import { createRateLimits, mountRateLimits, type RateLimits } from './rate-limit-middleware.ts'

vi.mock('../db/index.ts', () => ({
  getNotificationPreference: vi.fn(async () => null),
  initializeSchema: vi.fn(async () => {}),
  insertNotification: vi.fn(async () => null),
  isInvalidPasswordError: vi.fn(),
  loginToUserDb: vi.fn(async () => {}),
  makeNewUserDb: vi.fn(async () => {}),
  migrateSchema: vi.fn(async () => {}),
  query: vi.fn(async () => ({ rowCount: 1, rows: [{ usename: 'alice' }] })),
  schemaInitialized: vi.fn(async () => true),
  upsertUserSettings: vi.fn(async () => ({})),
}))

vi.mock('../services/audit-log.ts', () => ({
  auditInfo: vi.fn(),
  auditWarn: vi.fn(),
  pruneAuditLog: vi.fn(async () => {}),
}))

const db = await import('../db/index.ts')
const auditLog = await import('../services/audit-log.ts')
const { PASSWORD_LOGIN_OFF_ERROR, PASSWORD_SIGNUP_OFF_ERROR, registerAuthRoutes } =
  await import('./auth-routes.ts')

const pgError = (code: string, message = 'pg failure') => Object.assign(new Error(message), { code })

const ensureUserAccount = vi.fn(async () => true)
const isUsernameDeleted = vi.fn(async (_username: string) => false)
const setUserEmail = vi.fn(async (): Promise<object | null> => ({}))

const createFailedLogins = (now: () => number = Date.now) =>
  createRateLimits({
    accountOf: () => undefined,
    clientIp: () => '203.0.113.7',
    now,
    uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, now),
  }).failedLogins

const confirmationWays = async () => ({
  passkey: false,
  password: true,
  providers: [],
  recovery_email: false,
})

const fakeAuth = { createToken: vi.fn(() => 'signed-token'), getUsernameFromToken: () => 'alice' }

const buildApp = ({
  androidApp = null,
  auth = fakeAuth,
  blogUsername = null,
  confirmations = createTestConfirmations({ auth }),
  limits,
  failedLogins = createFailedLogins(),
  now,
  signupMode = 'closed',
  settings = {},
  users = ['fiddur', 'alice'],
  passwordOnly = async () => false,
  userExists = async (username) => users.includes(username),
}: {
  androidApp?: AndroidApp | null
  auth?: Pick<Auth, 'createToken' | 'getUsernameFromToken'>
  blogUsername?: string | null
  confirmations?: SessionConfirmations
  /** Mounts these limits ahead of the routes, as the server does. */
  limits?: RateLimits
  failedLogins?: ReturnType<typeof createFailedLogins>
  now?: () => Date
  signupMode?: string
  settings?: Record<string, unknown>
  users?: string[]
  passwordOnly?: (username: string) => Promise<boolean>
  userExists?: (username: string) => Promise<boolean>
} = {}) => {
  const httpd = express()
  if (limits) mountRateLimits(httpd, limits)
  httpd.use(express.json())

  registerAuthRoutes({
    androidApp,
    auth: auth as never,
    authMiddleware: ((_req: express.Request, _res: express.Response, next: express.NextFunction) =>
      next()) as never,
    centralDb: {
      ensureUserAccount,
      getAdminCount: vi.fn(async () => 1),
      getAdmins: vi.fn(async () => ['fiddur']),
      getAuditLogRetentionDays: vi.fn(async () => 30),
      getServerSetting: vi.fn(async (key: string) =>
        key === 'blog_username' ? blogUsername : (settings[key] ?? null),
      ),
      getSignupMode: vi.fn(async () => signupMode),
      isAdmin: vi.fn(async () => false),
      isUsernameDeleted,
      setUserEmail,
    } as never,
    clearApiTokenNotice: async () => {},
    confirmations,
    confirmationWait: {} as never,
    confirmationWays,
    failedLogins,
    httpd,
    invitationAuth: {} as never,
    now,
    passwordOnly: { isPasswordOnly: vi.fn(passwordOnly) },
    serviceRole: 'aurboda_service',
    sessionRevocation: {} as never,
    signupBudget: limits?.signupBudget ?? createSignupBudget(Date.now),
    unauthorized: httpError(401, 'Unauthorized'),
    userDb: {} as never,
    userExists,
  })

  httpd.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(isHttpError(err) ? err.status : 500).json({ error: err.message, success: false })
  })

  return httpd
}

const login = (body: unknown) =>
  supertest(buildApp())
    .post('/login')
    .send(body as object)

beforeEach(() => {
  vi.clearAllMocks()
  isUsernameDeleted.mockResolvedValue(false)
  vi.mocked(db.query).mockResolvedValue({ rowCount: 1, rows: [{ usename: 'alice' }] } as never)
  vi.mocked(db.loginToUserDb).mockResolvedValue(undefined)
  vi.mocked(db.isInvalidPasswordError).mockReturnValue(false)
})

describe('GET /status', () => {
  test('tells which Android app the server carries, null for none', async () => {
    const androidApp = {
      sha256: 'a'.repeat(64),
      size_bytes: 31_000_000,
      version_code: 2670,
      version_name: '1.0.2670',
    }
    const carrying = await supertest(buildApp({ androidApp })).get('/status')
    expect(carrying.body.android_app).toEqual(androidApp)
    const without = await supertest(buildApp()).get('/status')
    expect(without.body.android_app).toBeNull()
  })

  test('says the official feed is on when it lists a user', async () => {
    const response = await supertest(
      buildApp({
        settings: { official_feed: { remote_authors: [], tags: ['aurboda'], users: ['ghost', 'fiddur'] } },
      }),
    ).get('/status')
    expect(response.status).toBe(200)
    expect(response.body.official_feed).toBe(true)
    expect(response.body).not.toHaveProperty('blog_username')
  })

  test('says on for a feed of remote authors only, with no local user', async () => {
    const response = await supertest(
      buildApp({
        settings: {
          official_feed: { remote_authors: ['fiddur@aurboda.net'], tags: ['aurbodablog'], users: [] },
        },
        users: [],
      }),
    ).get('/status')
    expect(response.body.official_feed).toBe(true)
  })

  test('reads a legacy blog user as an official feed', async () => {
    const response = await supertest(buildApp({ blogUsername: 'fiddur' })).get('/status')
    expect(response.body.official_feed).toBe(true)
  })

  test('says whether passwords sign in, on when never set', async () => {
    expect((await supertest(buildApp()).get('/status')).body.password_sign_in).toBe(true)
    const off = await supertest(buildApp({ settings: { password_sign_in: false } })).get('/status')
    expect(off.body.password_sign_in).toBe(false)
  })

  test('says off when no official feed is configured', async () => {
    const response = await supertest(buildApp()).get('/status')
    expect(response.body.official_feed).toBe(false)
  })

  test('says off when every listed user has been deleted since', async () => {
    const response = await supertest(
      buildApp({
        settings: { official_feed: { remote_authors: [], tags: [], users: ['fiddur'] } },
        users: [],
      }),
    ).get('/status')
    expect(response.status).toBe(200)
    expect(response.body.official_feed).toBe(false)
  })
})

describe('POST /login', () => {
  test('slows down a username after repeated wrong passwords, and a later success clears it', async () => {
    let now = 0
    const http = supertest(buildApp({ failedLogins: createFailedLogins(() => now) }))
    const attempt = (password: string) => http.post('/login').send({ password, username: 'alice' })
    vi.mocked(db.loginToUserDb).mockImplementation(async (_user, password) => {
      if (password !== 'secret') throw new Error('bad password')
    })
    vi.mocked(db.isInvalidPasswordError).mockReturnValue(true)

    for (let i = 0; i <= RATE_LIMITS.failed_logins_by_username.free_failures; i++) {
      expect((await attempt('wrong')).status).toBe(401)
    }

    const slowed = await attempt('secret')
    expect(slowed.status).toBe(429)
    expect(slowed.headers['retry-after']).toBe('1')
    expect(slowed.body).toEqual({
      error: 'Too many failed sign-in attempts. Try again in 1 second.',
      success: false,
    })
    expect(db.loginToUserDb).toHaveBeenCalledTimes(RATE_LIMITS.failed_logins_by_username.free_failures + 1)

    now += 1000
    expect((await attempt('secret')).status).toBe(200)
    expect((await attempt('wrong')).status).toBe(401)
    expect((await attempt('wrong')).status).toBe(401)
  })

  test('guesses sent together past the free failures do not all reach the password check', async () => {
    const http = supertest(buildApp({ failedLogins: createFailedLogins(() => 0) }))
    const attempt = () => http.post('/login').send({ password: 'wrong', username: 'alice' })
    vi.mocked(db.isInvalidPasswordError).mockReturnValue(true)
    vi.mocked(db.loginToUserDb).mockRejectedValue(new Error('bad password'))
    for (let i = 0; i < RATE_LIMITS.failed_logins_by_username.free_failures; i++) {
      expect((await attempt()).status).toBe(401)
    }

    let rejectPending: (err: Error) => void = () => {}
    let reached: () => void = () => {}
    const pendingReached = new Promise<void>((resolve) => (reached = resolve))
    vi.mocked(db.loginToUserDb).mockClear()
    vi.mocked(db.loginToUserDb).mockImplementation(
      () =>
        new Promise<void>((_resolve, reject) => {
          rejectPending = reject
          reached()
        }),
    )

    const first = attempt().then((r) => r)
    await pendingReached
    const second = await attempt()
    expect(second.status).toBe(429)
    rejectPending(new Error('bad password'))
    expect((await first).status).toBe(401)
    expect(db.loginToUserDb).toHaveBeenCalledTimes(1)
  })

  test('issues a token for a correct password', async () => {
    const response = await login({ password: 'secret', username: 'alice' })

    expect(response.status).toBe(200)
    expect(response.body.token).toBe('signed-token')
    expect(db.loginToUserDb).toHaveBeenCalledWith('alice', 'secret')
  })

  test('confirms the session it starts', async () => {
    const confirmations = createTestConfirmations({ auth: fakeAuth })
    const response = await supertest(buildApp({ confirmations }))
      .post('/login')
      .send({ password: 'secret', username: 'alice' })
    expect(await confirmations.confirmedUntil('alice', response.body.token)).toBeInstanceOf(Date)
  })

  test('answers as before when the confirmation cannot be recorded, and logs that', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const confirmations = createTestConfirmations({
      auth: fakeAuth,
      store: {
        ...createMemoryConfirmationStore().store,
        saveSessionConfirmation: async () => {
          throw pgError('42P01', 'relation "session_confirmations" does not exist')
        },
      },
    })
    const response = await supertest(buildApp({ confirmations }))
      .post('/login')
      .send({ password: 'secret', username: 'alice' })

    expect(response.status).toBe(200)
    expect(response.body).toEqual({ is_admin: false, token: 'signed-token' })
    expect(consoleError).toHaveBeenCalledTimes(1)
    consoleError.mockRestore()
  })

  describe('while the sessions of the account are being ended', () => {
    const setup = () => {
      const clock = { now: Date.UTC(2026, 11, 25, 12) }
      const sessionsValidFrom = createSessionsValidFrom({ list: async () => [] })
      const auth = createAuth('test-secret-key-32-bytes-long!!!', {
        now: () => clock.now,
        sessionsValidFrom: sessionsValidFrom.get,
      })
      const http = supertest(
        buildApp({
          auth,
          failedLogins: createFailedLogins(() => clock.now),
          now: () => new Date(clock.now),
        }),
      )
      return {
        auth,
        clock,
        endSessions: () => sessionsValidFrom.set('alice', new Date(clock.now)),
        signIn: () => http.post('/login').send({ password: 'secret', username: 'alice' }),
      }
    }

    test.each([0, 5])(
      'a password checked %i ms before starts no session, and the next one does',
      async (ms) => {
        const { auth, clock, endSessions, signIn } = setup()
        vi.mocked(db.loginToUserDb).mockImplementationOnce(async () => {
          clock.now += ms
          endSessions()
          clock.now += 5
        })
        const refused = await signIn()
        expect(refused.status).toBe(401)
        expect(refused.body).toEqual({ error: 'Unauthorized', success: false })

        const next = await signIn()
        expect(next.status).toBe(200)
        expect(auth.getUsernameFromToken(next.body.token)).toBe('alice')
      },
    )

    test('a password checked right after starts one', async () => {
      const { auth, clock, endSessions, signIn } = setup()
      endSessions()
      clock.now += 1
      expect(auth.getUsernameFromToken((await signIn()).body.token)).toBe('alice')
    })

    test('such a refusal is not a failed login', async () => {
      const { clock, endSessions, signIn } = setup()
      vi.mocked(db.loginToUserDb).mockImplementation(async () => endSessions())
      for (let i = 0; i <= RATE_LIMITS.failed_logins_by_username.free_failures; i++) {
        expect((await signIn()).status).toBe(401)
      }
      vi.mocked(db.loginToUserDb).mockResolvedValue(undefined)
      clock.now += 1
      expect((await signIn()).status).toBe(200)
    })

    test('nor does it clear the failed ones before it', async () => {
      const { endSessions, signIn } = setup()
      vi.mocked(db.isInvalidPasswordError).mockReturnValue(true)
      vi.mocked(db.loginToUserDb).mockRejectedValue(new Error('bad password'))
      const fail = async (times: number) => {
        for (let i = 0; i < times; i++) expect((await signIn()).status).toBe(401)
      }
      await fail(RATE_LIMITS.failed_logins_by_username.free_failures)
      vi.mocked(db.loginToUserDb).mockImplementationOnce(async () => endSessions())
      await fail(1)
      await fail(1)
      expect((await signIn()).status).toBe(429)
    })
  })

  test('trims the username but sends the password exactly as typed', async () => {
    const response = await login({ password: ' secret ', username: ' alice ' })

    expect(response.status).toBe(200)
    expect(db.loginToUserDb).toHaveBeenCalledWith('alice', ' secret ')
  })

  test('rejects a name without a database, such as another role, without a password check', async () => {
    const response = await login({ password: 'secret', username: 'nobody' })

    expect(response.status).toBe(401)
    expect(response.body).toEqual({ error: 'Unauthorized', success: false })
    expect(db.loginToUserDb).not.toHaveBeenCalled()
  })

  test('answers the service role as an unknown name, whatever the password, and books each failure', async () => {
    const http = supertest(
      buildApp({ failedLogins: createFailedLogins(() => 0), users: ['alice', 'aurboda_service'] }),
    )
    const attempts = async (username: string) => {
      const answers = []
      for (let i = 0; i <= RATE_LIMITS.failed_logins_by_username.free_failures + 1; i++) {
        const { body, status } = await http.post('/login').send({ password: `guess${i}`, username })
        answers.push({ body, status })
      }
      return answers
    }

    const serviceRole = await attempts('aurboda_service')

    expect(serviceRole[0]).toEqual({ body: { error: 'Unauthorized', success: false }, status: 401 })
    expect(serviceRole.at(-1)?.status).toBe(429)
    expect(serviceRole).toEqual(await attempts('nobody'))
    expect(db.loginToUserDb).not.toHaveBeenCalled()
  })

  test('a failed account lookup is no failed login', async () => {
    const http = supertest(
      buildApp({
        failedLogins: createFailedLogins(() => 0),
        userExists: async () => {
          throw new Error('connection terminated')
        },
      }),
    )
    for (let i = 0; i <= RATE_LIMITS.failed_logins_by_username.free_failures + 1; i++) {
      const response = await http.post('/login').send({ password: 'secret', username: 'alice' })
      expect(response.status).toBe(500)
    }
    expect(db.loginToUserDb).not.toHaveBeenCalled()
  })

  test('rejects a missing password rather than passing undefined down', async () => {
    const response = await login({ username: 'alice' })

    expect(response.status).toBe(401)
    expect(db.loginToUserDb).not.toHaveBeenCalled()
  })

  test('answers 401 to a request with no body at all, as to an empty one', async () => {
    const response = await supertest(buildApp()).post('/login')

    expect(response.status).toBe(401)
    expect(response.body.error).toBe('Unauthorized')
    expect(db.loginToUserDb).not.toHaveBeenCalled()
  })

  test('answers 401 to a body in a content type the JSON parser skips', async () => {
    const response = await supertest(buildApp())
      .post('/login')
      .set('Content-Type', 'text/plain')
      .send('username=alice&password=secret')

    expect(response.status).toBe(401)
    expect(response.body.error).toBe('Unauthorized')
  })

  test('rejects an empty password without asking the database', async () => {
    const response = await login({ password: '', username: 'alice' })

    expect(response.status).toBe(401)
    expect(db.loginToUserDb).not.toHaveBeenCalled()
  })

  test('answers 401 when Postgres rejects the password', async () => {
    vi.mocked(db.loginToUserDb).mockRejectedValue(pgError('28P01', 'password authentication failed'))
    vi.mocked(db.isInvalidPasswordError).mockReturnValue(true)

    const response = await login({ password: 'wrong', username: 'alice' })

    expect(response.status).toBe(401)
    expect(response.body.error).toBe('Unauthorized')
  })

  test('answers 503, not 401, when the database cannot be reached', async () => {
    // Reporting this as a bad credential is what made the outage invisible:
    // the user saw "wrong password" and the logs said nothing.
    vi.mocked(db.loginToUserDb).mockRejectedValue(pgError('08006', 'connection terminated'))
    vi.mocked(db.isInvalidPasswordError).mockReturnValue(false)

    const response = await login({ password: 'secret', username: 'alice' })

    expect(response.status).toBe(503)
    expect(response.body.error).not.toBe('Unauthorized')
  })

  test('answers 503 when a connect timeout expires', async () => {
    vi.mocked(db.loginToUserDb).mockRejectedValue(new Error('timeout expired'))

    const response = await login({ password: 'secret', username: 'alice' })

    expect(response.status).toBe(503)
  })

  test('never leaks the pg failure to an anonymous caller', async () => {
    // The central handler replies with `err.message`, and a pg failure names
    // internal hosts, database names and connection limits.
    vi.mocked(db.loginToUserDb).mockRejectedValue(pgError('08006', 'connect ECONNREFUSED 10.0.0.7:5432'))

    const response = await login({ password: 'secret', username: 'alice' })

    expect(JSON.stringify(response.body)).not.toContain('ECONNREFUSED')
    expect(JSON.stringify(response.body)).not.toContain('10.0.0.7')
  })

  test('passes on an error written for the client, and does not count it as a failed login', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.mocked(db.loginToUserDb).mockRejectedValue(httpError(503, 'Password sign-in does not work'))
    vi.mocked(db.isInvalidPasswordError).mockReturnValue(false)
    const app = buildApp()

    for (let i = 0; i <= RATE_LIMITS.failed_logins_by_username.free_failures + 1; i++) {
      const response = await supertest(app).post('/login').send({ password: 'secret', username: 'alice' })
      expect(response.status).toBe(503)
      expect(response.body.error).toBe('Password sign-in does not work')
    }
    consoleError.mockRestore()
  })

  test('does no schema work at all — login only authenticates', async () => {
    // migrateSchema is ~130 statements including full-table rewrites, and even
    // the cheap `schemaInitialized` check belongs to the migration triggers
    // (the deploy sweep, the auth middleware, the lazy retry), not to login.
    const response = await login({ password: 'secret', username: 'alice' })

    expect(response.status).toBe(200)
    expect(db.migrateSchema).not.toHaveBeenCalled()
    expect(db.initializeSchema).not.toHaveBeenCalled()
    expect(db.schemaInitialized).not.toHaveBeenCalled()
  })
})

describe('POST /login with password sign-in off', () => {
  const off = { password_sign_in: false }

  test('a password-only account signs in and is told to add another way in', async () => {
    const isPasswordOnly = vi.fn(async () => true)
    const response = await supertest(buildApp({ passwordOnly: isPasswordOnly, settings: off }))
      .post('/login')
      .send({ password: 'secret', username: 'alice' })
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ add_login_method: true, is_admin: false, token: 'signed-token' })
    expect(isPasswordOnly).toHaveBeenCalledWith('alice')
  })

  test('an account with another way in is refused with the sentence, after a right password', async () => {
    const response = await supertest(buildApp({ settings: off }))
      .post('/login')
      .send({ password: 'secret', username: 'alice' })
    expect(response.status).toBe(403)
    expect(response.body).toEqual({ error: PASSWORD_LOGIN_OFF_ERROR, success: false })
    expect(db.loginToUserDb).toHaveBeenCalledWith('alice', 'secret')
  })

  test('a wrong password is answered exactly as with passwords on', async () => {
    vi.mocked(db.loginToUserDb).mockRejectedValue(pgError('28P01', 'password authentication failed'))
    vi.mocked(db.isInvalidPasswordError).mockReturnValue(true)
    const isPasswordOnly = vi.fn(async () => false)
    const offAnswer = await supertest(buildApp({ passwordOnly: isPasswordOnly, settings: off }))
      .post('/login')
      .send({ password: 'wrong', username: 'alice' })
    const onAnswer = await login({ password: 'wrong', username: 'alice' })
    expect(offAnswer.status).toBe(401)
    expect(offAnswer.body).toEqual(onAnswer.body)
    expect(isPasswordOnly).not.toHaveBeenCalled()
  })

  test('a refusal is no failed login, and clears none either', async () => {
    const http = supertest(buildApp({ failedLogins: createFailedLogins(() => 0), settings: off }))
    vi.mocked(db.loginToUserDb).mockImplementation(async (_user, password) => {
      if (password !== 'secret') throw new Error('bad password')
    })
    vi.mocked(db.isInvalidPasswordError).mockReturnValue(true)
    const free = RATE_LIMITS.failed_logins_by_username.free_failures
    for (let i = 0; i < free; i++) {
      expect((await http.post('/login').send({ password: 'wrong', username: 'alice' })).status).toBe(401)
    }
    for (let i = 0; i < 3; i++) {
      expect((await http.post('/login').send({ password: 'secret', username: 'alice' })).status).toBe(403)
    }
    expect((await http.post('/login').send({ password: 'wrong', username: 'alice' })).status).toBe(401)
    expect((await http.post('/login').send({ password: 'secret', username: 'alice' })).status).toBe(429)
  })
})

describe('POST /signup with password sign-in off', () => {
  test('is refused with the sentence, and no account is made', async () => {
    const response = await supertest(buildApp({ settings: { password_sign_in: false }, signupMode: 'open' }))
      .post('/signup')
      .send({ password: 'secret', username: 'newbie' })
    expect(response.status).toBe(403)
    expect(response.body).toEqual({ error: PASSWORD_SIGNUP_OFF_ERROR, success: false })
    expect(db.makeNewUserDb).not.toHaveBeenCalled()
  })
})

describe('POST /signup and the ceiling on new accounts', () => {
  const { capacity } = RATE_LIMITS.signups_total
  const setup = (withClientIp = true) => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)
    const limits = createRateLimits({
      accountOf: () => undefined,
      clientIp: (req) => (withClientIp ? req.get('x-client-ip') : undefined),
      now: () => 0,
      uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, () => 0),
    })
    const http = supertest(buildApp({ limits, signupMode: 'open' }))
    let sent = 0
    const signup = (username = `user${sent}`, ip = `client-${sent++}`) =>
      http.post('/signup').set('X-Client-IP', ip).send({ password: 'secret', username })
    const create = async (times: number) => {
      for (let i = 0; i < times; i++) expect((await signup()).status).toBe(200)
    }
    return { create, signup }
  }

  test.each([true, false])('refuses the account after the last one (client IP known: %s)', async (known) => {
    const { create, signup } = setup(known)
    await create(capacity)
    vi.mocked(db.makeNewUserDb).mockClear()

    const refused = await signup()

    expect(refused.status).toBe(429)
    expect(refused.headers['retry-after']).toBe('120')
    expect(refused.body).toEqual({
      error: 'Signups are temporarily limited. Try again in 120 seconds.',
      success: false,
    })
    expect(db.makeNewUserDb).not.toHaveBeenCalled()
  })

  test('100 refused signups from as many addresses leave it full', async () => {
    const { create, signup } = setup()
    for (let i = 0; i < 100; i++) expect((await signup(i % 2 ? 'admin' : 'x')).status).toBe(400)
    await create(capacity)
    expect((await signup()).status).toBe(429)
  })

  test('a signup that fails while its account is made leaves it as it was', async () => {
    const { create, signup } = setup()
    vi.mocked(db.makeNewUserDb).mockRejectedValueOnce(pgError('42710'))
    expect((await signup()).status).toBe(409)
    vi.mocked(db.makeNewUserDb).mockRejectedValueOnce(new Error('disk full'))
    expect((await signup()).status).toBe(500)
    await create(capacity)
    expect((await signup()).status).toBe(429)
  })

  test('a signup refused for its IP leaves it as it was', async () => {
    const { create, signup } = setup()
    for (let i = 0; i < RATE_LIMITS.signups.capacity; i++) {
      expect((await signup(`mine${i}`, 'one-ip')).status).toBe(200)
    }
    for (let i = 0; i < 10; i++) expect((await signup(`more${i}`, 'one-ip')).status).toBe(429)
    await create(capacity - RATE_LIMITS.signups.capacity)
    expect((await signup()).status).toBe(429)
  })
})

describe('POST /signup', () => {
  test('trims the username but keeps the password exactly as typed', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ password: ' pass word ', username: 'alice ' })

    expect(response.status).toBe(200)
    expect(db.makeNewUserDb).toHaveBeenCalledWith(expect.anything(), 'alice', ' pass word ')
    expect(ensureUserAccount).toHaveBeenCalledWith('alice', {
      createdAt: expect.any(Date),
      plan: null,
      preExisting: false,
      trialEndsAt: null,
    })
  })

  test('confirms the session it starts', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)
    const confirmations = createTestConfirmations({ auth: fakeAuth })

    const response = await supertest(buildApp({ confirmations, signupMode: 'open' }))
      .post('/signup')
      .send({ password: 'secret', username: 'alice' })

    expect(response.status).toBe(200)
    expect(await confirmations.confirmedUntil('alice', response.body.token)).toBeInstanceOf(Date)
  })

  test('starts the account on a trial while billing is enabled', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)

    const response = await supertest(
      buildApp({ settings: { billing_enabled: true, trial_days: 30 }, signupMode: 'open' }),
    )
      .post('/signup')
      .send({ password: 'secret', username: 'alice' })

    expect(response.status).toBe(200)
    const [, options] = ensureUserAccount.mock.lastCall as unknown as [
      string,
      { createdAt: Date; trialEndsAt: Date },
    ]
    expect(options).toMatchObject({ plan: 'trial', preExisting: false })
    expect(options.trialEndsAt.getTime() - options.createdAt.getTime()).toBe(30 * 86_400_000)
  })

  test('notifies every admin of the new account', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ password: 'secret', username: 'alice' })

    expect(response.status).toBe(200)
    await vi.waitFor(() =>
      expect(db.insertNotification).toHaveBeenCalledWith(
        'fiddur',
        expect.objectContaining({
          dedupe_key: 'admin_signup:alice',
          link: '/admin/users/alice',
          type: 'admin_signup',
        }),
      ),
    )
  })

  test('refuses a name whose role still exists, as during an account deletion before the name is reserved', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 1, rows: [{ usename: 'leaving' }] } as never)

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ password: 'secret', username: 'leaving' })

    expect(response.status).toBe(409)
    expect(response.body.error).toBe('Username already exists')
    expect(db.makeNewUserDb).not.toHaveBeenCalled()
  })

  test('answers 409 when the role appears between the check and CREATE USER', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)
    vi.mocked(db.makeNewUserDb).mockRejectedValueOnce(pgError('42710', 'role "racer" already exists'))

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ password: 'secret', username: 'racer' })

    expect(response.status).toBe(409)
    expect(response.body.error).toBe('Username already exists')
    expect(ensureUserAccount).not.toHaveBeenCalled()
  })

  test('stores the optional display name and email it was given', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ display_name: ' Ada ', email: ' Ada@Example.com ', password: 'secret', username: 'ada' })

    expect(response.status).toBe(200)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('ada', { display_name: 'Ada' })
    expect(setUserEmail).toHaveBeenCalledWith('ada', 'Ada@Example.com', expect.any(Date))
  })

  test('stores neither without them', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ display_name: '', email: '', password: 'secret', username: 'ada' })

    expect(response.status).toBe(200)
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
    expect(setUserEmail).not.toHaveBeenCalled()
  })

  test('still signs up when storing the profile fails', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)
    setUserEmail.mockRejectedValueOnce(new Error('central down'))
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ email: 'ada@example.com', password: 'secret', username: 'ada' })

    expect(response.status).toBe(200)
    expect(response.body.token).toBe('signed-token')
    expect(errorLog).toHaveBeenCalled()
    errorLog.mockRestore()
  })

  test('signs up without the email, and logs it, when the account row is missing', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)
    setUserEmail.mockResolvedValueOnce(null)
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ email: 'ada@example.com', password: 'secret', username: 'ada' })

    expect(response.status).toBe(200)
    expect(errorLog).toHaveBeenCalledWith('⚠️ Failed to save the signup email for ada:', expect.any(Error))
    errorLog.mockRestore()
  })

  test('refuses a malformed email before creating the account', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ email: 'not-an-email', password: 'secret', username: 'ada' })

    expect(response.status).toBe(400)
    expect(response.body.details).toEqual({ email: ['Not a valid email address'] })
    expect(response.body.error).toBe('Invalid request: email: Not a valid email address')
    expect(db.makeNewUserDb).not.toHaveBeenCalled()
  })

  test.each([
    ['a bidi override', 'Ada\u202Eevil'],
    ['a tab', 'Ada\tLovelace'],
  ])('refuses a display name with %s before creating the account', async (_label, display_name) => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ display_name, password: 'secret', username: 'ada' })

    expect(response.status).toBe(400)
    expect(response.body.details).toEqual({
      display_name: ['Display name must not contain control or bidirectional formatting characters'],
    })
    expect(db.makeNewUserDb).not.toHaveBeenCalled()
  })

  test('answers 400 without a password', async () => {
    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ username: 'ada' })

    expect(response.status).toBe(400)
    expect(response.body.details).toHaveProperty('password')
    expect(db.makeNewUserDb).not.toHaveBeenCalled()
  })

  test('refuses the name of a deleted account as taken', async () => {
    vi.mocked(db.query).mockResolvedValue({ rowCount: 0, rows: [] } as never)
    isUsernameDeleted.mockImplementation(async (username) => username === 'gone')

    const response = await supertest(buildApp({ signupMode: 'open' }))
      .post('/signup')
      .send({ password: 'secret', username: 'gone' })

    expect(response.status).toBe(409)
    expect(response.body.error).toBe('Username already exists')
    expect(db.makeNewUserDb).not.toHaveBeenCalled()
  })
})

describe('GET /status', () => {
  test('says billing is off without trial or price', async () => {
    const response = await supertest(buildApp({ signupMode: 'open' })).get('/status')

    expect(response.body).toMatchObject({ billing_enabled: false, signup_mode: 'open', success: true })
    expect(response.body.trial_days).toBeUndefined()
    expect(response.body.price_text).toBeUndefined()
  })

  test('with billing on, carries the trial length and price for the signup page', async () => {
    const response = await supertest(
      buildApp({ settings: { billing_enabled: true, price_text: '3 € / month', trial_days: 60 } }),
    ).get('/status')

    expect(response.body).toMatchObject({ billing_enabled: true, price_text: '3 € / month', trial_days: 60 })
  })

  test('carries the admin contacts, null when unset', async () => {
    const unset = await supertest(buildApp()).get('/status')
    expect(unset.body).toMatchObject({ contact_fediverse: null, contact_reddit: null })

    const set = await supertest(
      buildApp({ settings: { contact_fediverse: 'fiddur@aurboda.net', contact_reddit: 'fiddur' } }),
    ).get('/status')
    expect(set.body).toMatchObject({ contact_fediverse: 'fiddur@aurboda.net', contact_reddit: 'fiddur' })
  })
  test('says whether providers found from the email are on, on when never set', async () => {
    expect((await supertest(buildApp()).get('/status')).body.oidc_dynamic_registration).toBe(true)
    const off = await supertest(buildApp({ settings: { oidc_dynamic_registration: false } })).get('/status')
    expect(off.body.oidc_dynamic_registration).toBe(false)
  })
})

describe('API tokens', () => {
  const buildTokenApp = (
    count = 0,
    clearApiTokenNotice: (
      user: string,
      id: string,
      expiresAt: string | null,
    ) => Promise<void> = async () => {},
  ) => {
    const { centralDb, rows, seed } = createFakeApiTokensDb()
    for (let i = 0; i < count; i++) seed({ token: `aur_pat_${i}`, username: 'alice' })
    const deleteApiToken = vi.fn(centralDb.deleteApiToken)
    const httpd = express()
    httpd.use(express.json())
    registerAuthRoutes({
      androidApp: null,
      auth: {} as never,
      authMiddleware: ((req: express.Request, _res: express.Response, next: express.NextFunction) => {
        req.user = req.get('x-user') ?? 'alice'
        next()
      }) as never,
      centralDb: { ...centralDb, deleteApiToken, isAdmin: async (name: string) => name === 'root' } as never,
      clearApiTokenNotice,
      confirmations: {} as never,
      confirmationWait: {} as never,
      confirmationWays,
      failedLogins: createFailedLogins(),
      httpd,
      invitationAuth: {} as never,
      passwordOnly: { isPasswordOnly: async () => false },
      serviceRole: 'aurboda_service',
      sessionRevocation: {} as never,
      signupBudget: createSignupBudget(Date.now),
      unauthorized: httpError(401, 'Unauthorized'),
      userDb: {} as never,
      userExists: async () => true,
    })
    return { deleteApiToken, http: supertest(httpd), rows, seed }
  }
  const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString()

  test('creating answers the secret once and stores only its hash, auditing the name and id', async () => {
    const { http, rows } = buildTokenApp()
    const response = await http.post('/auth/tokens').send({ name: '  OwnTracks  ' })

    expect(response.status).toBe(200)
    expect(response.body.token).toMatch(/^aur_pat_/)
    const { created_at, id } = rows[0]!
    expect(response.body.api_token).toEqual({
      created_at: created_at.toISOString(),
      expired: false,
      expires_at: null,
      id,
      last_used_at: null,
      name: 'OwnTracks',
      scopes: null,
      used_scopes: [],
      used_scopes_since: rows[0]!.used_scopes_since!.toISOString(),
    })
    expect(rows[0]!.token_hash).toBe(plainTokenHash(response.body.token))
    expect(JSON.stringify(rows)).not.toContain(response.body.token)
    expect(auditLog.auditInfo).toHaveBeenCalledWith('alice', 'auth', 'API token created', {
      expires_at: null,
      id,
      name: 'OwnTracks',
      scopes: null,
    })
    expect(JSON.stringify(vi.mocked(auditLog.auditInfo).mock.calls)).not.toContain(response.body.token)

    const listed = await http.get('/auth/tokens')
    expect(listed.body).toEqual({ success: true, tokens: [response.body.api_token] })
  })

  test('creates a token with a scope and an expiry, auditing both', async () => {
    const { http, rows } = buildTokenApp()
    const expires_at = inDays(30)
    const response = await http
      .post('/auth/tokens')
      .send({ expires_at, name: 'Phone', scopes: ['source:owntracks'] })

    expect(response.status).toBe(200)
    expect(response.body.api_token).toMatchObject({
      expired: false,
      expires_at,
      scopes: ['source:owntracks'],
    })
    expect(rows[0]).toMatchObject({ expires_at: new Date(expires_at), scopes: ['source:owntracks'] })
    expect(auditLog.auditInfo).toHaveBeenCalledWith('alice', 'auth', 'API token created', {
      expires_at,
      id: rows[0]!.id,
      name: 'Phone',
      scopes: ['source:owntracks'],
    })
  })

  test('refuses an empty name', async () => {
    const { http } = buildTokenApp()
    expect((await http.post('/auth/tokens').send({ name: '   ' })).status).toBe(400)
  })

  test.each([
    ['two scopes', { scopes: ['source:owntracks', 'source:scrobbles'] }],
    ['an empty list of scopes', { scopes: [] }],
    ['the whole account beside another scope', { scopes: ['account', 'read'] }],
    ['the whole account beside server administration', { scopes: ['admin', 'account'] }],
    ['a source beside another scope', { scopes: ['source:owntracks', 'read'] }],
    ['an unknown scope', { scopes: ['read:everything'] }],
    ['what no scope opens', { scopes: ['unlisted'] }],
    ['the scope that does not exist, for every area', { scopes: ['write'] }],
    ['server administration, for someone who is no admin', { scopes: ['admin'] }],
    ['it beside another scope, for someone who is no admin', { scopes: ['read', 'admin'] }],
    ['full as a scope', { scopes: ['full'] }],
    ['scopes that are no list', { scopes: 'source:owntracks' }],
    ['an expiry in the past', { expires_at: inDays(-1) }],
    ['an expiry past ten years', { expires_at: inDays(3700) }],
    ['an expiry without a time', { expires_at: '2027-06-01' }],
  ])('refuses %s, on create and on change', async (_name, fields) => {
    const { http, rows } = buildTokenApp()
    const refused = await http.post('/auth/tokens').send({ name: 'Phone', ...fields })
    expect(refused.status).toBe(400)
    expect(refused.body).toMatchObject({ error: expect.any(String), success: false })
    expect(rows).toEqual([])

    const { id } = (await http.post('/auth/tokens').send({ name: 'Phone' })).body.api_token
    expect((await http.patch(`/auth/tokens/${id}`).send(fields)).status).toBe(400)
    expect(rows[0]).toMatchObject({ expires_at: null, scopes: null })
  })

  test.each<[string[], string[]]>([
    ...tokenScopes
      .filter((scope) => scope !== 'admin')
      .map((scope): [string[], string[]] => [[scope], [scope]]),
    [
      ['write:food', 'read', 'write:body', 'read'],
      ['read', 'write:body', 'write:food'],
    ],
    [['read', ...writeTokenScopes].toReversed(), ['read', ...writeTokenScopes]],
  ])('takes %j on create and on change, each scope once and in one order', async (scopes, stored) => {
    const { http, rows } = buildTokenApp()
    const made = await http.post('/auth/tokens').send({ name: 'Script', scopes })
    expect(made.status).toBe(200)
    expect(made.body.api_token.scopes).toEqual(stored)
    const { id } = (await http.post('/auth/tokens').send({ name: 'Other' })).body.api_token
    expect((await http.patch(`/auth/tokens/${id}`).send({ scopes })).status).toBe(200)
    expect(rows.map((row) => row.scopes)).toEqual([stored, stored])
  })

  test('says which scopes stand alone', async () => {
    const { http } = buildTokenApp()
    const refused = await http.post('/auth/tokens').send({ name: 'Script', scopes: ['account', 'read'] })
    expect(refused.body.error).toContain('Give `account` and the scope of a data source alone')
  })

  test('only an admin gives a token the running of the server', async () => {
    const { http, rows } = buildTokenApp()
    const as = async (user: string) => {
      const scopes = ['admin', 'read']
      const made = await http.post('/auth/tokens').set('X-User', user).send({ name: 'Script', scopes })
      const { id } = (await http.post('/auth/tokens').set('X-User', user).send({ name: 'Other' })).body
        .api_token
      return [made, await http.patch(`/auth/tokens/${id}`).set('X-User', user).send({ scopes })]
    }
    for (const response of await as('alice')) {
      expect(response.status).toBe(400)
      expect(response.body).toEqual({
        error: 'Only an admin can let a token run the server.',
        success: false,
      })
    }
    expect(rows.map((row) => row.scopes)).toEqual([null])
    for (const response of await as('root')) expect(response.status).toBe(200)
    expect(rows.map((row) => row.scopes)).toEqual([null, ['read', 'admin'], ['read', 'admin']])
  })

  test('someone who is no admin any more may still rename such a token, and take the scope from it', async () => {
    const { http, rows, seed } = buildTokenApp()
    const { id } = seed({ scopes: ['read', 'admin'], token: 'aur_pat_x', username: 'alice' })
    expect((await http.patch(`/auth/tokens/${id}`).send({ name: 'Old script' })).status).toBe(200)
    expect(rows[0]).toMatchObject({ name: 'Old script', scopes: ['read', 'admin'] })
    expect((await http.patch(`/auth/tokens/${id}`).send({ scopes: ['read'] })).status).toBe(200)
    expect(rows[0]!.scopes).toEqual(['read'])
  })

  test('a misspelt field is refused by name, not dropped', async () => {
    const { http, rows } = buildTokenApp()
    const misspelt = { name: 'Phone', scope: ['source:owntracks'] }
    const refused = await http.post('/auth/tokens').send(misspelt)
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('scope')
    expect(rows).toEqual([])

    const { id } = (await http.post('/auth/tokens').send({ name: 'Script' })).body.api_token
    expect((await http.patch(`/auth/tokens/${id}`).send(misspelt)).status).toBe(400)
    expect(rows[0]!.name).toBe('Script')
  })

  test('refuses at the cap with a message that says what to do', async () => {
    const { http } = buildTokenApp(50)
    const response = await http.post('/auth/tokens').send({ name: 'one more' })
    expect(response.status).toBe(400)
    expect(response.body).toEqual({
      error: 'You have 50 API tokens already. Revoke one you no longer use first.',
      success: false,
    })
  })

  test('changes the name, scope and expiry, auditing what changed', async () => {
    const { http, rows } = buildTokenApp()
    const { api_token, token } = (await http.post('/auth/tokens').send({ name: 'Phone' })).body
    const plainHash = rows[0]!.token_hash
    const expires_at = inDays(30)
    vi.mocked(auditLog.auditInfo).mockClear()

    const limited = await http
      .patch(`/auth/tokens/${api_token.id}`)
      .send({ expires_at, name: ' Tablet ', scopes: ['source:owntracks'] })
    expect(limited.status).toBe(200)
    expect(limited.body).toEqual({
      api_token: { ...api_token, expires_at, name: 'Tablet', scopes: ['source:owntracks'] },
      success: true,
    })
    const cleared = await http
      .patch(`/auth/tokens/${api_token.id}`)
      .send({ expires_at: null, name: 'Tablet', scopes: null })
    expect(cleared.body.api_token).toEqual({
      ...api_token,
      name: 'Tablet',
      used_scopes_since: rows[0]!.used_scopes_since!.toISOString(),
    })

    expect(vi.mocked(auditLog.auditInfo).mock.calls).toEqual([
      [
        'alice',
        'auth',
        'API token changed',
        {
          changes: {
            expires_at: { from: null, to: expires_at },
            name: { from: 'Phone', to: 'Tablet' },
            scopes: { from: null, to: ['source:owntracks'] },
          },
          id: api_token.id,
          name: 'Tablet',
        },
      ],
      [
        'alice',
        'auth',
        'API token changed',
        {
          changes: {
            expires_at: { from: expires_at, to: null },
            scopes: { from: ['source:owntracks'], to: null },
          },
          id: api_token.id,
          name: 'Tablet',
        },
      ],
    ])
    const said = JSON.stringify([limited.body, cleared.body, vi.mocked(auditLog.auditInfo).mock.calls])
    for (const secret of [token, plainHash, 'v2:', 'hash']) expect(said).not.toContain(secret)
  })

  test('a change that changes nothing is answered and not audited', async () => {
    const { http } = buildTokenApp()
    const { api_token } = (await http.post('/auth/tokens').send({ name: 'Phone' })).body
    vi.mocked(auditLog.auditInfo).mockClear()

    const response = await http.patch(`/auth/tokens/${api_token.id}`).send({ name: 'Phone', scopes: null })
    expect(response.status).toBe(200)
    expect(response.body.api_token).toEqual(api_token)
    expect(auditLog.auditInfo).not.toHaveBeenCalled()
  })

  test('refuses a change without a field, and a name that is null or empty', async () => {
    const { http } = buildTokenApp()
    const { id } = (await http.post('/auth/tokens').send({ name: 'Phone' })).body.api_token
    const empty = await http.patch(`/auth/tokens/${id}`).send({})
    expect(empty.status).toBe(400)
    expect(empty.body.error).toContain('Give a name, scopes or expires_at to change')
    expect((await http.patch(`/auth/tokens/${id}`).send({ expired: false })).status).toBe(400)
    expect((await http.patch(`/auth/tokens/${id}`).send({ name: null })).status).toBe(400)
    expect((await http.patch(`/auth/tokens/${id}`).send({ name: ' ' })).status).toBe(400)
  })

  test("changes only the user's own token, 404 otherwise and for a non-UUID id", async () => {
    const { http, rows } = buildTokenApp()
    const { id } = (await http.post('/auth/tokens').send({ name: 'Phone' })).body.api_token
    vi.mocked(auditLog.auditInfo).mockClear()

    for (const response of [
      await http.patch(`/auth/tokens/${id}`).set('X-User', 'bob').send({ name: 'Mine now' }),
      await http.patch('/auth/tokens/not-a-uuid').send({ name: 'Mine now' }),
    ]) {
      expect(response.status).toBe(404)
      expect(response.body).toEqual({ error: 'API token not found', success: false })
    }
    expect(rows[0]!.name).toBe('Phone')
    expect(auditLog.auditInfo).not.toHaveBeenCalled()
  })

  test("revokes only the user's own token, 404 otherwise and for a non-UUID id", async () => {
    const { deleteApiToken, http } = buildTokenApp()
    const { id } = (await http.post('/auth/tokens').send({ name: 'OwnTracks' })).body.api_token

    expect((await http.delete(`/auth/tokens/${id}`).set('X-User', 'bob')).status).toBe(404)
    expect((await http.delete('/auth/tokens/not-a-uuid')).status).toBe(404)
    expect(deleteApiToken).not.toHaveBeenCalledWith('alice', 'not-a-uuid')

    const revoked = await http.delete(`/auth/tokens/${id}`)
    expect(revoked.status).toBe(200)
    expect(revoked.body).toEqual({ success: true })
    expect(auditLog.auditInfo).toHaveBeenCalledWith('alice', 'auth', 'API token revoked', {
      id,
      name: 'OwnTracks',
    })
    expect((await http.delete(`/auth/tokens/${id}`)).status).toBe(404)
  })

  test('changing the expiry clears the notice of the old one; renaming does not', async () => {
    const clearNotice = vi.fn(async () => {})
    const { http } = buildTokenApp(0, clearNotice)
    const expires_at = inDays(2)
    const { id } = (await http.post('/auth/tokens').send({ expires_at, name: 'Phone' })).body.api_token

    await http.patch(`/auth/tokens/${id}`).send({ name: 'Tablet' })
    await http.patch(`/auth/tokens/${id}`).send({ expires_at, name: 'Tablet' })
    await http.patch(`/auth/tokens/${id}`).send({ expires_at: inDays(-1) })
    await http.patch(`/auth/tokens/${id}`).set('X-User', 'bob').send({ expires_at: null })
    expect(clearNotice).not.toHaveBeenCalled()

    expect((await http.patch(`/auth/tokens/${id}`).send({ expires_at: inDays(90) })).status).toBe(200)
    expect(clearNotice.mock.calls).toEqual([['alice', id, expires_at]])
  })

  test('revoking a token clears its notice', async () => {
    const clearNotice = vi.fn(async () => {})
    const { http } = buildTokenApp(0, clearNotice)
    const expires_at = inDays(2)
    const { id } = (await http.post('/auth/tokens').send({ expires_at, name: 'Phone' })).body.api_token

    expect((await http.delete(`/auth/tokens/${id}`).set('X-User', 'bob')).status).toBe(404)
    expect(clearNotice).not.toHaveBeenCalled()
    expect((await http.delete(`/auth/tokens/${id}`)).status).toBe(200)
    expect(clearNotice.mock.calls).toEqual([['alice', id, expires_at]])
  })

  test('a notice that is not cleared, or not yet, neither fails nor delays the request', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const clearNotice = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('no database'))
      .mockReturnValueOnce(new Promise(() => {}))
    const { http } = buildTokenApp(0, clearNotice)
    const { id } = (await http.post('/auth/tokens').send({ expires_at: inDays(2), name: 'Phone' })).body
      .api_token

    expect((await http.patch(`/auth/tokens/${id}`).send({ expires_at: null })).status).toBe(200)
    expect((await http.delete(`/auth/tokens/${id}`)).status).toBe(200)
    expect(clearNotice).toHaveBeenCalledTimes(2)
    expect(logged).toHaveBeenCalledTimes(1)
    logged.mockRestore()
  })
})

describe('GET /auth/session', () => {
  const buildSessionApp = (admins: string[]) => {
    const httpd = express()
    registerAuthRoutes({
      androidApp: null,
      auth: {} as never,
      authMiddleware: ((req: express.Request, _res: express.Response, next: express.NextFunction) => {
        const user = req.get('x-user')
        if (!user) {
          next(httpError(401, 'Unauthorized'))
          return
        }
        req.user = user
        next()
      }) as never,
      centralDb: { isAdmin: vi.fn(async (username: string) => admins.includes(username)) } as never,
      clearApiTokenNotice: async () => {},
      confirmations: {} as never,
      confirmationWait: {} as never,
      confirmationWays,
      failedLogins: createFailedLogins(),
      httpd,
      invitationAuth: {} as never,
      passwordOnly: { isPasswordOnly: async () => false },
      serviceRole: 'aurboda_service',
      sessionRevocation: {} as never,
      signupBudget: createSignupBudget(Date.now),
      unauthorized: httpError(401, 'Unauthorized'),
      userDb: {} as never,
      userExists: async () => true,
    })
    httpd.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(isHttpError(err) ? err.status : 500).json({ error: err.message, success: false })
    })
    return supertest(httpd)
  }

  test('answers the signed-in user and whether it is an admin', async () => {
    const http = buildSessionApp(['fiddur'])

    const admin = await http.get('/auth/session').set('X-User', 'fiddur')
    expect(admin.status).toBe(200)
    expect(admin.body).toEqual({ is_admin: true, success: true, username: 'fiddur' })

    const member = await http.get('/auth/session').set('X-User', 'alice')
    expect(member.body).toEqual({ is_admin: false, success: true, username: 'alice' })
  })

  test('refuses without authentication', async () => {
    const response = await buildSessionApp([]).get('/auth/session')
    expect(response.status).toBe(401)
  })
})
