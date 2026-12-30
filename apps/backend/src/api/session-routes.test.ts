import type { Client } from 'pg'

import { NO_ACCOUNT_RECORD_ERROR } from '@aurboda/api-spec'
import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { AdminUsers } from '../services/admin-users.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { InvitationAuth } from '../services/invitation.ts'
import type { PasswordOnlyAccounts } from '../services/password-only-accounts.ts'
import type { SignupBudget } from '../services/rate-limit.ts'
import type { ConfirmationWays } from '../services/session-confirmations.ts'
import type { AnyMiddleware } from '../typed-router.ts'
import type { FailedLogins } from './rate-limit-middleware.ts'

import { createAuth, SESSION_MAX_AGE_MS } from '../auth.ts'
import { errorResponseBody, httpError, isHttpError } from '../http-error.ts'
import { createAdminRouter } from '../routes/admin-router.ts'
import { createBearerUser, requestTokenNeed } from '../services/bearer-user.ts'
import { createConfirmationWait } from '../services/confirmation-wait.ts'
import { createTokenBucketLimiter, RATE_LIMITS } from '../services/rate-limit.ts'
import { createSessionRevocation } from '../services/session-revocation.ts'
import { createSessionsValidFrom } from '../services/sessions-valid-from.ts'
import { createMemoryConfirmationStore, createTestConfirmations } from '../test/confirmations.ts'
import { createTestApiTokenAuth } from '../test/fake-api-tokens-db.ts'
import { registerAuthRoutes, TOO_MANY_WAITS_ERROR } from './auth-routes.ts'
import { createAdminMiddleware } from './middleware.ts'
import { SESSION_ONLY_MESSAGE } from './session-only.ts'

const NOW = Date.UTC(2026, 11, 25, 12)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const WAYS: ConfirmationWays = {
  passkey: true,
  password: true,
  providers: [{ display_name: 'Google', id: 'google', login_hint: 'alice@example.com' }],
  recovery_email: false,
}
const none = <T>() => ({}) as T

