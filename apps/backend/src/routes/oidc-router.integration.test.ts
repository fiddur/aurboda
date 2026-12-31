import express from 'express'
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import supertest from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type { AccountSignupInput, AccountSignupResult } from '../services/account-signup.ts'
import type { AnyMiddleware } from '../typed-router.ts'

import { registerAuthRoutes } from '../api/auth-routes.ts'
import {
  ALTER_OIDC_CODES_COLUMNS,
  ALTER_OIDC_FLOWS_COLUMNS,
  ALTER_OIDC_PROVIDERS_COLUMNS,
  createOidcApi,
  CREATE_OIDC_CODES_TABLE,
  CREATE_OIDC_FLOWS_TABLE,
  CREATE_OIDC_LINKS_TABLE,
  CREATE_OIDC_PROVIDERS_TABLE,
} from '../services/central-oidc.ts'
import {
  ALTER_USER_ACCOUNTS_LOGIN_COLUMNS,
  ALTER_USER_ACCOUNTS_PLAN_COLUMNS,
  ALTER_USER_ACCOUNTS_PROFILE_COLUMNS,
  createUserAccountsApi,
  CREATE_USER_ACCOUNTS_TABLE,
} from '../services/central-user-accounts.ts'
import { createGuardedFetch } from '../services/guarded-fetch.ts'
import { createLoginMethodCounter } from '../services/login-methods.ts'
import { createLoginNext } from '../services/login-next.ts'
import { createDiscoveryCache, createOidcClient } from '../services/oidc-client.ts'
import { createOidcDiscovery, WEBFINGER_ISSUER_REL } from '../services/oidc-discovery.ts'
import { createOidcService } from '../services/oidc.ts'
import { createConfirmationWays } from '../services/session-confirmations.ts'
import { createWaysIn } from '../services/ways-in.ts'
import { createTestConfirmations } from '../test/confirmations.ts'
import { getTestDbClient, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { createOidcRouter } from './oidc-router.ts'

const CONTAINER_TIMEOUT = 120_000
const WEB = 'https://web.aurboda.test'
const REDIRECT = 'https://aurboda.test/api/auth/oidc/callback'
const CLIENT_ID = 'aurboda-client'
const CLIENT_SECRET = 'aurboda-secret'

const base64url = (value: Buffer | string) => Buffer.from(value).toString('base64url')

/** The path of the second issuer on the fake server, which Aurboda registers with by itself. */
const DYNAMIC_PATH = '/dyn'

/**
 * A tiny OpenID provider: discovery, JWKS, and a token endpoint that signs an RS256 ID token. Under
 * `/dyn` a second issuer on the same server also answers WebFinger and dynamic client registration.
 */
const startFakeIssuer = async () => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const jwk = { ...publicKey.export({ format: 'jwk' }), alg: 'RS256', kid: 'k1', use: 'sig' }
  const grants = new Map<string, { nonce: string; challenge: string; sub: string; email: string }>()
  const registered = new Map<string, string>()
  const webfingerResources: string[] = []
  let nextIdentity = { email: 'ada.lovelace@example.com', sub: 'user-1' }
  let issuer = ''
  const dynamicIssuer = () => `${issuer}${DYNAMIC_PATH}`

  const idToken = (claims: Record<string, unknown>) => {
    const header = base64url(JSON.stringify({ alg: 'RS256', kid: 'k1', typ: 'JWT' }))
    const payload = base64url(JSON.stringify(claims))
    const signature = sign('sha256', Buffer.from(`${header}.${payload}`), privateKey)
    return `${header}.${payload}.${base64url(signature)}`
  }

  const readBody = (req: IncomingMessage, done: (body: string) => void) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => done(body))
  }

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', issuer)
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (url.pathname === '/.well-known/webfinger') {
      const resource = url.searchParams.get('resource') ?? ''
      webfingerResources.push(resource)
      if (resource.endsWith('@elsewhere.test')) return json(404, {})
      return json(200, { links: [{ href: dynamicIssuer(), rel: WEBFINGER_ISSUER_REL }] })
    }
    if (url.pathname === `${DYNAMIC_PATH}/.well-known/openid-configuration`) {
      return json(200, {
        authorization_endpoint: `${dynamicIssuer()}/authorize`,
        id_token_signing_alg_values_supported: ['RS256'],
        issuer: dynamicIssuer(),
        jwks_uri: `${issuer}/jwks`,
        registration_endpoint: `${dynamicIssuer()}/register`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        token_endpoint: `${dynamicIssuer()}/token`,
      })
    }
    if (url.pathname === `${DYNAMIC_PATH}/register` && req.method === 'POST') {
      readBody(req, (body) => {
        const asked = JSON.parse(body) as Record<string, unknown>
        const clientId = `dyn-client-${registered.size + 1}`
        const clientSecret = randomUUID()
        registered.set(clientId, clientSecret)
        json(201, { ...asked, client_id: clientId, client_secret: clientSecret, client_secret_expires_at: 0 })
      })
      return
    }
    if (url.pathname === `${DYNAMIC_PATH}/token` && req.method === 'POST') {
      readBody(req, (body) => {
        const form = new URLSearchParams(body)
        const [clientId, clientSecret] = Buffer.from(
          (req.headers.authorization ?? '').replace(/^Basic /, ''),
          'base64',
        )
          .toString()
          .split(':')
          .map(decodeURIComponent)
        const grant = grants.get(form.get('code') ?? '')
        const challenge = createHash('sha256')
          .update(form.get('code_verifier') ?? '')
          .digest('base64url')
        if (!clientId || registered.get(clientId) !== clientSecret) {
          return json(401, { error: 'invalid_client' })
        }
        if (!grant || grant.challenge !== challenge || form.get('redirect_uri') !== REDIRECT) {
          return json(400, { error: 'invalid_grant' })
        }
        grants.delete(form.get('code')!)
        const now = Math.floor(Date.now() / 1000)
        json(200, {
          access_token: 'at',
          id_token: idToken({
            aud: clientId,
            email: grant.email,
            email_verified: true,
            exp: now + 300,
            iat: now,
            iss: dynamicIssuer(),
            nonce: grant.nonce,
            sub: grant.sub,
          }),
          token_type: 'Bearer',
        })
      })
      return
    }
    if (url.pathname === '/.well-known/openid-configuration') {
      return json(200, {
        authorization_endpoint: `${issuer}/authorize`,
        id_token_signing_alg_values_supported: ['RS256'],
        issuer,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        token_endpoint: `${issuer}/token`,
      })
    }
    if (url.pathname === '/jwks') return json(200, { keys: [jwk] })
    if (url.pathname === '/token' && req.method === 'POST') {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        const form = new URLSearchParams(body)
        const grant = grants.get(form.get('code') ?? '')
        const verifier = form.get('code_verifier') ?? ''
        const challenge = createHash('sha256').update(verifier).digest('base64url')
        if (
          !grant ||
          grant.challenge !== challenge ||
          form.get('client_id') !== CLIENT_ID ||
          form.get('client_secret') !== CLIENT_SECRET ||
          form.get('redirect_uri') !== REDIRECT
        ) {
          return json(400, { error: 'invalid_grant' })
        }
        grants.delete(form.get('code')!)
        const now = Math.floor(Date.now() / 1000)
        json(200, {
          access_token: 'at',
          id_token: idToken({
            aud: CLIENT_ID,
            email: grant.email,
            email_verified: true,
            exp: now + 300,
            iat: now,
            iss: issuer,
            name: 'Ada Lovelace',
            nonce: grant.nonce,
            sub: grant.sub,
          }),
          token_type: 'Bearer',
        })
      })
      return
    }
    json(404, {})
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  issuer = `http://127.0.0.1:${address.port}`

  /** What the user's browser does at the provider: approve, and get sent back with a code. */
  const authorize = (authorizationUrl: string): URLSearchParams => {
    const url = new URL(authorizationUrl)
    expect(url.origin).toBe(issuer)
    const from = url.pathname.startsWith(DYNAMIC_PATH) ? dynamicIssuer() : issuer
    expect(url.searchParams.get('code_challenge_method')).toBe('S256')
    expect(url.searchParams.get('redirect_uri')).toBe(REDIRECT)
    const code = randomUUID()
    grants.set(code, {
      challenge: url.searchParams.get('code_challenge')!,
      nonce: url.searchParams.get('nonce')!,
      ...nextIdentity,
    })
    return new URLSearchParams({ code, iss: from, state: url.searchParams.get('state')! })
  }

  return {
    authorize,
    get dynamicIssuer() {
      return dynamicIssuer()
    },
    registered,
    webfingerResources,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
    get issuer() {
      return issuer
    },
    setIdentity: (identity: { email: string; sub: string }) => {
      nextIdentity = identity
    },
  }
}

