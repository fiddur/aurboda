/**
 * What the auth middleware does on the way through: resolve the token to a
 * user, make sure that user's schema is current before the handler runs, and
 * kick off the one-shot screentime backfill and legacy retype.
 *
 * The schema check is gated by the schema fingerprint (#1125), so it is
 * normally one `SELECT` — but the middleware must still go through
 * `migrateSchemaIfNeeded`, never the unconditional sweep, and still only once
 * per user per instance.
 */
import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { Auth } from '../auth.ts'
import type { AccountGate } from '../services/account-gate.ts'

import { createAuth } from '../auth.ts'
import { errorResponseBody, httpError, isHttpError } from '../http-error.ts'
import { API_TOKEN_EXPIRED_MESSAGE, apiTokenScopeMessage } from '../services/api-tokens.ts'
import { createBearerUser } from '../services/bearer-user.ts'
import { type ApiTokenSeed, createTestApiTokenAuth } from '../test/fake-api-tokens-db.ts'

vi.mock('../db/index.ts', () => ({ migrateSchemaIfNeeded: vi.fn(async () => {}) }))
vi.mock('../services/audit-log.ts', () => ({
  auditError: vi.fn(),
  auditInfo: vi.fn(),
  auditWarn: vi.fn(),
}))
vi.mock('../services/backfill-screentime-activities.ts', () => ({
  backfillScreentimeActivities: vi.fn(async () => ({ created: 0, skipped: true })),
}))

vi.mock('../services/retype-legacy-screentime.ts', () => ({
  retypeLegacyScreentime: vi.fn(async () => ({ deduplicated: 0, retyped: 0, skipped: true })),
}))
vi.mock('../services/redact-garmin-login-audit.ts', () => ({
  redactGarminLoginAudit: vi.fn(async () => ({ redacted: 0, skipped: true })),
}))
vi.mock('../services/sanitize-stored-svg-icons.ts', () => ({
  sanitizeStoredSvgIcons: vi.fn(async () => ({ sanitized: 0, skipped: true, unreadable: 0 })),
}))
vi.mock('../services/exported-shared-food.ts', () => ({
  reconcileExportedSharedFoodItems: vi.fn(async () => null),
}))
vi.mock('../services/backfill-meal-food-item-names.ts', () => ({
  backfillMealFoodItemNames: vi.fn(async () => ({ skipped: true, updated: 0 })),
}))

const db = await import('../db/index.ts')
const backfill = await import('../services/backfill-screentime-activities.ts')
const retype = await import('../services/retype-legacy-screentime.ts')
const redact = await import('../services/redact-garmin-login-audit.ts')
const svgIcons = await import('../services/sanitize-stored-svg-icons.ts')
const auditLog = await import('../services/audit-log.ts')
const { createAuditLogMiddleware, createAuthMiddleware } = await import('./middleware.ts')

/** Tokens are `token-<user>`; anything else is rejected, as a bad token is. */
const auth: Auth = {
  createToken: (user) => `token-${user}`,
  readToken: () => {
    throw new Error('not used')
  },
  getUsernameFromToken: (token) => {
    if (!token.startsWith('token-')) throw new Error('unauthenticated')
    return token.slice('token-'.length)
  },
}

const apiTokens = createTestApiTokenAuth([])
const revokeApiTokens = () => apiTokens.rows.splice(0)
const bearerAuth = createBearerUser({ apiTokens: apiTokens.apiTokenAuth, auth })

/** One app per test, so the middleware's per-instance map starts empty. */
const buildApp = (isDeletedUser?: (user: string) => boolean) => {
  const httpd = express()
  httpd.use(createAuthMiddleware(bearerAuth, httpError(401, 'Unauthorized'), isDeletedUser))
  httpd.get('/who', (req, res) => {
    res.json({ user: req.user })
  })
  httpd.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(401).json({ error: err.message })
  })
  return httpd
}

const get = (httpd: express.Express, user: string) =>
  supertest(httpd).get('/who').set('Authorization', `Bearer token-${user}`)

