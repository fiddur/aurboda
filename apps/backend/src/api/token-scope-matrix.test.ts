import { type TokenNeed, tokenScopes, tokenScopesAllow, tokenScopesOpenMcp } from '@aurboda/api-spec'
import express, { json, Router } from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as Db from '../db/index.ts'

import { createAuth } from '../auth.ts'
import { errorResponseBody, httpError, isHttpError } from '../http-error.ts'
import { createOwnTracksRouter } from '../integrations/owntracks/router.ts'
import { createAudioscrobblerRouter } from '../integrations/scrobble-receiver/audioscrobbler-router.ts'
import { createListenBrainzRouter } from '../integrations/scrobble-receiver/listenbrainz-router.ts'
import { createBearerUser } from '../services/bearer-user.ts'
import { createTokenBucketLimiter, RATE_LIMITS } from '../services/rate-limit.ts'
import { type ApiTokenSeed, createTestApiTokenAuth } from '../test/fake-api-tokens-db.ts'

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  insertAuditLog: vi.fn(async () => {}),
  migrateSchemaIfNeeded: vi.fn(async () => {}),
}))
vi.mock('../services/exported-shared-food.ts', () => ({
  reconcileExportedSharedFoodItems: vi.fn(async () => null),
}))
vi.mock('../services/backfill-meal-food-item-names.ts', () => ({
  backfillMealFoodItemNames: vi.fn(async () => {}),
}))
vi.mock('../services/backfill-screentime-activities.ts', () => ({
  backfillScreentimeActivities: vi.fn(async () => {}),
}))
vi.mock('../services/retype-legacy-screentime.ts', () => ({ retypeLegacyScreentime: vi.fn(async () => {}) }))
vi.mock('../services/redact-garmin-login-audit.ts', () => ({ redactGarminLoginAudit: vi.fn(async () => {}) }))
vi.mock('../services/sanitize-stored-svg-icons.ts', () => ({ sanitizeStoredSvgIcons: vi.fn(async () => {}) }))

const { createMcpRouter } = await import('../mcp.ts')
const { createAuditLogMiddleware, createAuthMiddleware } = await import('./middleware.ts')
const { bearerAccount, createRateLimits, mountRateLimits } = await import('./rate-limit-middleware.ts')

const HOUR = 60 * 60 * 1000
const LISTENED_AT = Math.floor(Date.now() / 1000) - 3600

const reached: string[] = []

/** In the order api.ts mounts them. */
const buildApp = (seeds: ApiTokenSeed[]) => {
  const { apiTokenAuth, calls } = createTestApiTokenAuth(seeds)
  const auth = createAuth('test-secret-key-32-bytes-long!!!')
  const bearerAuth = createBearerUser({ apiTokens: apiTokenAuth, auth })
  const authorizeApiToken = apiTokenAuth.authorize
  const rateLimits = createRateLimits({
    accountOf: bearerAccount(bearerAuth),
    clientIp: () => undefined,
    now: Date.now,
    uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, Date.now),
  })

  const app = express()
  mountRateLimits(app, rateLimits)
  app.use('/mcp', createMcpRouter(auth, { authorizeApiToken: apiTokenAuth.authorizeTools }))
  const scrobbles = {
    authorizeApiToken,
    listScrobbles: async () => [],
    readOnlyRefusal: async () => null,
    scrobbleSpan: async () => ({ count: 0, latest: null, oldest: null }),
    storeScrobbles: async (user: string) => {
      reached.push(user)
      return { stored: 1 }
    },
  }
  app.use('/listenbrainz', createListenBrainzRouter(scrobbles))
  app.use('/audioscrobbler', createAudioscrobblerRouter(scrobbles))
  app.use(json())
  app.use(createAuditLogMiddleware(bearerAuth))
  const authMiddleware = createAuthMiddleware(bearerAuth, httpError(401, 'Unauthorized'))
  const reach = (req: express.Request, res: express.Response) => {
    reached.push(req.user!)
    res.json({ success: true })
  }
  app.get('/activities', authMiddleware, reach)
  app.use('/activities', Router().get('/recent', authMiddleware, reach).get('/:id', authMiddleware, reach))
  app.use('/meals', Router().post('/', authMiddleware, reach).patch('/:id', authMiddleware, reach))
  app.use('/feed', Router().post('/articles/preview', authMiddleware, reach))
  app.use('/admin', Router().get('/users', authMiddleware, reach))
  app.use('/oauth', Router().get('/connections', authMiddleware, reach))
  app.get('/not-in-the-document', authMiddleware, reach)
  app.use('/every', authMiddleware, reach)
  app.use('/sync', Router().post('/activitywatch', authMiddleware, reach))
  app.use(
    '/ownTracks',
    createOwnTracksRouter({
      authorizeApiToken,
      failedLogins: rateLimits.failedLogins,
      insertLocation: async (user) => {
        reached.push(user)
      },
      insertPlace: async () => {},
      loginToUserDb: async () => {
        throw new Error('a token must not be tried as a password')
      },
      serviceRole: undefined,
      userExists: async () => true,
    }),
  )
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = isHttpError(err) ? err.status : 500
    res.status(status).json(errorResponseBody(err, status))
  })
  return { calls, http: supertest(app) }
}

type Http = ReturnType<typeof buildApp>['http']

interface Surface {
  name: string
  opens: TokenNeed
  send: (http: Http, token: string) => Promise<supertest.Response>
  /** HTTP status of an expired token, where it is not 401. */
  expiredStatus?: number
}

const scrobble = { 'artist[0]': 'Artist', 'timestamp[0]': String(LISTENED_AT), 'track[0]': 'Track' }