describe('OIDC sign-in end to end, against a fake issuer', () => {
  let fakeIssuer: Awaited<ReturnType<typeof startFakeIssuer>>
  const createAccount = vi.fn(
    async (input: AccountSignupInput): Promise<AccountSignupResult> => ({
      is_admin: false,
      ok: true,
      token: `session-${input.username}`,
      username: input.username,
    }),
  )

  const startEmailVerification = vi.fn()
  let dynamicEnabled = true

  const none = <T>() => ({}) as T

  const buildApp = () => {
    const getClient = async () => getTestDbClient()
    const oidcStore = createOidcApi(getClient, async (fn) => fn(getTestDbClient()))
    const accounts = createUserAccountsApi(getClient)
    const store = {
      ...oidcStore,
      ...accounts,
      getSignupMode: async () => 'open' as const,
      isAdmin: async () => false,
    }
    const guardedFetch = createGuardedFetch({ allowInsecure: true })
    const oidcClient = createOidcClient({
      allowHttp: true,
      allowHttpDynamic: true,
      guardedFetch,
      redirectUri: REDIRECT,
      webHost: WEB,
    })
    const allow = { take: () => ({ allowed: true as const }) }
    const discovery = createOidcDiscovery({
      allowInsecure: true,
      enabled: async () => dynamicEnabled,
      fetch: guardedFetch,
      limiters: { perClient: allow, perDomain: allow },
      log: { warn: vi.fn() },
      originForDomain: () => fakeIssuer.issuer,
      register: oidcClient.register,
      store,
    })
    const confirmations = createTestConfirmations({
      auth: { createToken: (username) => `session-${username}` },
    })
    const service = createOidcService({
      audit: async () => {},
      auditAdmins: async () => {},
      createAccount: async (input) => {
        const result = await createAccount(input)
        if (result.ok) {
          await accounts.ensureUserAccount(input.username, { createdAt: new Date(), preExisting: false })
        }
        return result
      },
      createSessionToken: (username, issuedAt) => confirmations.signIn(username, { issuedAt }),
      discardAccount: async (username) => {
        await accounts.deleteUserAccount(username)
      },
      discover: createDiscoveryCache(oidcClient),
      dynamicEnabled: async () => dynamicEnabled,
      ensureRegistered: discovery.ensureRegistered,
      invitationAuth: { validateInvitationToken: async () => ({ valid: true }) } as never,
      log: { error: vi.fn(), warn: vi.fn() },
      loginMethods: createLoginMethodCounter({
        countEnabledOidcLinks: oidcStore.countEnabledOidcLinks,
        countPasskeys: async () => 0,
        getPasswordLogin: accounts.getPasswordLogin,
      }),
      notifyAdminsOfSignup: () => {},
      notifyAdminsOfUnfinishedSignup: () => {},
      redirectUri: REDIRECT,
      startEmailVerification,
      store,
      usernameTaken: async () => false,
      vouchesFor: discovery.vouchesFor,
      wayInChanged: async () => {},
      webHost: WEB,
    })
    const authMiddleware: AnyMiddleware = (req, _res, next) => {
      req.user = req.headers.authorization?.replace('Bearer session-', '')
      next()
    }
    const app = express()
    app.use(express.json())
    registerAuthRoutes({
      ...none<Parameters<typeof registerAuthRoutes>[0]>(),
      authMiddleware,
      centralDb: none(),
      confirmationWays: createConfirmationWays({
        countPasskeys: async () => 0,
        emailConfigured: async () => false,
        isValidUsername: () => true,
        passwordSignIn: async () => true,
        store,
      }),
      confirmations,
      httpd: app,
    })
    app.use(
      createOidcRouter(authMiddleware, service, {
        clientIp: () => undefined,
        discovery,
        loginNext: createLoginNext({
          anyPasswordOnly: async () => true,
          discovery,
          passwordSignIn: async () => true,
          store,
        }),
        waysIn: createWaysIn({ auth: { getUsernameFromToken: (token) => token.replace('session-', '') } }),
      }),
    )
    return app
  }

  beforeAll(async () => {
    await startTestDb()
    const client = getTestDbClient()
    for (const stmt of [
      CREATE_OIDC_PROVIDERS_TABLE,
      ...ALTER_OIDC_PROVIDERS_COLUMNS,
      CREATE_OIDC_LINKS_TABLE,
      CREATE_OIDC_FLOWS_TABLE,
      ...ALTER_OIDC_FLOWS_COLUMNS,
      CREATE_OIDC_CODES_TABLE,
      ...ALTER_OIDC_CODES_COLUMNS,
      CREATE_USER_ACCOUNTS_TABLE,
      ...ALTER_USER_ACCOUNTS_PLAN_COLUMNS,
      ...ALTER_USER_ACCOUNTS_PROFILE_COLUMNS,
      ...ALTER_USER_ACCOUNTS_LOGIN_COLUMNS,
    ]) {
      await client.query(stmt)
    }
    fakeIssuer = await startFakeIssuer()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await fakeIssuer?.close()
    await stopTestDb()
  })

  beforeEach(async () => {
    dynamicEnabled = true
    startEmailVerification.mockClear()
    const client = getTestDbClient()
    await client.query('TRUNCATE TABLE oidc_codes, oidc_flows, oidc_links, oidc_providers, user_accounts')
    await createOidcApi(
      async () => client,
      async (fn) => fn(client),
    ).insertOidcProvider({
      allow_signup: true,
      allowed_email_domains: ['example.com'],
      client_id: CLIENT_ID,
      client_secret: CLIENT_SECRET,
      display_name: 'Fake',
      enabled: true,
      id: 'fake',
      issuer: fakeIssuer.issuer,
      preset: null,
    })
  })

  const OTHER_VERIFIER = 'x'.repeat(43)

  const signIn = async (app: express.Express, start: string, token?: string) => {
    const request = supertest(app).post(start).send({})
    const started = await (token ? request.set('Authorization', `Bearer ${token}`) : request)
    expect(started.status).toBe(200)
    const verifier = started.body.verifier as string
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/)
    const callback = await supertest(app).get(
      `/auth/oidc/callback?${fakeIssuer.authorize(started.body.authorization_url)}`,
    )
    expect(callback.status).toBe(302)
    const location = callback.headers.location as string
    const hash = new URL(location).hash
    const code = hash.startsWith('#code=') ? decodeURIComponent(hash.slice('#code='.length)) : ''
    return { code, location, verifier }
  }

  test(
    'start → callback → signup, then start → callback → exchange, each with the verifier of its start',
    async () => {
      const app = buildApp()
      expect((await supertest(app).get('/auth/oidc/providers')).body).toEqual({
        providers: [{ allow_signup: true, display_name: 'Fake', id: 'fake', preset: null }],
      })

      const toSignup = await signIn(app, '/auth/oidc/fake/start')
      expect(toSignup.location).toMatch(new RegExp(`^${WEB}/signup/oidc#code=`))

      const info = await supertest(app).get('/auth/oidc/signup-info').query({ code: toSignup.code })
      expect(info.body).toEqual({
        display_name: 'Ada Lovelace',
        email: 'ada.lovelace@example.com',
        provider_display_name: 'Fake',
        success: true,
        suggested_username: 'ada_lovelace',
      })

      createAccount.mockResolvedValueOnce({
        error: 'Signups are temporarily limited. Try again in 120 seconds.',
        ok: false,
        retry_after_seconds: 120,
        status: 429,
      })
      const limited = await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: toSignup.code, username: 'ada', verifier: toSignup.verifier })
      expect(limited.status).toBe(429)
      expect(limited.headers['retry-after']).toBe('120')
      expect(limited.body).toEqual({
        error: 'Signups are temporarily limited. Try again in 120 seconds.',
        success: false,
      })

      const signup = await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: toSignup.code, username: 'ada', verifier: toSignup.verifier })
      expect(signup.body).toEqual({ is_admin: false, success: true, token: 'session-ada', username: 'ada' })
      expect(createAccount).toHaveBeenCalledWith(expect.objectContaining({ username: 'ada' }))

      const links = await supertest(app).get('/account/oidc/links').set('Authorization', 'Bearer session-ada')
      expect(links.body).toMatchObject({
        links: [{ email: 'ada.lovelace@example.com', provider_display_name: 'Fake', provider_id: 'fake' }],
        login_methods: 1,
        success: true,
      })
      const unlink = await supertest(app)
        .delete(`/account/oidc/links/${links.body.links[0].id}`)
        .set('Authorization', 'Bearer session-ada')
      expect(unlink.status).toBe(409)

      const toLogin = await signIn(app, '/auth/oidc/fake/start')
      expect(toLogin.location).toMatch(new RegExp(`^${WEB}/login/oidc#code=`))
      const exchange = { code: toLogin.code, verifier: toLogin.verifier }
      const exchanged = await supertest(app).post('/auth/oidc/exchange').send(exchange)
      expect(exchanged.body).toEqual({
        is_admin: false,
        success: true,
        token: 'session-ada',
        username: 'ada',
      })
      expect((await supertest(app).post('/auth/oidc/exchange').send(exchange)).status).toBe(400)
    },
    CONTAINER_TIMEOUT,
  )

  test(
    'a callback URL replayed into a browser without the verifier neither signs up nor signs in',
    async () => {
      const app = buildApp()
      const toSignup = await signIn(app, '/auth/oidc/fake/start')
      const noVerifier = await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: toSignup.code, username: 'victim' })
      expect(noVerifier.status).toBe(400)
      const otherVerifier = await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: toSignup.code, username: 'victim', verifier: OTHER_VERIFIER })
      expect(otherVerifier.status).toBe(400)
      expect(createAccount).not.toHaveBeenCalledWith(expect.objectContaining({ username: 'victim' }))
      const spent = await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: toSignup.code, username: 'victim', verifier: toSignup.verifier })
      expect(spent.status).toBe(400)

      const fresh = await signIn(app, '/auth/oidc/fake/start')
      await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: fresh.code, username: 'attacker', verifier: fresh.verifier })
        .expect(200)
      const toLogin = await signIn(app, '/auth/oidc/fake/start')
      expect(toLogin.location).toMatch(new RegExp(`^${WEB}/login/oidc#code=`))
      const replayed = await supertest(app)
        .post('/auth/oidc/exchange')
        .send({ code: toLogin.code, verifier: OTHER_VERIFIER })
      expect(replayed.status).toBe(400)
      expect(replayed.body.token).toBeUndefined()
    },
    CONTAINER_TIMEOUT,
  )

  test(
    'a link is completed by the signed-in account that started it, and the callback refuses a forged state',
    async () => {
      const app = buildApp()
      fakeIssuer.setIdentity({ email: 'bob@example.com', sub: 'user-2' })
      const toLink = await signIn(app, '/account/oidc/fake/link/start', 'session-bob')
      expect(toLink.location).toMatch(new RegExp(`^${WEB}/settings/oidc-link#code=`))
      const listLinks = async () =>
        (await supertest(app).get('/account/oidc/links').set('Authorization', 'Bearer session-bob')).body
          .links
      expect(await listLinks()).toHaveLength(0)

      const completed = await supertest(app)
        .post('/account/oidc/link/complete')
        .set('Authorization', 'Bearer session-bob')
        .send({ code: toLink.code, verifier: toLink.verifier })
      expect(completed.body).toEqual({ success: true })
      expect(await listLinks()).toHaveLength(1)

      const forged = await supertest(app).get('/auth/oidc/callback?code=x&state=forged')
      expect(forged.status).toBe(302)
      expect(forged.headers.location).toBe(`${WEB}/login?oidc_error=expired`)
    },
    CONTAINER_TIMEOUT,
  )

  test(
    'the app: a linked identity comes back to the custom scheme with a code the verifier trades for a session',
    async () => {
      const app = buildApp()
      fakeIssuer.setIdentity({ email: 'ada.lovelace@example.com', sub: 'user-1' })
      const toSignup = await signIn(app, '/auth/oidc/fake/start')
      await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: toSignup.code, username: 'ada', verifier: toSignup.verifier })
        .expect(200)

      const appSignIn = async () => {
        const started = await supertest(app).post('/auth/oidc/fake/start').send({ client: 'app' })
        expect(started.status).toBe(200)
        const callback = await supertest(app).get(
          `/auth/oidc/callback?${fakeIssuer.authorize(started.body.authorization_url)}`,
        )
        expect(callback.status).toBe(302)
        const location = callback.headers.location as string
        return { location, params: new URL(location).searchParams, verifier: started.body.verifier as string }
      }

      const signedIn = await appSignIn()
      expect(signedIn.location).toMatch(/^net\.aurboda\.oidc:\/\/callback\?code=/)
      const exchanged = await supertest(app)
        .post('/auth/oidc/exchange')
        .send({ code: signedIn.params.get('code'), verifier: signedIn.verifier })
      expect(exchanged.body).toEqual({
        is_admin: false,
        success: true,
        token: 'session-ada',
        username: 'ada',
      })

      const intercepted = await appSignIn()
      const withoutVerifier = await supertest(app)
        .post('/auth/oidc/exchange')
        .send({ code: intercepted.params.get('code'), verifier: OTHER_VERIFIER })
      expect(withoutVerifier.status).toBe(400)

      fakeIssuer.setIdentity({ email: 'new@example.com', sub: 'user-9' })
      const unlinked = await appSignIn()
      expect(unlinked.location).toMatch(/^net\.aurboda\.oidc:\/\/callback\?signup_code=/)
      const signupCode = unlinked.params.get('signup_code')
      const info = await supertest(app).get('/auth/oidc/signup-info').query({ code: signupCode })
      expect(info.body).toMatchObject({ email: 'new@example.com', success: true, suggested_username: 'new' })
      const appSignup = await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: signupCode, username: 'newcomer', verifier: unlinked.verifier })
      expect(appSignup.body).toMatchObject({ success: true, token: 'session-newcomer', username: 'newcomer' })

      fakeIssuer.setIdentity({ email: 'eve@example.org', sub: 'user-10' })
      expect((await appSignIn()).location).toBe('net.aurboda.oidc://callback?error=domain_not_allowed')
    },
    CONTAINER_TIMEOUT,
  )

  test(
    'confirming: a linked identity comes back to the confirm page and its new session is confirmed; one that is not linked creates nothing',
    async () => {
      const app = buildApp()
      const oidcStore = createOidcApi(
        async () => getTestDbClient(),
        async (fn) => fn(getTestDbClient()),
      )
      await createUserAccountsApi(async () => getTestDbClient()).ensureUserAccount('ada', {
        createdAt: new Date(),
        preExisting: false,
      })
      await oidcStore.insertOidcLink({
        email: 'ada@example.com',
        issuer: fakeIssuer.issuer,
        provider_id: 'fake',
        subject: 'user-1',
        username: 'ada',
      })
      const confirmation = async () =>
        (await supertest(app).get('/auth/confirmation').set('Authorization', 'Bearer session-ada')).body
      const before = await confirmation()
      expect(before).toMatchObject({
        confirmed_until: null,
        providers: [{ display_name: 'Fake', id: 'fake', login_hint: 'ada@example.com' }],
      })

      const confirmWith = async (body: object) => {
        const started = await supertest(app)
          .post('/auth/oidc/fake/start')
          .send({ confirm: true, login_hint: before.providers[0].login_hint, ...body })
        expect(started.status).toBe(200)
        const asked = new URL(started.body.authorization_url).searchParams
        expect(asked.get('max_age')).toBe('60')
        expect(asked.get('login_hint')).toBe('ada@example.com')
        const callback = await supertest(app).get(
          `/auth/oidc/callback?${fakeIssuer.authorize(started.body.authorization_url)}`,
        )
        return { location: callback.headers.location as string, verifier: started.body.verifier as string }
      }

      createAccount.mockClear()
      fakeIssuer.setIdentity({ email: 'other@example.com', sub: 'user-99' })
      expect((await confirmWith({})).location).toBe(`${WEB}/confirm/oidc?oidc_error=not_linked`)
      expect((await confirmWith({ client: 'app' })).location).toBe(
        'net.aurboda.oidc://callback?error=not_linked',
      )
      expect((await getTestDbClient().query('SELECT 1 FROM oidc_codes')).rowCount).toBe(0)
      expect((await confirmation()).confirmed_until).toBeNull()

      fakeIssuer.setIdentity({ email: 'ada@example.com', sub: 'user-1' })
      const { location, verifier } = await confirmWith({})
      expect(location).toMatch(new RegExp(`^${WEB}/confirm/oidc#code=`))
      const exchanged = await supertest(app)
        .post('/auth/oidc/exchange')
        .send({ code: decodeURIComponent(new URL(location).hash.slice('#code='.length)), verifier })
      expect(exchanged.body).toMatchObject({ success: true, username: 'ada' })
      expect(Date.parse((await confirmation()).confirmed_until)).toBeGreaterThan(Date.now())
      expect(createAccount).not.toHaveBeenCalled()
    },
    CONTAINER_TIMEOUT,
  )

  test(
    'the app: a link started with client app comes back with a link code the signed-in app completes',
    async () => {
      const app = buildApp()
      fakeIssuer.setIdentity({ email: 'bob@example.com', sub: 'user-2' })
      const started = await supertest(app)
        .post('/account/oidc/fake/link/start')
        .set('Authorization', 'Bearer session-bob')
        .send({ client: 'app' })
      expect(started.status).toBe(200)
      const callback = await supertest(app).get(
        `/auth/oidc/callback?${fakeIssuer.authorize(started.body.authorization_url)}`,
      )
      const location = callback.headers.location as string
      expect(location).toMatch(/^net\.aurboda\.oidc:\/\/callback\?link_code=/)

      const completed = await supertest(app)
        .post('/account/oidc/link/complete')
        .set('Authorization', 'Bearer session-bob')
        .send({ code: new URL(location).searchParams.get('link_code'), verifier: started.body.verifier })
      expect(completed.body).toEqual({ success: true })
      const links = await supertest(app).get('/account/oidc/links').set('Authorization', 'Bearer session-bob')
      expect(links.body.links).toHaveLength(1)

      const badClient = await supertest(app)
        .post('/account/oidc/fake/link/start')
        .set('Authorization', 'Bearer session-bob')
        .send({ client: 'web' })
      expect(badClient.status).toBe(400)
    },
    CONTAINER_TIMEOUT,
  )

  test(
    "another account cannot complete someone else's link flow",
    async () => {
      const app = buildApp()
      fakeIssuer.setIdentity({ email: 'victim@example.com', sub: 'user-3' })
      const toLink = await signIn(app, '/account/oidc/fake/link/start', 'session-mallory')
      const stolen = await supertest(app)
        .post('/account/oidc/link/complete')
        .set('Authorization', 'Bearer session-victim')
        .send({ code: toLink.code, verifier: toLink.verifier })
      expect(stolen.status).toBe(400)
      for (const user of ['victim', 'mallory']) {
        const links = await supertest(app)
          .get('/account/oidc/links')
          .set('Authorization', `Bearer session-${user}`)
        expect(links.body.links).toEqual([])
      }
    },
    CONTAINER_TIMEOUT,
  )

  test(
    'login/next: a username leads to its linked provider, an unknown one to the password, an email to its found provider',
    async () => {
      const app = buildApp()
      const toSignup = await signIn(app, '/auth/oidc/fake/start')
      await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: toSignup.code, username: 'ada', verifier: toSignup.verifier })
        .expect(200)

      const fake = { allow_signup: true, display_name: 'Fake', id: 'fake', preset: null }
      expect((await supertest(app).post('/auth/login/next').send({ identifier: 'ada' })).body).toEqual({
        providers: [fake],
        step: 'provider',
        success: true,
      })
      expect((await supertest(app).post('/auth/login/next').send({ identifier: 'nobody' })).body).toEqual({
        providers: [],
        step: 'password',
        success: true,
      })
      const byEmail = await supertest(app).post('/auth/login/next').send({ identifier: 'ada@example.org' })
      expect(byEmail.body).toMatchObject({
        login_hint: 'ada@example.org',
        providers: [{ allow_signup: true, preset: null }],
        step: 'provider',
        success: true,
      })
      expect(byEmail.body.providers[0].id).toMatch(/^dyn-/)

      dynamicEnabled = false
      expect(
        (await supertest(app).post('/auth/login/next').send({ identifier: 'ada@example.org' })).body,
      ).toEqual({ step: 'no_provider', success: true })
      expect((await supertest(app).post('/auth/login/next').send({ identifier: ' ' })).status).toBe(400)
    },
    CONTAINER_TIMEOUT,
  )

  test(
    'a new identity whose verified email an account has verified is refused with email_in_use',
    async () => {
      const app = buildApp()
      fakeIssuer.setIdentity({ email: 'ada.lovelace@example.com', sub: 'user-1' })
      const toSignup = await signIn(app, '/auth/oidc/fake/start')
      await supertest(app)
        .post('/auth/oidc/signup')
        .send({ code: toSignup.code, username: 'ada', verifier: toSignup.verifier })
        .expect(200)

      fakeIssuer.setIdentity({ email: 'Ada.Lovelace@example.com', sub: 'user-77' })
      const second = await signIn(app, '/auth/oidc/fake/start')
      expect(second.location).toBe(`${WEB}/login?oidc_error=email_in_use`)

      fakeIssuer.setIdentity({ email: 'ada.lovelace@example.com', sub: 'user-1' })
      expect((await signIn(app, '/auth/oidc/fake/start')).location).toMatch(
        new RegExp(`^${WEB}/login/oidc#code=`),
      )
    },
    CONTAINER_TIMEOUT,
  )

  describe('a provider found from the email (dynamic registration)', () => {
    const signInThrough = async (app: express.Express, providerId: string, email: string) => {
      const started = await supertest(app).post(`/auth/oidc/${providerId}/start`).send({ login_hint: email })
      expect(started.status).toBe(200)
      expect(new URL(started.body.authorization_url).searchParams.get('login_hint')).toBe(email)
      const callback = await supertest(app).get(
        `/auth/oidc/callback?${fakeIssuer.authorize(started.body.authorization_url)}`,
      )
      expect(callback.status).toBe(302)
      const location = callback.headers.location as string
      const hash = new URL(location).hash
      return {
        code: hash.startsWith('#code=') ? decodeURIComponent(hash.slice('#code='.length)) : '',
        location,
        verifier: started.body.verifier as string,
      }
    }

    test(
      'discover → start with login_hint → callback → signup, with the email verified for the discovered domain',
      async () => {
        const app = buildApp()
        fakeIssuer.setIdentity({ email: 'ada@example.org', sub: 'dyn-user-1' })
        const discovered = await supertest(app).post('/auth/oidc/discover').send({ email: 'ada@example.org' })
        expect(discovered.body).toMatchObject({
          found: true,
          provider: { allow_signup: true, preset: null },
          success: true,
        })
        const providerId = discovered.body.provider.id as string
        expect(providerId).toMatch(/^dyn-[0-9a-f]{24}$/)
        expect(fakeIssuer.webfingerResources).toContain('acct:ada@example.org')
        expect(fakeIssuer.registered.size).toBeGreaterThan(0)

        const again = await supertest(app).post('/auth/oidc/discover').send({ email: 'ada@example.org' })
        expect(again.body.provider.id).toBe(providerId)

        expect(
          (await supertest(app).get('/auth/oidc/providers')).body.providers.map((p: { id: string }) => p.id),
        ).toEqual(['fake'])

        const toSignup = await signInThrough(app, providerId, 'ada@example.org')
        expect(toSignup.location).toMatch(new RegExp(`^${WEB}/signup/oidc#code=`))
        const signup = await supertest(app)
          .post('/auth/oidc/signup')
          .send({ code: toSignup.code, username: 'dynada', verifier: toSignup.verifier })
        expect(signup.body).toMatchObject({ success: true, username: 'dynada' })
        const account = await createUserAccountsApi(async () => getTestDbClient()).getUserAccount('dynada')
        expect(account).toMatchObject({ email: 'ada@example.org' })
        expect(account?.email_verified_at).toBeInstanceOf(Date)
        expect(startEmailVerification).not.toHaveBeenCalled()

        const toLogin = await signInThrough(app, providerId, 'ada@example.org')
        expect(toLogin.location).toMatch(new RegExp(`^${WEB}/login/oidc#code=`))
      },
      CONTAINER_TIMEOUT,
    )

    test(
      'an email whose own discovery does not lead to the issuer is not taken as verified',
      async () => {
        const app = buildApp()
        const discovered = await supertest(app).post('/auth/oidc/discover').send({ email: 'bob@example.org' })
        const providerId = discovered.body.provider.id as string
        fakeIssuer.setIdentity({ email: 'victim@elsewhere.test', sub: 'dyn-user-2' })
        const toSignup = await signInThrough(app, providerId, 'bob@example.org')
        const signup = await supertest(app)
          .post('/auth/oidc/signup')
          .send({ code: toSignup.code, username: 'dynbob', verifier: toSignup.verifier })
        expect(signup.body).toMatchObject({ success: true })
        const account = await createUserAccountsApi(async () => getTestDbClient()).getUserAccount('dynbob')
        expect(account).toMatchObject({ email: 'victim@elsewhere.test', email_verified_at: null })
        expect(startEmailVerification).toHaveBeenCalledWith('dynbob')
      },
      CONTAINER_TIMEOUT,
    )

    test(
      'off: discover is 403, and an unlinked identity is not_linked',
      async () => {
        const app = buildApp()
        const discovered = await supertest(app).post('/auth/oidc/discover').send({ email: 'cy@example.org' })
        const providerId = discovered.body.provider.id as string
        dynamicEnabled = false
        expect(
          (await supertest(app).post('/auth/oidc/discover').send({ email: 'cy@example.org' })).status,
        ).toBe(403)
        fakeIssuer.setIdentity({ email: 'cy@example.org', sub: 'dyn-user-3' })
        const refused = await signInThrough(app, providerId, 'cy@example.org')
        expect(refused.location).toBe(`${WEB}/login?oidc_error=not_linked`)
      },
      CONTAINER_TIMEOUT,
    )

    test(
      'an email that is not an email is a 400',
      async () => {
        const app = buildApp()
        expect((await supertest(app).post('/auth/oidc/discover').send({ email: 'nope' })).status).toBe(400)
      },
      CONTAINER_TIMEOUT,
    )
  })
})