beforeEach(() => {
  vi.clearAllMocks()
  revokeApiTokens()
  apiTokens.calls.find = 0
  apiTokens.calls.recorded.length = 0
  vi.mocked(db.migrateSchemaIfNeeded).mockResolvedValue(undefined)
  vi.mocked(backfill.backfillScreentimeActivities).mockResolvedValue({ created: 0, skipped: true })
  vi.mocked(retype.retypeLegacyScreentime).mockResolvedValue({ deduplicated: 0, retyped: 0, skipped: true })
  vi.mocked(redact.redactGarminLoginAudit).mockResolvedValue({ redacted: 0, skipped: true })
})

describe('createAuthMiddleware', () => {
  test('resolves the token to a user and lets the request through', async () => {
    const response = await get(buildApp(), 'alice')

    expect(response.status).toBe(200)
    expect(response.body.user).toBe('alice')
  })

  test('checks the schema through the gated entry point, not a forced sweep', async () => {
    await get(buildApp(), 'alice')

    expect(db.migrateSchemaIfNeeded).toHaveBeenCalledWith('alice')
  })

  test('checks once per user per instance, not once per request', async () => {
    const httpd = buildApp()

    await get(httpd, 'alice')
    await get(httpd, 'alice')
    await get(httpd, 'bob')

    expect(vi.mocked(db.migrateSchemaIfNeeded).mock.calls).toEqual([['alice'], ['bob']])
  })

  test('a new server instance checks again — the map is per process', async () => {
    await get(buildApp(), 'alice')
    await get(buildApp(), 'alice')

    expect(db.migrateSchemaIfNeeded).toHaveBeenCalledTimes(2)
  })

  test('triggers the screentime backfill after the schema check', async () => {
    await get(buildApp(), 'alice')

    expect(backfill.backfillScreentimeActivities).toHaveBeenCalledWith('alice')
  })

  test('retypes legacy screentime after the backfill, even when the backfill fails', async () => {
    const order: string[] = []
    vi.mocked(backfill.backfillScreentimeActivities).mockImplementation(async () => {
      order.push('backfill')
      throw new Error('boom')
    })
    vi.mocked(retype.retypeLegacyScreentime).mockImplementation(async () => {
      order.push('retype')
      return { deduplicated: 0, retyped: 0, skipped: true }
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    await get(buildApp(), 'alice')

    await vi.waitFor(() => expect(retype.retypeLegacyScreentime).toHaveBeenCalledWith('alice'))
    expect(order).toEqual(['backfill', 'retype'])
    errorSpy.mockRestore()
  })

  test('redacts leaked Garmin login audit entries after the screentime one-shots', async () => {
    await get(buildApp(), 'alice')

    await vi.waitFor(() => expect(redact.redactGarminLoginAudit).toHaveBeenCalledWith('alice'))
  })

  test('sanitizes stored SVG icons in the same upkeep', async () => {
    await get(buildApp(), 'alice')

    await vi.waitFor(() => expect(svgIcons.sanitizeStoredSvgIcons).toHaveBeenCalledWith('alice'))
  })

  test('still serves the request when the schema check fails', async () => {
    // A user whose database is broken should see the real failure from their
    // actual query, not a blanket 401 from the middleware.
    vi.mocked(db.migrateSchemaIfNeeded).mockRejectedValue(new Error('disk full'))

    const response = await get(buildApp(), 'alice')

    expect(response.status).toBe(200)
    expect(backfill.backfillScreentimeActivities).not.toHaveBeenCalled()
    expect(retype.retypeLegacyScreentime).not.toHaveBeenCalled()
  })

  test('rejects a request with no Authorization header', async () => {
    const response = await supertest(buildApp()).get('/who')

    expect(response.status).toBe(401)
    expect(db.migrateSchemaIfNeeded).not.toHaveBeenCalled()
  })

  test('rejects an unparseable token without touching the schema', async () => {
    const response = await supertest(buildApp()).get('/who').set('Authorization', 'Bearer nonsense')

    expect(response.status).toBe(401)
    expect(db.migrateSchemaIfNeeded).not.toHaveBeenCalled()
  })

  test("rejects a deleted user's still-valid token without touching the schema", async () => {
    const httpd = buildApp((user) => user === 'gone')

    expect((await get(httpd, 'gone')).status).toBe(401)
    expect(db.migrateSchemaIfNeeded).not.toHaveBeenCalled()
    expect((await get(httpd, 'alice')).status).toBe(200)
  })
})

test('a token lookup that fails is a server fault, not a refused token', async () => {
  const httpd = express()
  httpd.use(
    createAuthMiddleware(
      createBearerUser({
        apiTokens: {
          ...apiTokens.apiTokenAuth,
          find: async () => {
            throw new Error('connect ECONNREFUSED 10.0.0.5:5432')
          },
        },
        auth,
      }),
      httpError(401, 'Unauthorized'),
    ),
  )
  httpd.use(
    (
      err: Error & { status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction,
    ) => {
      res.status(err.status ?? 500).json({ error: err.message })
    },
  )
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

  const response = await supertest(httpd).get('/who').set('Authorization', 'Bearer aur_pat_alice')

  expect(response.status).toBe(503)
  expect(response.body.error).toBe('Service unavailable')
  logged.mockRestore()
})

describe('createAuthMiddleware with an API token', () => {
  const withToken = (httpd: express.Express, token: string) =>
    supertest(httpd).get('/who').set('Authorization', `Bearer ${token}`)

  test('an API token authenticates as its owner', async () => {
    apiTokens.seed({ token: 'aur_pat_alice', username: 'alice' })
    const response = await withToken(buildApp(), 'aur_pat_alice')

    expect(response.status).toBe(200)
    expect(response.body.user).toBe('alice')
  })

  test('an unknown or revoked API token is refused without touching the schema', async () => {
    const httpd = buildApp()
    apiTokens.seed({ token: 'aur_pat_alice', username: 'alice' })
    expect((await withToken(httpd, 'aur_pat_alice')).status).toBe(200)
    vi.mocked(db.migrateSchemaIfNeeded).mockClear()

    revokeApiTokens()
    expect((await withToken(httpd, 'aur_pat_alice')).status).toBe(401)
    expect((await withToken(httpd, 'aur_pat_unknown')).status).toBe(401)
    expect(db.migrateSchemaIfNeeded).not.toHaveBeenCalled()
  })

  test("a deleted user's API token is refused like their session token", async () => {
    apiTokens.seed({ token: 'aur_pat_gone', username: 'gone' })
    const response = await withToken(
      buildApp((user) => user === 'gone'),
      'aur_pat_gone',
    )

    expect(response.status).toBe(401)
    expect(db.migrateSchemaIfNeeded).not.toHaveBeenCalled()
  })
})

describe('createAuthMiddleware with a limited or expired API token', () => {
  const buildScopedApp = () => {
    const httpd = express()
    httpd.use(express.json())
    httpd.use(createAuditLogMiddleware(bearerAuth))
    const authMiddleware = createAuthMiddleware(bearerAuth, httpError(401, 'Unauthorized'))
    const seenUsers: (string | undefined)[] = []
    const ok = (req: express.Request, res: express.Response) => {
      res.json({ scopes: req.token_scopes, user: req.user })
    }
    httpd.get('/activities', authMiddleware, ok)
    httpd.post('/activities', authMiddleware, ok)
    const syncRouter = express.Router()
    syncRouter.post('/activitywatch', authMiddleware, ok)
    syncRouter.get('/activitywatch/status', authMiddleware, ok)
    httpd.use('/sync', syncRouter)
    httpd.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
      seenUsers.push(req.user)
      const status = isHttpError(err) ? err.status : 500
      res.status(status).json(errorResponseBody(err, status))
    })
    return { http: supertest(httpd), seenUsers }
  }
  const bearer = { Authorization: 'Bearer aur_pat_alice' }
  const seedToken = (seed: Partial<ApiTokenSeed>) =>
    apiTokens.seed({ token: 'aur_pat_alice', username: 'alice', ...seed })

  test('a source token is refused on another route with 403, its message and WWW-Authenticate, without touching the schema or req.user', async () => {
    seedToken({ scopes: ['source:owntracks'] })
    const { http, seenUsers } = buildScopedApp()
    const response = await http.get('/activities').set(bearer)

    expect(response.status).toBe(403)
    expect(response.body).toEqual({
      error: apiTokenScopeMessage(['source:owntracks'], 'read'),
      success: false,
    })
    expect(response.headers['www-authenticate']).toBe('Bearer error="insufficient_scope"')
    expect(db.migrateSchemaIfNeeded).not.toHaveBeenCalled()
    expect(seenUsers).toEqual([undefined])
    expect(apiTokens.calls.recorded).toEqual([])
  })

  test('an ActivityWatch token passes on POST /sync/activitywatch mounted under a router, with and without a trailing slash, and not on GET /sync/activitywatch/status', async () => {
    seedToken({ scopes: ['source:activitywatch'] })
    const { http } = buildScopedApp()

    for (const path of ['/sync/activitywatch', '/sync/activitywatch/']) {
      const response = await http.post(path).set(bearer).send({})
      expect(response.status).toBe(200)
      expect(response.body).toMatchObject({ user: 'alice' })
    }
    expect((await http.get('/sync/activitywatch/status').set(bearer)).status).toBe(403)
    expect((await http.post('/activities').set(bearer).send({})).status).toBe(403)
  })

  test('a spelling the router serves but the map does not know refuses a source token', async () => {
    seedToken({ scopes: ['source:activitywatch'] })
    const { http } = buildScopedApp()
    expect((await http.post('/Sync/ActivityWatch').set(bearer).send({})).status).toBe(403)
  })

  test('an expired token is 401 and says so, on its own operation too', async () => {
    seedToken({ expires_at: new Date(Date.now() - 1000), scopes: ['source:activitywatch'] })
    const { http, seenUsers } = buildScopedApp()
    for (const response of [
      await http.get('/activities').set(bearer),
      await http.post('/sync/activitywatch').set(bearer).send({}),
    ]) {
      expect(response.status).toBe(401)
      expect(response.body).toEqual({ error: API_TOKEN_EXPIRED_MESSAGE, success: false })
      expect(response.headers['www-authenticate']).toBe('Bearer error="invalid_token"')
    }
    expect(db.migrateSchemaIfNeeded).not.toHaveBeenCalled()
    expect(seenUsers).toEqual([undefined, undefined])
  })

  test('an unknown token stays a plain 401', async () => {
    const response = await buildScopedApp().http.get('/activities').set(bearer)
    expect(response.status).toBe(401)
    expect(response.body).toEqual({ error: 'Unauthorized', success: false })
    expect(response.headers['www-authenticate']).toBeUndefined()
  })

  test("a refused write is in the owner's audit log", async () => {
    seedToken({ scopes: ['source:owntracks'] })
    await buildScopedApp().http.post('/activities').set(bearer).send({ title: 'x' })

    expect(auditLog.auditWarn).toHaveBeenCalledWith(
      'alice',
      'data',
      'POST /activities',
      expect.objectContaining({ status: 403 }),
    )
  })

  test('tells the route what a token is limited to, and null when it is not', async () => {
    seedToken({ scopes: ['read', 'write:tomorrow'] })
    seedToken({ token: 'aur_pat_full' })
    const { http } = buildScopedApp()
    expect((await http.get('/activities').set(bearer)).body.scopes).toEqual(['read', 'write:tomorrow'])
    const full = await http.get('/activities').set('Authorization', 'Bearer aur_pat_full')
    expect(full.body.scopes).toBeNull()
  })

  test('the audit log and the gate look the token up once', async () => {
    seedToken({})
    expect((await buildScopedApp().http.post('/activities').set(bearer).send({})).status).toBe(200)
    expect(apiTokens.calls.find).toBe(1)
    expect(apiTokens.calls.recorded.map(({ needs }) => needs)).toEqual([['write:activities']])
  })
})

describe('createAuthMiddleware with an account gate', () => {
  const refusal = {
    error: 'This account is read-only until the plan is renewed',
    payment_url: 'https://pay.example',
  }
  const gate: AccountGate = {
    getStatus: vi.fn(),
    invalidate: vi.fn(),
    isReadOnly: vi.fn(async (user: string) => user === 'expired'),
    refusal: vi.fn(async (user: string) => (user === 'expired' ? refusal : null)),
  }

  const buildGatedApp = () => {
    const httpd = express()
    const authMiddleware = createAuthMiddleware(bearerAuth, httpError(401, 'Unauthorized'), undefined, gate)
    const ok = (req: express.Request, res: express.Response) => {
      res.json({ ok: true, user: req.user })
    }
    httpd.get('/activities', authMiddleware, ok)
    httpd.post('/activities', authMiddleware, ok)
    httpd.patch('/user/settings', authMiddleware, ok)
    const exportRouter = express.Router()
    exportRouter.post('/dump-link', authMiddleware, ok)
    httpd.use('/export', exportRouter)
    const accountRouter = express.Router()
    accountRouter.delete('/', authMiddleware, ok)
    httpd.use('/account', accountRouter)
    httpd.delete('/webauthn/credentials/:id', authMiddleware, ok)
    const notificationsRouter = express.Router()
    notificationsRouter.put('/types/:type', authMiddleware, ok)
    notificationsRouter.post('/push/subscriptions', authMiddleware, ok)
    notificationsRouter.delete('/push/subscriptions/:id', authMiddleware, ok)
    notificationsRouter.post('/push/test', authMiddleware, ok)
    notificationsRouter.post('/:id/actions/:key', authMiddleware, ok)
    httpd.use('/notifications', notificationsRouter)
    return httpd
  }

  const as = (user: string) => ({ Authorization: `Bearer token-${user}` })

  test('answers a write by a read-only account with 402 and the payment link', async () => {
    const httpd = buildGatedApp()
    for (const response of [
      await supertest(httpd).post('/activities').set(as('expired')),
      await supertest(httpd).patch('/user/settings').set(as('expired')),
      await supertest(httpd).post('/notifications/abc/actions/skip').set(as('expired')),
    ]) {
      expect(response.status).toBe(402)
      expect(response.body).toEqual({ ...refusal, success: false })
    }
  })

  test('lets a read-only account read, export, delete itself and manage passkeys', async () => {
    const httpd = buildGatedApp()
    expect((await supertest(httpd).get('/activities').set(as('expired'))).status).toBe(200)
    expect((await supertest(httpd).post('/export/dump-link').set(as('expired'))).status).toBe(200)
    expect((await supertest(httpd).delete('/account').set(as('expired'))).status).toBe(200)
    expect((await supertest(httpd).delete('/webauthn/credentials/abc').set(as('expired'))).status).toBe(200)
  })

  test('lets a read-only account manage its notification preferences and browser push', async () => {
    const httpd = buildGatedApp()
    for (const response of [
      await supertest(httpd).put('/notifications/types/plan_expiring').set(as('expired')),
      await supertest(httpd).post('/notifications/push/subscriptions').set(as('expired')),
      await supertest(httpd).delete('/notifications/push/subscriptions/abc').set(as('expired')),
      await supertest(httpd).post('/notifications/push/test').set(as('expired')),
    ]) {
      expect(response.status).toBe(200)
    }
  })

  test('lets everyone else write, and never consults the gate on a read', async () => {
    const httpd = buildGatedApp()
    vi.mocked(gate.refusal).mockClear()
    expect((await supertest(httpd).get('/activities').set(as('alice'))).status).toBe(200)
    expect(gate.refusal).not.toHaveBeenCalled()
    expect((await supertest(httpd).post('/activities').set(as('alice'))).status).toBe(200)
    expect(gate.refusal).toHaveBeenCalledWith('alice')
  })

  test('fails open when the gate lookup throws', async () => {
    vi.mocked(gate.refusal).mockRejectedValueOnce(new Error('db down'))
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await supertest(buildGatedApp()).post('/activities').set(as('expired'))).status).toBe(200)
    errorSpy.mockRestore()
  })
})

