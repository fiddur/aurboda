import { sourceTokenScopes } from '@aurboda/api-spec'
import express, { type Request } from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import { createAuth } from '../auth.ts'
import { errorResponseBody, isHttpError } from '../http-error.ts'
import { createBearerUser } from '../services/bearer-user.ts'
import { createTokenBucketLimiter, RATE_LIMITS } from '../services/rate-limit.ts'
import { type ApiTokenSeed, createTestApiTokenAuth } from '../test/fake-api-tokens-db.ts'
import {
  bearerAccount,
  createClientIp,
  createRateLimits,
  isPublicAddress,
  limitBy,
  mountRateLimits,
  rateLimitKey,
  trustProxySetting,
} from './rate-limit-middleware.ts'

const CLIENT = '203.0.113.7'

describe('trustProxySetting', () => {
  test('defaults to trusting the bundled nginx alone', () => {
    expect(trustProxySetting(undefined)).toBe('loopback')
    expect(trustProxySetting('  ')).toBe('loopback')
  })

  test('passes a hop count as a number and anything else as Express reads it', () => {
    expect(trustProxySetting('2')).toBe(2)
    expect(trustProxySetting('loopback, uniquelocal')).toBe('loopback, uniquelocal')
  })
})

test.each([
  [CLIENT, true],
  [`::ffff:${CLIENT}`, true],
  ['2001:db8::1', true],
  ['127.0.0.1', false],
  ['::ffff:127.0.0.1', false],
  ['::1', false],
  ['10.0.0.4', false],
  ['172.18.0.2', false],
  ['192.168.1.20', false],
  ['fd00::2', false],
])('isPublicAddress(%s) is %s', (ip, expected) => {
  expect(isPublicAddress(ip)).toBe(expected)
})

test.each([
  [CLIENT, CLIENT],
  [`::ffff:${CLIENT}`, CLIENT],
  [`::FFFF:${CLIENT}`, CLIENT],
  ['::ffff:cb00:7107', CLIENT],
  ['0:0:0:0:0:ffff:cb00:7107', CLIENT],
  ['2001:db8::1', '2001:0db8:0000:0000::/64'],
  ['2001:0db8:0000:0000:0000:0000:0000:0001', '2001:0db8:0000:0000::/64'],
  ['2001:db8:1:2:3:4:5:6', '2001:0db8:0001:0002::/64'],
  ['2001:DB8:A:B::1', '2001:0db8:000a:000b::/64'],
  ['2001:db8:0:1::', '2001:0db8:0000:0001::/64'],
  ['::3:4:5:6:7:8', '0000:0000:0003:0004::/64'],
  ['2001:db8::1%eth0', '2001:0db8:0000:0000::/64'],
  ['not an address', 'not an address'],
])('rateLimitKey(%s) is %s', (ip, expected) => {
  expect(rateLimitKey(ip)).toBe(expected)
})

describe('createClientIp behind the bundled nginx (trust proxy loopback)', () => {
  const setup = () => {
    const warnings: string[] = []
    const clientIp = createClientIp((message) => warnings.push(message))
    const app = express()
    app.set('trust proxy', 'loopback')
    app.get('/', (req, res) => {
      res.json({ ip: clientIp(req) ?? null })
    })
    return { app, warnings }
  }

  test('takes the address nginx forwarded, not one the client forged before it', async () => {
    const { app } = setup()
    const res = await supertest(app).get('/').set('X-Forwarded-For', `198.51.100.9, ${CLIENT}`)
    expect(res.body).toEqual({ ip: CLIENT })
  })

  test('one IPv6 /64 is one client, another /64 a different one', async () => {
    const app = express()
    app.set('trust proxy', 'loopback')
    mountRateLimits(
      app,
      createRateLimits({
        accountOf: () => undefined,
        clientIp: createClientIp(() => {}),
        now: () => 0,
        uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, () => 0),
      }),
    )
    app.post('/signup', (_req, res) => void res.json({ success: true }))
    const signup = async (ip: string) =>
      (await supertest(app).post('/signup').set('X-Forwarded-For', ip)).status

    for (let i = 0; i < RATE_LIMITS.signups.capacity; i++) {
      expect(await signup(`2001:db8:0:1::${i + 1}`)).toBe(200)
    }
    expect(await signup('2001:db8:0:1:ffff::1')).toBe(429)
    expect(await signup('2001:db8:0:2::1')).toBe(200)
  })

  test('a request with no forwarded address has none to limit by', async () => {
    const { app, warnings } = setup()
    expect((await supertest(app).get('/')).body).toEqual({ ip: null })
    expect(warnings).toEqual([])
  })

  test('an untrusted proxy in front of nginx turns the IP limits off, and says so once', async () => {
    const { app, warnings } = setup()
    for (let i = 0; i < 2; i++) {
      const res = await supertest(app).get('/').set('X-Forwarded-For', `${CLIENT}, 172.18.0.2`)
      expect(res.body).toEqual({ ip: null })
    }
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toContain('TRUST_PROXY')
  })

  test('trusting the proxy network finds the client again', async () => {
    const { app } = setup()
    app.set('trust proxy', 'loopback, uniquelocal')
    const res = await supertest(app).get('/').set('X-Forwarded-For', `${CLIENT}, 172.18.0.2`)
    expect(res.body).toEqual({ ip: CLIENT })
  })
})