const setup = ({ withoutRow = [] as string[] } = {}) => {
  const clock = { now: NOW }
  const hooks = { afterAuthentication: () => {}, duringAccountLookup: () => {} }
  const sessionsValidFrom = createSessionsValidFrom({ list: async () => [] })
  const auth = createAuth('test-secret-key-32-bytes-long!!!', {
    now: () => clock.now,
    sessionsValidFrom: sessionsValidFrom.get,
  })
  const unauthorized = httpError(401, 'Unauthorized')
  const { apiTokenAuth } = createTestApiTokenAuth([{ token: 'aur_pat_root', username: 'root' }])
  const bearerAuth = createBearerUser({ apiTokens: apiTokenAuth, auth })
  const authMiddleware: AnyMiddleware = async (req, _res, next) => {
    const verdict = await bearerAuth.authorize(req, requestTokenNeed(req))
    if (verdict.outcome !== 'accepted') return next(unauthorized)
    req.user = verdict.user
    hooks.afterAuthentication()
    next()
  }
  const { store } = createMemoryConfirmationStore()
  const confirmations = createTestConfirmations({ auth, now: () => new Date(clock.now), store })
  const raise = vi.fn(async (_user: string, _notice: object): Promise<object | null> => ({}))
  const confirmationWait = createConfirmationWait({
    audit: async () => {},
    limiter: createTokenBucketLimiter(RATE_LIMITS.confirmation_waits, () => clock.now),
    now: () => new Date(clock.now),
    raise: raise as never,
    sendAccountEmail: async () => 'sent',
    store,
  })
  const centralDb = { isAdmin: async (user: string) => user === 'root' } as unknown as CentralDb
  const sessionRevocation = createSessionRevocation({
    audit: async () => {},
    carryOver: confirmations.carryOver,
    createToken: auth.createToken,
    hasAccountRow: async (user) => {
      hooks.duringAccountLookup()
      return !withoutRow.includes(user)
    },
    now: () => new Date(clock.now),
    sessionsEnded: sessionsValidFrom.set,
    setSessionsValidFrom: async () => true,
    userExists: async (user) => user === 'root' || user === 'alice',
  })

  const app = express()
  app.use(express.json())
  registerAuthRoutes({
    androidApp: null,
    auth,
    authMiddleware,
    centralDb,
    clearApiTokenNotice: async () => {},
    confirmations,
    confirmationWait,
    confirmationWays: async (username) => (username === 'alice' ? WAYS : { ...WAYS, passkey: false }),
    failedLogins: none<FailedLogins>(),
    httpd: app,
    invitationAuth: none<InvitationAuth>(),
    passwordOnly: none<PasswordOnlyAccounts>(),
    serviceRole: undefined,
    sessionRevocation,
    signupBudget: none<SignupBudget>(),
    unauthorized,
    userDb: none<Client>(),
    userExists: async () => true,
  })
  app.use(
    '/admin',
    createAdminRouter(
      authMiddleware,
      createAdminMiddleware(centralDb, unauthorized, httpError(403, 'Forbidden')),
      centralDb,
      none<AdminUsers>(),
      none<InvitationAuth>(),
      '',
      none<Parameters<typeof createAdminRouter>[6]>(),
      async () => true,
      null,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      sessionRevocation,
    ),
  )
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = isHttpError(err) ? err.status : 500
    res.status(status).json(errorResponseBody(err, status))
  })

  const post = (path: string, token: string) =>
    supertest(app).post(path).set('Authorization', `Bearer ${token}`)
  const get = (path: string, token: string) =>
    supertest(app).get(path).set('Authorization', `Bearer ${token}`)
  const whoami = (token: string) => get('/auth/session', token)
  const confirmedUntil = async (token: string) => {
    const res = await get('/auth/confirmation', token)
    expect(res.status).toBe(200)
    return res.body.confirmed_until
  }
  const waitUntil = async (token: string) => (await get('/auth/confirmation', token)).body.wait_until
  return {
    auth,
    clock,
    confirmations,
    confirmedUntil,
    get,
    hooks,
    post,
    raise,
    sessionsValidFrom,
    store,
    waitUntil,
    whoami,
  }
}

const ROUTES = [
  '/auth/confirmation/wait',
  '/auth/session/renew',
  '/auth/sessions/revoke-all',
  '/admin/users/alice/sessions/revoke-all',
]

describe.each(ROUTES)('POST %s', (path) => {
  test('refuses an API token', async () => {
    const res = await setup().post(path, 'aur_pat_root')
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: SESSION_ONLY_MESSAGE, success: false })
  })

  test("a connected MCP client's token is not one for the REST API", async () => {
    expect((await setup().post(path, 'aur_at_root')).status).toBe(401)
  })

  test('401 for an expired renewable token', async () => {
    const { auth, clock, post } = setup()
    const token = auth.createToken('root', { renewable: true })
    clock.now += SESSION_MAX_AGE_MS + 1
    expect((await post(path, token)).status).toBe(401)
  })
})

describe('GET /auth/confirmation', () => {
  test('answers until when the session is confirmed, and the ways the account has', async () => {
    const { clock, confirmations, get } = setup()
    const token = await confirmations.signIn('alice')
    clock.now += 29 * MINUTE
    const res = await get('/auth/confirmation', token)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      ...WAYS,
      confirmed_until: '2026-12-25T12:30:00.000Z',
      success: true,
      wait_until: null,
    })
  })

  test('null once that is over, and for a session without a record', async () => {
    const { auth, clock, confirmations, confirmedUntil } = setup()
    const token = await confirmations.signIn('root')
    expect(await confirmedUntil(auth.createToken('root'))).toBeNull()
    clock.now += 30 * MINUTE
    expect(await confirmedUntil(token)).toBeNull()
  })

  test("the ways are the asking account's", async () => {
    const { auth, get } = setup()
    expect((await get('/auth/confirmation', auth.createToken('root'))).body.passkey).toBe(false)
  })

  test('refuses an API token with 403, and no session with 401', async () => {
    const { get } = setup()
    const res = await get('/auth/confirmation', 'aur_pat_root')
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: SESSION_ONLY_MESSAGE, success: false })
    expect((await get('/auth/confirmation', 'nonsense')).status).toBe(401)
  })
})