describe('createAuditLogMiddleware', () => {
  const buildAuditedApp = () => {
    const httpd = express()
    httpd.use(express.json())
    httpd.use(createAuditLogMiddleware(bearerAuth))
    const notes = express.Router()
    notes.put('/:id', (req, res) => {
      if (req.params.id === 'missing') {
        res.status(404).json({ error: `No note ${String(req.body.content)}`, success: false })
        return
      }
      res.json({ success: true })
    })
    httpd.use('/notes', notes)
    return httpd
  }

  const audited = (): string =>
    JSON.stringify([
      ...vi.mocked(auditLog.auditInfo).mock.calls,
      ...vi.mocked(auditLog.auditWarn).mock.calls,
      ...vi.mocked(auditLog.auditError).mock.calls,
    ])

  test('keeps the route template and body shape, not the content, keys or id', async () => {
    const id = '7f3c2a10-5b8e-4d6f-9a21-0c4e8b7d1f93'
    const res = await supertest(buildAuditedApp())
      .put(`/notes/${id}`)
      .set('Authorization', 'Bearer token-alice')
      .send({ content: 'my private note', password: 'hunter2' })
    expect(res.status).toBe(200)

    expect(auditLog.auditInfo).toHaveBeenCalledWith('alice', 'data', 'PUT /notes/:id', {
      body: { fields: 2, type: 'object' },
    })
    const row = audited()
    for (const leaked of ['my private note', 'hunter2', 'content', 'password', id]) {
      expect(row).not.toContain(leaked)
    }
  })

  test('audits a write made with an API token as its owner', async () => {
    apiTokens.seed({ token: 'aur_pat_bob', username: 'bob' })
    await supertest(buildAuditedApp())
      .put('/notes/7f3c2a10-5b8e-4d6f-9a21-0c4e8b7d1f93')
      .set('Authorization', 'Bearer aur_pat_bob')
      .send({ content: 'x' })

    expect(auditLog.auditInfo).toHaveBeenCalledWith('bob', 'data', 'PUT /notes/:id', {
      body: { fields: 1, type: 'object' },
    })
  })

  test('audits an error with its status and type, not the response body', async () => {
    await supertest(buildAuditedApp())
      .put('/notes/missing')
      .set('Authorization', 'Bearer token-alice')
      .send({ content: 'my private note' })

    expect(auditLog.auditWarn).toHaveBeenCalledWith('alice', 'data', 'PUT /notes/:id', {
      body: { fields: 1, type: 'object' },
      error_type: 'not_found',
      status: 404,
    })
    expect(audited()).not.toContain('my private note')
  })
})