describe('mountRateLimits', () => {
  const setup = () => {
    const app = express()
    const limits = createRateLimits({
      accountOf: (req) => req.get('authorization')?.slice('bearer '.length),
      clientIp: (req) => req.get('x-client-ip'),
      now: () => 0,
      uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, () => 0),
    })
    mountRateLimits(app, limits)
    const ok = (_req: express.Request, res: express.Response) => {
      res.json({ success: true })
    }
    app.post('/signup', ok)
    app.post(['/register', '/v1/apps', '/token'], ok)
    app.post('/feed/images', ok)
    app.post('/uploads', ok)
    app.post('/icons', ok)
    app.get('/icons/:user/:id', ok)
    app.delete('/icons/:user/:id', ok)
    app.get('/challenge-data/:username/:token', ok)
    app.put('/uploads/:user/:token', ok)
    app.post('/metrics', ok)
    app.post('/health-bridge/v1/pairing/redeem', ok)
    app.get('/health-bridge/v1/capabilities', ok)
    app.get('/public/:username/feed/:postId/chart.png', ok)
    app.get('/v1/statuses/:id/context', ok)
    app.post('/v1/statuses', ok)
    app.delete('/v1/statuses/:id', ok)
    return supertest(app)
  }

  const repeat = async (times: number, send: () => Promise<supertest.Response>) => {
    for (let i = 0; i < times; i++) expect((await send()).status).toBe(200)
  }

  test('a comment server that used up its reads can still publish, up to its own limit', async () => {
    const http = setup()
    const read = () => http.get('/v1/statuses/alice.1/context').set('X-Client-IP', CLIENT)
    await repeat(RATE_LIMITS.public_reads.capacity, read)
    expect((await read()).status).toBe(429)
    const publish = () => http.post('/v1/statuses').set('X-Client-IP', CLIENT)
    await repeat(RATE_LIMITS.app_requests.capacity, publish)
    expect((await publish()).status).toBe(429)
    expect((await http.delete('/v1/statuses/alice.1').set('X-Client-IP', CLIENT)).status).toBe(429)
  })

  test('signups per client IP answer 429 with Retry-After and the error shape', async () => {
    const http = setup()
    const signup = (ip: string) => http.post('/signup').set('X-Client-IP', ip)
    await repeat(RATE_LIMITS.signups.capacity, () => signup(CLIENT))

    const refused = await signup(CLIENT)
    expect(refused.status).toBe(429)
    expect(refused.headers['retry-after']).toBe('600')
    expect(refused.body).toEqual({ error: 'Too many requests. Try again in 600 seconds.', success: false })

    expect((await signup('198.51.100.9')).status).toBe(200)
  })

  test.each(['/v1/apps', '/oauth/token', '/oauth/revoke'])(
    '%s shares the sign-in limit per client IP',
    async (path) => {
      const app = express()
      mountRateLimits(
        app,
        createRateLimits({
          accountOf: () => undefined,
          clientIp: (req) => req.get('x-client-ip'),
          now: () => 0,
          uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, () => 0),
        }),
      )
      app.post(['/token', path], (_req, res) => void res.json({ success: true }))
      const post = (to: string) => supertest(app).post(to).set('X-Client-IP', CLIENT)
      await repeat(RATE_LIMITS.auth_requests.capacity, () => post('/token'))
      expect((await post(path)).status).toBe(429)
    },
  )

  test('registering an OAuth client or an app has a limit of its own per client IP, shared by the two', async () => {
    const http = setup()
    const post = (path: string, ip = CLIENT) => http.post(path).set('X-Client-IP', ip)
    await repeat(RATE_LIMITS.oauth_registrations.capacity / 2, () => post('/register'))
    await repeat(RATE_LIMITS.oauth_registrations.capacity / 2, () => post('/v1/apps'))

    for (const path of ['/register', '/v1/apps']) {
      const refused = await post(path)
      expect(refused.status).toBe(429)
      expect(refused.headers['retry-after']).toBe('60')
    }
    expect((await post('/token')).status).toBe(200)
    expect((await post('/register', '198.51.100.9')).status).toBe(200)
  })

  test('icons have their own limit per client IP, which other methods do not draw on', async () => {
    const http = setup()
    const { capacity } = RATE_LIMITS.public_icons
    const icon = () => http.get('/icons/alice/i1').set('X-Client-IP', CLIENT)
    await repeat(5, () => http.delete('/icons/alice/i1').set('X-Client-IP', CLIENT))
    await repeat(capacity, icon)
    expect((await icon()).status).toBe(429)
    expect((await http.delete('/icons/alice/i1').set('X-Client-IP', CLIENT)).status).toBe(200)
    expect((await http.post('/icons').set('X-Client-IP', CLIENT)).status).toBe(200)
    expect((await http.get('/challenge-data/alice/t').set('X-Client-IP', CLIENT)).status).toBe(200)
  })

  test('challenge data shares the public read limit', async () => {
    const http = setup()
    const data = () => http.get('/challenge-data/alice/token').set('X-Client-IP', CLIENT)
    await repeat(RATE_LIMITS.public_reads.capacity, data)
    expect((await data()).status).toBe(429)
    expect((await http.get('/public/alice/feed/p1/chart.png').set('X-Client-IP', CLIENT)).status).toBe(429)
  })

  test('public render endpoints are limited per client IP', async () => {
    const http = setup()
    const chart = () => http.get('/public/alice/feed/p1/chart.png').set('X-Client-IP', CLIENT)
    await repeat(RATE_LIMITS.public_reads.capacity, chart)
    expect((await chart()).status).toBe(429)
  })

  test('uploads are limited per account, whatever the IP', async () => {
    const http = setup()
    const upload = (account: string) => http.post('/feed/images').set('Authorization', `Bearer ${account}`)
    await repeat(RATE_LIMITS.uploads.capacity, () => upload('alice'))
    expect((await upload('alice')).status).toBe(429)
    expect((await upload('bob')).status).toBe(200)
  })

  test('minting an upload URL draws on the account upload budget', async () => {
    const http = setup()
    const mint = () => http.post('/uploads').set('Authorization', 'Bearer alice')
    await repeat(RATE_LIMITS.uploads.capacity, mint)
    expect((await mint()).status).toBe(429)
  })

  test('icon uploads draw on the account upload budget', async () => {
    const http = setup()
    const upload = () => http.post('/icons').set('Authorization', 'Bearer alice')
    await repeat(RATE_LIMITS.uploads.capacity, upload)
    expect((await upload()).status).toBe(429)
  })

  test('uploads to an upload URL are limited per client IP', async () => {
    const http = setup()
    const upload = () => http.put('/uploads/alice/token').set('X-Client-IP', CLIENT)
    await repeat(RATE_LIMITS.public_reads.capacity, upload)
    expect((await upload()).status).toBe(429)
  })

  test('Health Bridge redeems per client IP answer 429 in the app protocol shape', async () => {
    const http = setup()
    const redeem = (ip: string) => http.post('/health-bridge/v1/pairing/redeem').set('X-Client-IP', ip)
    await repeat(RATE_LIMITS.health_bridge_redeems.capacity, () => redeem(CLIENT))

    const refused = await redeem(CLIENT)
    expect(refused.status).toBe(429)
    expect(refused.headers['retry-after']).toBe('12')
    expect(refused.body).toEqual({ error: 'pairing_rate_limited' })

    expect((await redeem('198.51.100.9')).status).toBe(200)
  })

  test('other Health Bridge protocol routes are not limited', async () => {
    const http = setup()
    await repeat(RATE_LIMITS.health_bridge_redeems.capacity + 5, () =>
      http.get('/health-bridge/v1/capabilities').set('X-Client-IP', CLIENT),
    )
  })

  test('without a client IP the per-IP limits stand aside', async () => {
    const http = setup()
    await repeat(RATE_LIMITS.signups.capacity + 1, () => http.post('/signup'))
  })

  test('authenticated API traffic other than uploads is not limited', async () => {
    const http = setup()
    await repeat(RATE_LIMITS.uploads.capacity + 10, () =>
      http.post('/metrics').set('Authorization', 'Bearer alice').set('X-Client-IP', CLIENT),
    )
  })
})

