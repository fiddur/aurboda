import express, { json } from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { createRateLimits } from '../../api/rate-limit-middleware.ts'
import { API_TOKEN_EXPIRED_MESSAGE, apiTokenScopeMessage } from '../../services/api-tokens.ts'
import {
  createTokenBucketLimiter,
  RATE_LIMITS,
  tooManyFailedLoginsMessage,
} from '../../services/rate-limit.ts'
import { createTestApiTokenAuth } from '../../test/fake-api-tokens-db.ts'
import { createOwnTracksRouter, type OwnTracksDeps, parseBasicAuth } from './router.ts'

const createFailedLogins = (now = () => 0) =>
  createRateLimits({
    accountOf: () => undefined,
    clientIp: () => '203.0.113.7',
    now,
    uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, () => 0),
  }).failedLogins

describe('parseBasicAuth', () => {
  test('parses valid Basic auth header', () => {
    const encoded = Buffer.from('testuser:testpass').toString('base64')
    const result = parseBasicAuth(`Basic ${encoded}`)
    expect(result).toEqual({ password: 'testpass', username: 'testuser' })
  })

  test('returns undefined for missing header', () => {
    expect(parseBasicAuth(undefined)).toBeUndefined()
  })

  test('returns undefined for empty header', () => {
    expect(parseBasicAuth('')).toBeUndefined()
  })

  test('returns undefined for non-Basic auth', () => {
    expect(parseBasicAuth('Bearer token123')).toBeUndefined()
  })

  test('returns undefined for invalid base64', () => {
    expect(parseBasicAuth('Basic !!!invalid!!!')).toBeUndefined()
  })

  test('returns undefined for missing colon in decoded value', () => {
    const encoded = Buffer.from('nocolon').toString('base64')
    expect(parseBasicAuth(`Basic ${encoded}`)).toBeUndefined()
  })

  test('handles password with colons', () => {
    const encoded = Buffer.from('user:pass:with:colons').toString('base64')
    const result = parseBasicAuth(`Basic ${encoded}`)
    expect(result).toEqual({ password: 'pass:with:colons', username: 'user' })
  })

  test('rejects an empty password — pg would fall back to PGPASSWORD', () => {
    const encoded = Buffer.from('user:').toString('base64')
    expect(parseBasicAuth(`Basic ${encoded}`)).toBeUndefined()
  })

  test('rejects an empty username', () => {
    const encoded = Buffer.from(':pass').toString('base64')
    expect(parseBasicAuth(`Basic ${encoded}`)).toBeUndefined()
  })

  test('handles special characters in credentials', () => {
    const encoded = Buffer.from('user@domain.com:p@$$w0rd!').toString('base64')
    const result = parseBasicAuth(`Basic ${encoded}`)
    expect(result).toEqual({
      password: 'p@$$w0rd!',
      username: 'user@domain.com',
    })
  })

  test('handles case-insensitive Basic prefix', () => {
    const encoded = Buffer.from('user:pass').toString('base64')
    expect(parseBasicAuth(`basic ${encoded}`)).toEqual({
      password: 'pass',
      username: 'user',
    })
    expect(parseBasicAuth(`BASIC ${encoded}`)).toEqual({
      password: 'pass',
      username: 'user',
    })
  })
})