describe('createAuthMiddleware with sessions valid-from', () => {
  const validFrom = new Date('2026-12-15T12:00:00Z')
  const realAuth = createAuth('test-secret-key-32-bytes-long!!!', {
    now: () => validFrom.getTime() + 60_000,
    sessionsValidFrom: (user) => (user === 'alice' ? validFrom : null),
  })
  const buildRealApp = () => {
    const httpd = express()
    const realBearerAuth = createBearerUser({ apiTokens: apiTokens.apiTokenAuth, auth: realAuth })
    httpd.use(createAuthMiddleware(realBearerAuth, httpError(401, 'Unauthorized')))
    httpd.get('/who', (req, res) => {
      res.json({ user: req.user })
    })
    httpd.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(401).json({ error: err.message })
    })
    return httpd
  }
  const withToken = (token: string) =>
    supertest(buildRealApp()).get('/who').set('Authorization', `Bearer ${token}`)

  test('refuses a session token issued before the account ended its sessions', async () => {
    const response = await withToken(
      realAuth.createToken('alice', { issuedAt: new Date(validFrom.getTime() - 1000) }),
    )
    expect(response.status).toBe(401)
    expect(db.migrateSchemaIfNeeded).not.toHaveBeenCalled()
  })

  test('accepts one issued after', async () => {
    const response = await withToken(
      realAuth.createToken('alice', { issuedAt: new Date(validFrom.getTime() + 1000) }),
    )
    expect(response.status).toBe(200)
    expect(response.body.user).toBe('alice')
  })

  test('accepts an API token whatever the valid-from', async () => {
    apiTokens.seed({ token: 'aur_pat_alice', username: 'alice' })
    const response = await withToken('aur_pat_alice')
    expect(response.status).toBe(200)
    expect(response.body.user).toBe('alice')
  })
})