describe('failedLogins.begin', () => {
  const setup = (ip: string | undefined = CLIENT) => {
    let now = 0
    const { failedLogins } = createRateLimits({
      accountOf: () => undefined,
      clientIp: () => ip,
      now: () => now,
      uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, () => now),
    })
    const begin = (username = 'alice') => failedLogins.begin({} as Request, username)
    const fail = (times: number, username = 'alice') => {
      for (let i = 0; i < times; i++) expect(begin(username).allowed).toBe(true)
    }
    return { advance: (ms: number) => void (now += ms), begin, fail }
  }
  const free = RATE_LIMITS.failed_logins_by_username.free_failures

  test('books the attempt at once, so a guess sent alongside an unfinished one past the free failures waits', () => {
    const { begin, fail } = setup()
    fail(free)
    const first = begin()
    expect(first.allowed).toBe(true)
    expect(begin()).toEqual({ allowed: false, retry_after_seconds: 1 })
  })

  test('an inconclusive attempt is taken back', () => {
    const { begin, fail } = setup()
    fail(free)
    const attempt = begin()
    if (!attempt.allowed) throw new Error('expected an allowed attempt')
    attempt.inconclusive()
    expect(begin().allowed).toBe(true)
  })

  test('a success clears the username and takes back its own booking from the IP', () => {
    const { begin, fail } = setup()
    fail(free)
    const attempt = begin()
    if (!attempt.allowed) throw new Error('expected an allowed attempt')
    attempt.succeeded()
    fail(free)
    expect(begin('bob').allowed).toBe(true)
  })

  test('the username is matched without case or surrounding spaces', () => {
    const { begin, fail } = setup(undefined)
    fail(free + 1, 'alice')
    expect(begin(' Alice ').allowed).toBe(false)
  })

  test('failures from one IP slow every username it tries, once past its own free failures', () => {
    const { begin } = setup()
    for (let i = 0; i <= RATE_LIMITS.failed_logins_by_ip.free_failures; i++) {
      expect(begin(`user${i}`).allowed).toBe(true)
    }
    expect(begin('someone_else').allowed).toBe(false)
  })
})