describe('POST /auth/confirmation/wait', () => {
  const FROM = '2026-12-28T12:00:00.000Z'

  test('starts the wait of the asking session, tells the account, and answers as GET does', async () => {
    const { auth, get, post, raise, waitUntil } = setup()
    const token = auth.createToken('alice')
    const other = auth.createToken('alice', { renewable: true })
    const res = await post('/auth/confirmation/wait', token)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ...WAYS, confirmed_until: null, success: true, wait_until: FROM })
    expect((await get('/auth/confirmation', token)).body).toEqual(res.body)
    expect(raise).toHaveBeenCalledExactlyOnceWith('alice', expect.objectContaining({ type: 'confirm_wait' }))
    expect(await waitUntil(other)).toBeNull()
  })

  test('answers a running wait as it is, and a session that is confirmed', async () => {
    const { auth, clock, confirmations, post, raise } = setup()
    const token = auth.createToken('alice')
    await post('/auth/confirmation/wait', token)
    clock.now += 5 * MINUTE
    expect((await post('/auth/confirmation/wait', token)).body.wait_until).toBe(FROM)
    expect(raise).toHaveBeenCalledTimes(1)

    const res = await post('/auth/confirmation/wait', await confirmations.signIn('root'))
    expect(res.body).toMatchObject({ confirmed_until: '2026-12-25T12:35:00.000Z', wait_until: null })
    expect(raise).toHaveBeenCalledTimes(1)
  })

  test('keeps its times over renewals and signing out everywhere, and then confirms for three days', async () => {
    const { auth, clock, confirmedUntil, post, waitUntil, whoami } = setup()
    const first = auth.createToken('alice')
    await post('/auth/confirmation/wait', first)
    let token = first
    for (const path of ['/auth/session/renew', '/auth/sessions/revoke-all', '/auth/session/renew']) {
      clock.now += 60 * MINUTE
      const before = token
      token = (await post(path, before)).body.token
      expect(await waitUntil(token)).toBe(FROM)
      if (path === '/auth/session/renew') expect(await waitUntil(before)).toBe(FROM)
    }
    expect((await whoami(first)).status).toBe(401)
    expect(await confirmedUntil(token)).toBeNull()

    clock.now = NOW + 3 * DAY
    expect(await waitUntil(token)).toBeNull()
    expect(await confirmedUntil(token)).toBe('2026-12-31T12:00:00.000Z')
    clock.now = NOW + 6 * DAY
    expect(await confirmedUntil(token)).toBeNull()
  })

  test('is not what GET /auth/token gives away', async () => {
    const { auth, clock, confirmedUntil, get, post, waitUntil } = setup()
    const token = auth.createToken('alice')
    await post('/auth/confirmation/wait', token)
    clock.now += MINUTE
    const plain = (await get('/auth/token', token)).body.token
    expect(plain).not.toBe(token)
    expect(await waitUntil(plain)).toBeNull()
    clock.now = NOW + 4 * DAY
    expect(await confirmedUntil(plain)).toBeNull()
  })

  test('ends when the account signs in', async () => {
    const { auth, confirmations, post, waitUntil } = setup()
    const token = auth.createToken('alice')
    await post('/auth/confirmation/wait', token)
    await confirmations.signIn('alice')
    expect(await waitUntil(token)).toBeNull()
  })

  test('429 for the fourth start within an hour, and says when to try again', async () => {
    const { auth, clock, post, raise } = setup()
    const start = () => {
      clock.now += 1000
      return post('/auth/confirmation/wait', auth.createToken('alice', { renewable: true }))
    }
    for (let nth = 0; nth < 3; nth++) expect((await start()).status).toBe(200)
    const res = await start()
    expect(res.status).toBe(429)
    expect(res.body).toEqual({ error: TOO_MANY_WAITS_ERROR, success: false })
    expect(TOO_MANY_WAITS_ERROR).toBe('This was started too often in the last hour. Try again later.')
    const seconds = Number(res.headers['retry-after'])
    expect(seconds).toBeGreaterThan(1100)
    expect(seconds).toBeLessThanOrEqual(1200)
    expect(raise).toHaveBeenCalledTimes(3)
  })

  test('500 when the account could not be told, and there is no wait', async () => {
    const { auth, post, raise, waitUntil } = setup()
    raise.mockResolvedValueOnce(null)
    const token = auth.createToken('alice')
    expect((await post('/auth/confirmation/wait', token)).status).toBe(500)
    expect(await waitUntil(token)).toBeNull()
    expect((await post('/auth/confirmation/wait', token)).body.wait_until).toBe(FROM)
  })
})