const SURFACES: Surface[] = [
  ...(
    [
      ['get', '/activities', 'read'],
      ['get', '/activities/', 'read'],
      ['head', '/activities', 'read'],
      ['get', '/activities/recent', 'read'],
      ['get', '/activities/3f2a', 'read'],
      ['get', '/activities/%72ecent', 'read'],
      ['post', '/meals', 'write:food'],
      ['patch', '/meals/3f2a?read=1', 'write:food'],
      ['post', '/feed/articles/preview', 'read'],
      ['get', '/admin/users', 'admin'],
      ['get', '/oauth/connections', 'account'],
      ['get', '/not-in-the-document', 'unlisted'],
      ['get', '/every/activities', 'unlisted'],
      ['get', '/ACTIVITIES/recent', 'read'],
      ['post', '/MEALS', 'write:food'],
    ] as const
  ).map(
    ([method, path, opens]): Surface => ({
      name: `${method} ${path}`,
      opens,
      send: async (http, token) => http[method](path).set('Authorization', `Bearer ${token}`),
    }),
  ),
  {
    name: 'POST /sync/activitywatch',
    opens: 'source:activitywatch',
    send: async (http, token) =>
      http.post('/sync/activitywatch').set('Authorization', `Bearer ${token}`).send({}),
  },
  {
    name: '/mcp',
    opens: 'unlisted',
    send: async (http, token) =>
      http
        .post('/mcp')
        .set('Accept', 'application/json, text/event-stream')
        .set('Authorization', `Bearer ${token}`)
        .send({
          id: 1,
          jsonrpc: '2.0',
          method: 'initialize',
          params: {
            capabilities: {},
            clientInfo: { name: 'test-client', version: '1.0.0' },
            protocolVersion: '2024-11-05',
          },
        }),
  },
  {
    name: '/ownTracks',
    opens: 'source:owntracks',
    send: async (http, token) =>
      http
        .post('/ownTracks')
        .auth('alice', token)
        .send({ _type: 'location', lat: 59.3, lon: 18.1, tst: LISTENED_AT }),
  },
  {
    name: 'ListenBrainz submit',
    opens: 'source:scrobbles',
    send: async (http, token) =>
      http
        .post('/listenbrainz/1/submit-listens')
        .set('Authorization', `Token ${token}`)
        .send({
          listen_type: 'single',
          payload: [
            { listened_at: LISTENED_AT, track_metadata: { artist_name: 'Artist', track_name: 'Track' } },
          ],
        }),
  },
  {
    expiredStatus: 403,
    name: 'Last.fm scrobble',
    opens: 'source:scrobbles',
    send: async (http, token) =>
      http
        .post('/audioscrobbler/2.0/')
        .type('form')
        .send({ ...scrobble, format: 'json', method: 'track.scrobble', sk: token }),
  },
]

const TOKENS = [
  { scopes: null, title: 'a full token' },
  ...tokenScopes.map((scope) => ({ scopes: [scope], title: `a token for ${scope}` })),
]

const CASES = TOKENS.flatMap(({ scopes, title }) =>
  SURFACES.map((surface) => ({
    allowed: surface.name === '/mcp' ? tokenScopesOpenMcp(scopes) : tokenScopesAllow(scopes, surface.opens),
    scopes,
    surface,
    title: `${title} at ${surface.name}`,
  })),
)

beforeEach(() => {
  reached.length = 0
})

describe('a full token passes everywhere, and a limited one only where its scope is asked for', () => {
  test.each(CASES)('$title', async ({ allowed, scopes, surface }) => {
    const { calls, http } = buildApp([
      { expires_at: new Date(Date.now() + HOUR), scopes, token: 'aur_pat_x', username: 'alice' },
    ])
    const response = await surface.send(http, 'aur_pat_x')

    expect(response.status).toBe(allowed ? 200 : 403)
    const withoutTools = tokenScopesAllow(scopes, 'account') ? ['read'] : []
    const needs = surface.name === '/mcp' ? withoutTools : [surface.opens]
    expect(calls.recorded.map((use) => use.needs)).toEqual(allowed ? [needs] : [])
    if (surface.name !== '/mcp') expect(reached).toEqual(allowed ? ['alice'] : [])
  })
})

describe('the token of a connected MCP client opens nothing here, whatever it was given', () => {
  // At /ownTracks it is tried as the password, which it is not.
  test.each(SURFACES.filter(({ name }) => !['/mcp', '/ownTracks'].includes(name)))(
    '$name',
    async ({ expiredStatus, send }) => {
      const { http } = buildApp([])
      expect((await send(http, 'aur_at_x')).status).toBe(expiredStatus ?? 401)
      expect(reached).toEqual([])
    },
  )
})

describe('an expired token passes nowhere', () => {
  test.each(CASES)('$title', async ({ scopes, surface }) => {
    const { calls, http } = buildApp([
      { expires_at: new Date(Date.now() - 1), scopes, token: 'aur_pat_x', username: 'alice' },
    ])
    const response = await surface.send(http, 'aur_pat_x')

    expect(response.status).toBe(surface.expiredStatus ?? 401)
    if (surface.name !== 'head /activities') expect(response.text).toContain('This API token has expired.')
    expect(calls.recorded).toEqual([])
    expect(reached).toEqual([])
  })
})

describe('a token with a scope this version does not know, or none, passes nowhere', () => {
  test.each(
    [['read:everything'], ['unlisted'], ['full'], []].flatMap((scopes) =>
      SURFACES.map((surface) => ({ scopes, surface })),
    ),
  )('$scopes at $surface.name', async ({ scopes, surface }) => {
    const { http } = buildApp([{ scopes, token: 'aur_pat_x', username: 'alice' }])
    expect((await surface.send(http, 'aur_pat_x')).status).toBe(403)
    expect(reached).toEqual([])
  })
})