describe('limitBy with an asynchronous key', () => {
  const setup = (keyOf: (req: Request) => Promise<string | undefined>) => {
    const app = express()
    app.post(
      '/',
      limitBy(
        createTokenBucketLimiter(RATE_LIMITS.uploads, () => 0),
        keyOf,
      ),
      (_req, res) => {
        res.json({ success: true })
      },
    )
    app.use((err: Error, _req: Request, res: express.Response, _next: express.NextFunction) => {
      const status = isHttpError(err) ? err.status : 500
      res.status(status).json(errorResponseBody(err, status))
    })
    return supertest(app)
  }

  test('limits by the key it resolves to, and lets an undefined key through', async () => {
    const http = setup(async (req) => req.get('x-account'))
    for (let i = 0; i < RATE_LIMITS.uploads.capacity; i++) {
      expect((await http.post('/').set('X-Account', 'alice')).status).toBe(200)
    }
    expect((await http.post('/').set('X-Account', 'alice')).status).toBe(429)
    expect((await http.post('/')).status).toBe(200)
  })

  test('a failing key answers 503, as the auth middleware does, without the cause', async () => {
    const http = setup(async () => {
      throw new Error('connect ECONNREFUSED central-db:5432')
    })
    const res = await http.post('/')
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ error: 'Service unavailable', success: false })
  })
})

