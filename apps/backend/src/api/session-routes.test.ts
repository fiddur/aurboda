import type { Client } from 'pg'

import { NO_ACCOUNT_RECORD_ERROR } from '@aurboda/api-spec'
import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { AdminUsers } from '../services/admin-users.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { InvitationAuth } from '../services/invitation.ts'
import type { PasswordOnlyAccounts } from '../services/password-only-accounts.ts'
import type { SignupBudget } from '../services/rate-limit.ts'
import type { AnyMiddleware } from '../typed-router.ts'
import type { FailedLogins } from './rate-limit-middleware.ts'

import { createAuth, SESSION_MAX_AGE_MS } from '../auth.ts'
import { errorResponseBody, httpError, isHttpError } from '../http-error.ts'
import { createAdminRouter } from '../routes/admin-router.ts'
import { createBearerUser, requestTokenNeed } from '../services/bearer-user.ts'
import { createSessionRevocation } from '../services/session-revocation.ts'
import { createSessionsValidFrom } from '../services/sessions-valid-from.ts'
import { createTestApiTokenAuth } from '../test/fake-api-tokens-db.ts'
import { registerAuthRoutes } from './auth-routes.ts'
import { createAdminMiddleware } from './middleware.ts'
import { SESSION_ONLY_MESSAGE } from './session-only.ts'

const NOW = Date.UTC(2026, 11, 25, 12)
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
  const centralDb = { isAdmin: async (user: string) => user === 'root' } as unknown as CentralDb
  const sessionRevocation = createSessionRevocation({
    audit: async () => {},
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
  const whoami = (token: string) =>
    supertest(app).get('/auth/session').set('Authorization', `Bearer ${token}`)
  return { auth, clock, hooks, post, sessionsValidFrom, whoami }
}

const ROUTES = ['/auth/session/renew', '/auth/sessions/revoke-all', '/admin/users/alice/sessions/revoke-all']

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