describe('GET /auth/token', () => {
  test('gives a token that is not confirmed, from a session that is', async () => {
    const { confirmations, confirmedUntil, get } = setup()
    const res = await get('/auth/token', await confirmations.signIn('alice'))
    expect(res.status).toBe(200)
    expect(await confirmedUntil(res.body.token)).toBeNull()
  })

  test('mints nothing when the sessions end while the request is being handled', async () => {
    const { auth, clock, get, hooks, sessionsValidFrom } = setup()
    const token = auth.createToken('alice')
    clock.now += 1000
    hooks.afterAuthentication = () => sessionsValidFrom.set('alice', new Date(clock.now - 1))
    const res = await get('/auth/token', token)
    expect(res.status).toBe(401)
    expect(res.body).not.toHaveProperty('token')
  })
})

describe.each(['/auth/session/renew', '/auth/sessions/revoke-all'])(
  'the confirmation of the session, over POST %s',
  (path) => {
    test('keeps its end', async () => {
      const { clock, confirmations, confirmedUntil, post } = setup()
      const signedIn = await confirmations.signIn('alice')
      clock.now += 10 * MINUTE
      const first = await post(path, signedIn)
      clock.now += 10 * MINUTE
      const second = await post(path, first.body.token)

      expect(second.status).toBe(200)
      expect(await confirmedUntil(second.body.token)).toBe('2026-12-25T12:30:00.000Z')
      clock.now += 10 * MINUTE
      expect(await confirmedUntil(second.body.token)).toBeNull()
    })

    test('does not come back once it is over, and does not come from nothing', async () => {
      const { auth, clock, confirmations, confirmedUntil, post } = setup()
      const ended = await confirmations.signIn('alice')
      clock.now += 30 * MINUTE
      expect(await confirmedUntil((await post(path, ended)).body.token)).toBeNull()
      expect(await confirmedUntil((await post(path, auth.createToken('root'))).body.token)).toBeNull()
    })

    test('answers a working token when it cannot be carried over', async () => {
      const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
      const { auth, clock, post, store, whoami } = setup()
      store.copySessionConfirmation = async () => {
        throw new Error('relation "session_confirmations" does not exist')
      }
      const token = auth.createToken('alice')
      clock.now += 1000
      const res = await post(path, token)
      expect(res.status).toBe(200)
      expect((await whoami(res.body.token)).status).toBe(200)
      expect(consoleError).toHaveBeenCalledTimes(1)
      consoleError.mockRestore()
    })
  },
)