describe('bearerAccount', () => {
  const request = (authorization?: string) =>
    ({
      baseUrl: '',
      headers: authorization === undefined ? {} : { authorization },
      method: 'POST',
      path: '/uploads',
    }) as Request
  const setup = (seeds: ApiTokenSeed[]) => {
    const { apiTokenAuth, calls } = createTestApiTokenAuth(seeds)
    const auth = createAuth('test-secret-key-32-bytes-long!!!')
    return { accountOf: bearerAccount(createBearerUser({ apiTokens: apiTokenAuth, auth })), auth, calls }
  }

  test('answers the user the bearer token names, recording no use of it', async () => {
    const { accountOf, auth, calls } = setup([{ token: 'aur_pat_x', username: 'alice' }])
    expect(await accountOf(request('Bearer aur_pat_x'))).toBe('alice')
    expect(await accountOf(request(`Bearer ${auth.createToken('bob')}`))).toBe('bob')
    expect(calls.recorded).toEqual([])
  })

  test('answers undefined without a header, without asking, and for an unknown token', async () => {
    const { accountOf, calls } = setup([])
    expect(await accountOf(request())).toBeUndefined()
    expect(calls.find).toBe(0)
    expect(await accountOf(request('Bearer aur_pat_nope'))).toBeUndefined()
    expect(calls.find).toBe(1)
    expect(await accountOf(request('Bearer nope'))).toBeUndefined()
  })

  test("a token that will be refused draws nothing from its owner's upload budget", async () => {
    const { apiTokenAuth } = createTestApiTokenAuth([
      ...sourceTokenScopes.map((scope) => ({
        scopes: [scope],
        token: `aur_pat_${scope}`,
        username: 'alice',
      })),
      { expires_at: new Date(0), token: 'aur_pat_expired', username: 'alice' },
      { token: 'aur_pat_full', username: 'alice' },
    ])
    const bearerAuth = createBearerUser({
      apiTokens: apiTokenAuth,
      auth: createAuth('test-secret-key-32-bytes-long!!!'),
    })
    const app = express()
    mountRateLimits(
      app,
      createRateLimits({
        accountOf: bearerAccount(bearerAuth),
        clientIp: () => undefined,
        now: () => 0,
        uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, () => 0),
      }),
    )
    app.post('/uploads', (_req, res) => {
      res.json({ success: true })
    })
    const upload = async (token: string) =>
      (await supertest(app).post('/uploads').set('Authorization', `Bearer ${token}`)).status

    for (let i = 0; i <= RATE_LIMITS.uploads.capacity; i++) {
      for (const scope of sourceTokenScopes) expect(await upload(`aur_pat_${scope}`)).toBe(200)
      expect(await upload('aur_pat_expired')).toBe(200)
    }
    for (let i = 0; i < RATE_LIMITS.uploads.capacity; i++) expect(await upload('aur_pat_full')).toBe(200)
    expect(await upload('aur_pat_full')).toBe(429)
  })

  test.each([
    ['/profile/avatar', 'write:settings'],
    ['/challenges/c1/banner', 'write:social'],
    ['/feed/images', 'write:social'],
    ['/notes/n1/attachments', 'write:journal'],
    ['/uploads', 'account'],
    ['/icons', 'write:settings'],
  ])(
    "a token limited to what POST %s asks for draws on its owner's upload budget there",
    async (path, scope) => {
      const { accountOf } = setup([{ scopes: [scope], token: 'aur_pat_limited', username: 'alice' }])
      const app = express()
      mountRateLimits(
        app,
        createRateLimits({
          accountOf,
          clientIp: () => undefined,
          now: () => 0,
          uploadLimiter: createTokenBucketLimiter(RATE_LIMITS.uploads, () => 0),
        }),
      )
      app.post(path, (_req, res) => {
        res.json({ success: true })
      })
      const upload = async () =>
        (await supertest(app).post(path).set('Authorization', 'Bearer aur_pat_limited')).status

      for (let i = 0; i < RATE_LIMITS.uploads.capacity; i++) expect(await upload()).toBe(200)
      expect(await upload()).toBe(429)
    },
  )
})