describe('OwnTracks Router', () => {
  const tokens = createTestApiTokenAuth([
    { token: 'aur_pat_alice', username: 'alice' },
    { scopes: ['source:owntracks'], token: 'aur_pat_phone', username: 'alice' },
    { scopes: ['source:scrobbles'], token: 'aur_pat_scrobbler', username: 'alice' },
    { expires_at: new Date(0), token: 'aur_pat_expired', username: 'alice' },
    {
      expires_at: new Date(0),
      scopes: ['source:owntracks'],
      token: 'aur_pat_expired_phone',
      username: 'alice',
    },
  ])
  const mockDeps: Omit<OwnTracksDeps, 'failedLogins'> = {
    insertLocation: vi.fn(),
    insertPlace: vi.fn(),
    loginToUserDb: vi.fn(),
    onLocationInserted: vi.fn(),
    authorizeApiToken: vi.fn(tokens.apiTokenAuth.authorize),
    serviceRole: 'aurboda_service',
    userExists: vi.fn(async (user: string) => user !== 'nodatabase'),
  }

  function createTestApp(failedLogins = createFailedLogins()) {
    const app = express()
    app.use(json())
    app.use('/ownTracks', createOwnTracksRouter({ ...mockDeps, failedLogins }))
    return app
  }

  function basicAuth(username: string, password: string): string {
    return 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64')
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('Authentication', () => {
    test('returns 401 without authorization header', async () => {
      const app = createTestApp()
      const response = await request(app).post('/ownTracks').send({ _type: 'location' })

      expect(response.status).toBe(401)
      expect(response.body).toEqual({ error: 'Unauthorized', success: false })
      expect(response.headers['www-authenticate']).toBe('Basic realm="OwnTracks"')
    })

    test('returns 401 with Bearer token instead of Basic', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/ownTracks')
        .set('Authorization', 'Bearer sometoken')
        .send({ _type: 'location' })

      expect(response.status).toBe(401)
      expect(response.body.error).toBe('Unauthorized')
    })

    test('returns 401 with malformed Basic auth (no colon)', async () => {
      const app = createTestApp()
      const encoded = Buffer.from('nocolon').toString('base64')
      const response = await request(app)
        .post('/ownTracks')
        .set('Authorization', `Basic ${encoded}`)
        .send({ _type: 'location' })

      expect(response.status).toBe(401)
      expect(response.body.error).toBe('Unauthorized')
    })

    test('returns 401 for an empty password, without attempting a login', async () => {
      // `pg` treats an empty password as unset and falls back to PGPASSWORD
      // from the environment, so this must never reach loginToUserDb.
      const app = createTestApp()
      const response = await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', ''))
        .send({ _type: 'location' })

      expect(response.status).toBe(401)
      expect(response.body.error).toBe('Unauthorized')
      expect(mockDeps.loginToUserDb).not.toHaveBeenCalled()
    })

    test('returns 401 when loginToUserDb fails with authentication error', async () => {
      vi.mocked(mockDeps.loginToUserDb).mockRejectedValue(
        new Error('password authentication failed for user "testuser"'),
      )

      const app = createTestApp()
      const response = await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', 'wrongpass'))
        .send({ _type: 'location' })

      expect(response.status).toBe(401)
      expect(response.body.error).toBe('Invalid credentials')
      expect(response.headers['www-authenticate']).toBe('Basic realm="OwnTracks"')
    })

    test.each([
      ['the service role', 'aurboda_service'],
      ['a role without a database', 'nodatabase'],
    ])('answers %s as a wrong password, without attempting a login', async (_name, username) => {
      const app = createTestApp()
      const attempt = () =>
        request(app)
          .post('/ownTracks')
          .set('Authorization', basicAuth(username, 'any'))
          .send({ _type: 'location' })

      const response = await attempt()
      expect(response.status).toBe(401)
      expect(response.body).toEqual({ error: 'Invalid credentials', success: false })
      expect(response.headers['www-authenticate']).toBe('Basic realm="OwnTracks"')

      for (let i = 0; i < RATE_LIMITS.failed_logins_by_username.free_failures; i++) await attempt()
      expect((await attempt()).status).toBe(429)
      expect(mockDeps.loginToUserDb).not.toHaveBeenCalled()
    })

    test('returns 500 for non-auth database errors', async () => {
      vi.mocked(mockDeps.loginToUserDb).mockRejectedValue(new Error('Connection refused'))

      const app = createTestApp()
      const response = await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', 'testpass'))
        .send({ _type: 'location' })

      expect(response.status).toBe(500)
      expect(response.body.error).toBe('Internal server error')
    })

    test('calls loginToUserDb with correct credentials', async () => {
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()

      const app = createTestApp()
      await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('myuser', 'mypassword'))
        .send({ _type: 'status' })

      expect(mockDeps.loginToUserDb).toHaveBeenCalledWith('myuser', 'mypassword')
    })
  })

  describe('API tokens', () => {
    const location = { _type: 'location', lat: 59.3293, lon: 18.0686, tst: 1705936800 }

    test("a token for the right user stores the location without the user's password", async () => {
      vi.mocked(mockDeps.insertLocation).mockResolvedValue()
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('alice', 'aur_pat_alice'))
        .send(location)

      expect(response.status).toBe(200)
      expect(mockDeps.insertLocation).toHaveBeenCalledWith('alice', expect.objectContaining({ lat: 59.3293 }))
      expect(mockDeps.loginToUserDb).not.toHaveBeenCalled()
    })

    test("another user's name with a valid token is refused", async () => {
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('bob', 'aur_pat_alice'))
        .send(location)

      expect(response.status).toBe(401)
      expect(response.body.error).toBe('Invalid credentials')
      expect(response.headers['www-authenticate']).toBe('Basic realm="OwnTracks"')
      expect(mockDeps.insertLocation).not.toHaveBeenCalled()
      expect(mockDeps.loginToUserDb).not.toHaveBeenCalled()
    })

    test('a token made for OwnTracks stores the location', async () => {
      vi.mocked(mockDeps.insertLocation).mockResolvedValue()
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('alice', 'aur_pat_phone'))
        .send(location)

      expect(response.status).toBe(200)
      expect(mockDeps.insertLocation).toHaveBeenCalledWith('alice', expect.objectContaining({ lat: 59.3293 }))
    })

    test.each(['aur_pat_expired', 'aur_pat_expired_phone'])('%s is a 401 that says so', async (token) => {
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('alice', token))
        .send(location)

      expect(response.status).toBe(401)
      expect(response.body).toEqual({ error: API_TOKEN_EXPIRED_MESSAGE, success: false })
      expect(response.headers['www-authenticate']).toBe('Basic realm="OwnTracks"')
      expect(mockDeps.insertLocation).not.toHaveBeenCalled()
    })

    test('a token for another source is a 403 that says so, without a challenge', async () => {
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('alice', 'aur_pat_scrobbler'))
        .send(location)

      expect(response.status).toBe(403)
      expect(response.body).toEqual({ error: apiTokenScopeMessage(['source:scrobbles']), success: false })
      expect(response.headers['www-authenticate']).toBeUndefined()
      expect(mockDeps.insertLocation).not.toHaveBeenCalled()
    })

    test.each(['aur_pat_expired', 'aur_pat_scrobbler', 'aur_pat_phone'])(
      "another user's name with %s is the generic 401, and no use of the token",
      async (token) => {
        tokens.calls.recorded.length = 0
        for (const row of tokens.rows) row.last_used_at = null
        const response = await request(createTestApp())
          .post('/ownTracks')
          .set('Authorization', basicAuth('bob', token))
          .send(location)

        expect(response.status).toBe(401)
        expect(response.body).toEqual({ error: 'Invalid credentials', success: false })
        expect(mockDeps.insertLocation).not.toHaveBeenCalled()
        expect(tokens.calls.recorded).toEqual([])
      },
    )

    test('a verdict that names someone else is refused, whatever the resolver was asked', async () => {
      vi.mocked(mockDeps.authorizeApiToken).mockResolvedValueOnce({ outcome: 'accepted', user: 'alice' })
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('bob', 'aur_pat_alice'))
        .send(location)

      expect(response.status).toBe(401)
      expect(mockDeps.insertLocation).not.toHaveBeenCalled()
    })

    test('a token lookup that fails is a server fault', async () => {
      vi.mocked(mockDeps.authorizeApiToken).mockRejectedValueOnce(new Error('Connection refused'))
      const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('alice', 'aur_pat_alice'))
        .send(location)

      expect(response.status).toBe(500)
      expect(response.body).toEqual({ error: 'Internal server error', success: false })
      logged.mockRestore()
    })

    test('an unknown token is refused without a password check', async () => {
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('alice', 'aur_pat_revoked'))
        .send(location)

      expect(response.status).toBe(401)
      expect(response.body.error).toBe('Invalid credentials')
      expect(mockDeps.loginToUserDb).not.toHaveBeenCalled()
      expect(mockDeps.insertLocation).not.toHaveBeenCalled()
    })

    test('a password is still checked against the database, not as a token', async () => {
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
      vi.mocked(mockDeps.insertLocation).mockResolvedValue()
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('alice', 'secret'))
        .send(location)

      expect(response.status).toBe(200)
      expect(mockDeps.loginToUserDb).toHaveBeenCalledWith('alice', 'secret')
      expect(mockDeps.authorizeApiToken).not.toHaveBeenCalled()
    })
  })

  describe('username case', () => {
    const location = { _type: 'location', lat: 59.3293, lon: 18.0686, tst: 1705936800 }

    test('a capitalised username matches the token owner and stores under the lowercase name', async () => {
      vi.mocked(mockDeps.insertLocation).mockResolvedValue()
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('Alice', 'aur_pat_alice'))
        .send(location)

      expect(response.status).toBe(200)
      expect(mockDeps.insertLocation).toHaveBeenCalledWith('alice', expect.objectContaining({ lat: 59.3293 }))
    })

    test('a capitalised username signs in with the password as the lowercase name', async () => {
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
      vi.mocked(mockDeps.insertLocation).mockResolvedValue()
      const response = await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('TestUser', 'testpass'))
        .send(location)

      expect(response.status).toBe(200)
      expect(mockDeps.loginToUserDb).toHaveBeenCalledWith('testuser', 'testpass')
      expect(mockDeps.insertLocation).toHaveBeenCalledWith('testuser', expect.anything())
    })
  })

  describe('failed sign-in limit', () => {
    const free = RATE_LIMITS.failed_logins_by_username.free_failures
    const wrongPassword = () =>
      vi
        .mocked(mockDeps.loginToUserDb)
        .mockRejectedValue(new Error('password authentication failed for user "alice"'))
    const post = (app: express.Express, username: string, password: string) =>
      request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth(username, password))
        .send({ _type: 'status' })
    const fail = async (app: express.Express, times: number, password = 'wrong') => {
      for (let i = 0; i < times; i++) expect((await post(app, 'alice', password)).status).toBe(401)
    }

    test('past the free failures answers 429 with Retry-After, without checking the password', async () => {
      wrongPassword()
      const app = createTestApp()
      await fail(app, free + 1)
      vi.mocked(mockDeps.loginToUserDb).mockClear()

      const response = await post(app, 'alice', 'right')
      expect(response.status).toBe(429)
      expect(response.headers['retry-after']).toBe('1')
      expect(response.body).toEqual({ error: tooManyFailedLoginsMessage(1), success: false })
      expect(mockDeps.loginToUserDb).not.toHaveBeenCalled()
    })

    test.each([
      ['an expired', 'aur_pat_expired', 401],
      ['a wrong-scope', 'aur_pat_scrobbler', 403],
      ['an unknown', 'aur_pat_revoked', 401],
    ])('%s token does not count as a failed login', async (_name, token, status) => {
      const app = createTestApp()
      for (let i = 0; i <= free + 1; i++) expect((await post(app, 'alice', token)).status).toBe(status)
      expect((await post(app, 'alice', 'aur_pat_alice')).status).toBe(200)
    })

    test("another user's name with a token does not count against that user", async () => {
      const app = createTestApp()
      for (let i = 0; i <= free + 1; i++) expect((await post(app, 'bob', 'aur_pat_alice')).status).toBe(401)
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
      expect((await post(app, 'bob', 'right')).status).toBe(200)
    })

    test('a token is answered as ever while the password has to wait', async () => {
      const app = createTestApp()
      wrongPassword()
      await fail(app, free + 1)
      expect((await post(app, 'alice', 'right')).status).toBe(429)
      expect((await post(app, 'alice', 'aur_pat_alice')).status).toBe(200)
      expect((await post(app, 'alice', 'aur_pat_expired')).status).toBe(401)
      expect((await post(app, 'alice', 'aur_pat_revoked')).status).toBe(401)
    })

    test("a phone that goes on sending a token does not draw out the wait for its owner's password", async () => {
      let now = 0
      const failedLogins = createFailedLogins(() => now)
      const app = createTestApp(failedLogins)
      wrongPassword()
      await fail(app, free + 1)
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()

      now = 900
      for (const token of ['aur_pat_alice', 'aur_pat_revoked']) await post(app, 'alice', token)
      expect((await post(app, 'alice', 'right')).status).toBe(429)
      now = 1000
      expect((await post(app, 'alice', 'right')).status).toBe(200)
    })

    test('counts against the budget POST /login draws on, whatever the case of the name', async () => {
      const failedLogins = createFailedLogins()
      for (let i = 0; i <= free; i++) failedLogins.begin({} as express.Request, 'alice')

      expect((await post(createTestApp(failedLogins), 'Alice', 'right')).status).toBe(429)
    })

    test('the right password clears the failures', async () => {
      const app = createTestApp()
      wrongPassword()
      await fail(app, free)
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
      expect((await post(app, 'alice', 'right')).status).toBe(200)

      wrongPassword()
      await fail(app, free)
      expect((await post(app, 'alice', 'wrong')).status).toBe(401)
    })

    test('a token does not clear failed guesses at the password', async () => {
      const app = createTestApp()
      wrongPassword()
      await fail(app, free)
      expect((await post(app, 'alice', 'aur_pat_alice')).status).toBe(200)

      await fail(app, 1)
      expect((await post(app, 'alice', 'wrong')).status).toBe(429)
    })

    test('a database failure is not counted', async () => {
      vi.mocked(mockDeps.loginToUserDb).mockRejectedValue(new Error('Connection refused'))
      const app = createTestApp()
      for (let i = 0; i <= free + 1; i++) expect((await post(app, 'alice', 'secret')).status).toBe(500)
    })
  })

  describe('Location messages', () => {
    beforeEach(() => {
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
    })

    test('stores location data correctly', async () => {
      vi.mocked(mockDeps.insertLocation).mockResolvedValue()

      const app = createTestApp()
      const timestamp = 1705936800 // 2024-01-22T14:00:00Z

      const response = await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', 'testpass'))
        .send({
          _type: 'location',
          acc: 10,
          alt: 100,
          inregions: ['home', 'city'],
          lat: 59.3293,
          lon: 18.0686,
          tst: timestamp,
          vel: 5,
        })

      expect(response.status).toBe(200)
      expect(response.text).toBe('[]')
      expect(response.headers['content-type']).toMatch(/^application\/json/)

      expect(mockDeps.insertLocation).toHaveBeenCalledWith('testuser', {
        accuracy: 10,
        altitude: 100,
        lat: 59.3293,
        lon: 18.0686,
        regions: ['home', 'city'],
        source: 'owntracks',
        time: new Date(timestamp * 1000),
        velocity: 5,
      })
    })

    test('handles location with minimal fields', async () => {
      vi.mocked(mockDeps.insertLocation).mockResolvedValue()

      const app = createTestApp()
      const timestamp = 1705936800

      await request(app).post('/ownTracks').set('Authorization', basicAuth('testuser', 'testpass')).send({
        _type: 'location',
        lat: 59.3293,
        lon: 18.0686,
        tst: timestamp,
      })

      expect(mockDeps.insertLocation).toHaveBeenCalledWith('testuser', {
        accuracy: undefined,
        altitude: undefined,
        lat: 59.3293,
        lon: 18.0686,
        regions: undefined,
        source: 'owntracks',
        time: new Date(timestamp * 1000),
        velocity: undefined,
      })
    })
  })

  describe('Waypoint messages', () => {
    beforeEach(() => {
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
    })

    test('stores waypoint data correctly', async () => {
      vi.mocked(mockDeps.insertPlace).mockResolvedValue()

      const app = createTestApp()

      const response = await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', 'testpass'))
        .send({
          _type: 'waypoint',
          desc: 'Home',
          lat: 59.3293,
          lon: 18.0686,
          rad: 100,
          rid: 'home-123',
        })

      expect(response.status).toBe(200)
      expect(response.text).toBe('[]')

      expect(mockDeps.insertPlace).toHaveBeenCalledWith('testuser', {
        externalId: 'home-123',
        lat: 59.3293,
        lon: 18.0686,
        name: 'Home',
        radius: 100,
        source: 'owntracks',
      })
    })
  })

  describe('Status messages', () => {
    beforeEach(() => {
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
    })

    test('accepts status messages without storing anything', async () => {
      const app = createTestApp()

      const response = await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', 'testpass'))
        .send({
          _type: 'status',
          status: 1,
        })

      expect(response.status).toBe(200)
      expect(response.text).toBe('[]')

      expect(mockDeps.insertLocation).not.toHaveBeenCalled()
      expect(mockDeps.insertPlace).not.toHaveBeenCalled()
    })
  })

  describe('Unknown message types', () => {
    beforeEach(() => {
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
    })

    test('accepts unknown message types without error', async () => {
      const app = createTestApp()

      const response = await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', 'testpass'))
        .send({
          _type: 'transition',
          event: 'enter',
        })

      expect(response.status).toBe(200)
      expect(response.text).toBe('[]')

      expect(mockDeps.insertLocation).not.toHaveBeenCalled()
      expect(mockDeps.insertPlace).not.toHaveBeenCalled()
    })
  })

  describe('onLocationInserted', () => {
    beforeEach(() => {
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
    })

    test('a location message reports the user and the point time', async () => {
      const timestamp = 1705936800

      await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', 'testpass'))
        .send({ _type: 'location', lat: 59.3293, lon: 18.0686, tst: timestamp })

      expect(mockDeps.onLocationInserted).toHaveBeenCalledTimes(1)
      expect(mockDeps.onLocationInserted).toHaveBeenCalledWith('testuser', new Date(timestamp * 1000))
    })

    test('a waypoint message does not report a location', async () => {
      await request(createTestApp())
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', 'testpass'))
        .send({ _type: 'waypoint', desc: 'Home', lat: 59.3293, lon: 18.0686, rad: 100, rid: 'home-123' })

      expect(mockDeps.onLocationInserted).not.toHaveBeenCalled()
    })
  })
  describe('read-only accounts', () => {
    test('answers 402 and stores nothing', async () => {
      vi.mocked(mockDeps.loginToUserDb).mockResolvedValue()
      const app = express()
      app.use(json())
      app.use(
        '/ownTracks',
        createOwnTracksRouter({
          ...mockDeps,
          failedLogins: createFailedLogins(),
          readOnlyRefusal: async (user) =>
            user === 'expired' ? { error: 'read-only', payment_url: 'https://pay.example' } : null,
        }),
      )

      const refused = await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('expired', 'testpass'))
        .send({ _type: 'location', lat: 59.3293, lon: 18.0686, tst: 1705936800 })
      expect(refused.status).toBe(402)
      expect(refused.body).toEqual({ error: 'read-only', payment_url: 'https://pay.example', success: false })
      expect(mockDeps.insertLocation).not.toHaveBeenCalled()

      const stored = await request(app)
        .post('/ownTracks')
        .set('Authorization', basicAuth('testuser', 'testpass'))
        .send({ _type: 'location', lat: 59.3293, lon: 18.0686, tst: 1705936800 })
      expect(stored.status).toBe(200)
      expect(mockDeps.insertLocation).toHaveBeenCalledTimes(1)
    })
  })
})