describe('POST /auth/session/renew', () => {
  test.each([
    ['a fixed', false],
    ['a renewable', true],
  ])(
    'swaps %s token for a renewable one issued now, and keeps the old one valid',
    async (_kind, renewable) => {
      const { auth, clock, post, whoami } = setup()
      const old = auth.createToken('alice', { renewable })
      clock.now += SESSION_MAX_AGE_MS

      const res = await post('/auth/session/renew', old)

      expect(res.status).toBe(200)
      expect(res.body).toEqual({ success: true, token: expect.any(String) })
      expect(auth.readToken(res.body.token)).toEqual({
        issuedAt: clock.now,
        renewable: true,
        username: 'alice',
      })
      expect((await whoami(old)).status).toBe(200)
    },
  )

  test('mints nothing when the sessions end while the request is being handled', async () => {
    const { auth, clock, hooks, post, sessionsValidFrom } = setup()
    const token = auth.createToken('alice')
    clock.now += 1000
    hooks.afterAuthentication = () => sessionsValidFrom.set('alice', new Date(clock.now - 1))
    expect((await post('/auth/session/renew', token)).status).toBe(401)
  })

  test('hands out no session that works when they end while the confirmation is carried over', async () => {
    const { auth, clock, post, sessionsValidFrom, store, whoami } = setup()
    const token = auth.createToken('alice')
    clock.now += 1000
    store.copySessionConfirmation = async () => {
      sessionsValidFrom.set('alice', new Date(clock.now + 1))
      clock.now += 1000
    }
    const res = await post('/auth/session/renew', token)
    expect(res.status).toBe(200)
    expect((await whoami(res.body.token)).status).toBe(401)
  })
})

describe('POST /auth/sessions/revoke-all', () => {
  test('ends every older session of the account only, and answers one that works', async () => {
    const { auth, clock, post, whoami } = setup()
    const mine = auth.createToken('alice', { renewable: true })
    const phone = auth.createToken('alice')
    const other = auth.createToken('root')
    clock.now += 1000

    const res = await post('/auth/sessions/revoke-all', mine)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ success: true, token: expect.any(String) })
    expect((await whoami(mine)).status).toBe(401)
    expect((await whoami(phone)).status).toBe(401)
    expect((await whoami(other)).status).toBe(200)
    expect((await whoami(res.body.token)).body.username).toBe('alice')
    expect(auth.readToken(res.body.token).renewable).toBe(true)
  })

  test('ends and mints nothing when another sign-out lands while the request is being handled', async () => {
    const { auth, clock, hooks, post, sessionsValidFrom, whoami } = setup()
    const token = auth.createToken('alice')
    clock.now += 1000
    const surviving = auth.createToken('alice', { renewable: true })
    hooks.duringAccountLookup = () => sessionsValidFrom.set('alice', new Date(clock.now - 1))

    expect((await post('/auth/sessions/revoke-all', token)).status).toBe(401)
    expect((await whoami(surviving)).status).toBe(200)
  })

  test('409 for an account without a row, which keeps its sessions', async () => {
    const { auth, post, whoami } = setup({ withoutRow: ['alice'] })
    const token = auth.createToken('alice')
    const res = await post('/auth/sessions/revoke-all', token)
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: NO_ACCOUNT_RECORD_ERROR, success: false })
    expect((await whoami(token)).status).toBe(200)
  })
})

describe('POST /admin/users/:username/sessions/revoke-all', () => {
  test("ends the user's sessions and not the admin's", async () => {
    const { auth, clock, post, whoami } = setup()
    const admin = auth.createToken('root')
    const alice = auth.createToken('alice')
    clock.now += 1000

    const res = await post('/admin/users/alice/sessions/revoke-all', admin)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ success: true })
    expect((await whoami(alice)).status).toBe(401)
    expect((await whoami(admin)).status).toBe(200)
  })

  test('403 for a user who is not an admin', async () => {
    const { auth, post, whoami } = setup()
    const alice = auth.createToken('alice')
    expect((await post('/admin/users/root/sessions/revoke-all', alice)).status).toBe(403)
    expect((await whoami(auth.createToken('root'))).status).toBe(200)
  })

  test('404 for an unknown user, 409 for one without an account row', async () => {
    const { auth, post } = setup({ withoutRow: ['alice'] })
    const admin = auth.createToken('root')
    expect((await post('/admin/users/nobody/sessions/revoke-all', admin)).status).toBe(404)
    expect((await post('/admin/users/alice/sessions/revoke-all', admin)).status).toBe(409)
  })
})
