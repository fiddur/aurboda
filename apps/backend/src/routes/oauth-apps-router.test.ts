import express from 'express'
import { createHash } from 'node:crypto'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { AnyMiddleware } from '../typed-router.ts'

import { createAuthMiddleware } from '../api/middleware.ts'
import { createAuth } from '../auth.ts'
import { errorResponseBody, httpError, isHttpError } from '../http-error.ts'
import { createMcpRouter } from '../mcp.ts'
import { createBearerUser } from '../services/bearer-user.ts'
import { validateScopedToken } from '../services/oauth.ts'
import { createTestApiTokenAuth } from '../test/fake-api-tokens-db.ts'
import { createFakeOAuthDb } from '../test/fake-oauth-db.ts'
import { createOAuthAppsRouter } from './oauth-apps-router.ts'
import { createOAuthConsentRouter } from './oauth-consent-router.ts'
import { createOAuthRouter } from './oauth-router.ts'

const redirect_uri = 'https://comments.example/callback'
const code_verifier = 'a-code-verifier-that-is-long-enough'
const code_challenge = createHash('sha256').update(code_verifier).digest('base64url')

const signedIn: AnyMiddleware = (req, res, next) => {
  if (req.headers.authorization !== 'Bearer alice-session') {
    res.status(401).json({ error: 'Unauthorized', success: false })
    return
  }
  req.user = 'alice'
  next()
}

const setup = () => {
  const clock = { now: Date.now() }
  const db = createFakeOAuthDb(() => clock.now)
  const { centralDb } = db
  const deps = { centralDb }
  const auth = createAuth('x'.repeat(32))

  // In the order api.ts mounts them: the parsers of the OAuth routes come before the app's own.
  const app = express()
  app.use(createOAuthRouter({ centralDb, webHost: 'https://aurboda.test' }))
  app.use(createOAuthAppsRouter(deps))
  app.use('/mcp', createMcpRouter(auth, { centralDb }))
  app.use(express.json())
  app.use(
    '/oauth',
    createOAuthConsentRouter(signedIn, deps, async () => {}),
  )
  const bearerAuth = createBearerUser({ apiTokens: createTestApiTokenAuth([]).apiTokenAuth, auth })
  app.get('/metrics', createAuthMiddleware(bearerAuth, httpError(401, 'Unauthorized')), (_req, res) => {
    res.json({ success: true })
  })
  app.use((err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = isHttpError(err) ? err.status : 500
    res.status(status).json(errorResponseBody(err, status))
  })
  const http = supertest(app)

  const register = async (body: Record<string, unknown> = {}) => {
    const res = await http.post('/v1/apps').send({
      client_name: 'Comments',
      redirect_uris: redirect_uri,
      scopes: 'profile write:statuses',
      ...body,
    })
    expect(res.status).toBe(200)
    return res.body as { client_id: string; client_secret: string }
  }
  const authorize = async (client_id: string, scope?: string) => {
    const res = await http
      .post('/oauth/authorizations')
      .set('Authorization', 'Bearer alice-session')
      .send({ client_id, code_challenge, code_challenge_method: 'S256', redirect_uri, scope })
    expect(res.status).toBe(200)
    return new URL(res.body.redirect_url as string).searchParams.get('code') ?? ''
  }
  const connect = async () => {
    const { client_id, client_secret } = await register()
    const code = await authorize(client_id)
    const res = await http
      .post('/oauth/token')
      .type('form')
      .send({ client_id, client_secret, code, code_verifier, grant_type: 'authorization_code', redirect_uri })
    expect(res.status).toBe(200)
    return { client_id, client_secret, token: res.body.access_token as string }
  }
  const mcp = (token: string) =>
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
          clientInfo: { name: 'test', version: '1' },
          protocolVersion: '2025-03-26',
        },
      })
  return { ...db, authorize, clock, connect, deps, http, mcp, register }
}

describe('POST /v1/apps', () => {
  test('answers the Mastodon application object to a form', async () => {
    const { clients, http } = setup()
    const res = await http
      .post('/v1/apps')
      .type('form')
      .send({
        client_name: 'Comments',
        redirect_uris: `${redirect_uri}\nhttps://comments.example/other`,
        scopes: 'read:accounts write:statuses',
        website: 'https://comments.example',
      })

    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toEqual({
      client_id: clients[0]?.client_id,
      client_secret: expect.stringMatching(/^[\w-]{43}$/),
      client_secret_expires_at: 0,
      id: clients[0]?.client_id,
      name: 'Comments',
      redirect_uri: `${redirect_uri}\nhttps://comments.example/other`,
      redirect_uris: [redirect_uri, 'https://comments.example/other'],
      scopes: ['read:accounts', 'write:statuses'],
      website: 'https://comments.example',
    })
  })

  test('takes JSON with a list of redirect URIs, no scopes and no website', async () => {
    const res = await setup()
      .http.post('/v1/apps')
      .send({ client_name: 'Comments', redirect_uris: [redirect_uri] })

    expect(res.body).toMatchObject({ redirect_uris: [redirect_uri], scopes: ['profile'], website: null })
  })

  test.each([
    [{ redirect_uris: redirect_uri }, 'client_name (at most 255 characters) and redirect_uris are required'],
    [{ client_name: 'Comments' }, 'client_name (at most 255 characters) and redirect_uris are required'],
    [
      { client_name: 'x'.repeat(256), redirect_uris: redirect_uri },
      'client_name (at most 255 characters) and redirect_uris are required',
    ],
    [{ client_name: 'Comments', redirect_uris: '  ' }, 'At least one redirect URI is required'],
    [
      { client_name: 'Comments', redirect_uris: 'urn:ietf:wg:oauth:2.0:oob' },
      'A redirect URI is not an address a browser can be sent to',
    ],
    [
      { client_name: 'Comments', redirect_uris: redirect_uri, scopes: 'read write follow' },
      'Unknown scope. The scopes are profile, read:accounts, write:statuses',
    ],
  ])('refuses %j with a 422, storing nothing', async (body, error) => {
    const { clients, http } = setup()
    const res = await http.post('/v1/apps').send(body)

    expect(res.status).toBe(422)
    expect(res.body).toEqual({ error })
    expect(clients).toEqual([])
  })

  test('refuses a request without a body', async () => {
    expect((await setup().http.post('/v1/apps')).status).toBe(422)
  })
})

describe('signing in with an app', () => {
  test('gives a token that lasts, opens neither /mcp nor the REST API, and is revoked by the app', async () => {
    const { clock, connect, deps, http, mcp, tokens } = setup()
    const { client_id, client_secret, token } = await connect()
    expect(tokens).toEqual([expect.objectContaining({ expires_at: null, scope: 'profile write:statuses' })])

    const owner = { client_id, scopes: ['profile', 'write:statuses'], username: 'alice' }
    clock.now += 2 * 3_600_000
    expect(await validateScopedToken(deps, token, ['write:statuses'])).toEqual(owner)

    expect((await mcp(token)).status).toBe(401)
    expect((await http.get('/metrics').set('Authorization', `Bearer ${token}`)).status).toBe(401)

    const revoked = await http.post('/oauth/revoke').type('form').send({ client_id, client_secret, token })
    expect(revoked.status).toBe(200)
    expect(revoked.body).toEqual({})
    expect(await validateScopedToken(deps, token, ['write:statuses'])).toBeNull()
  })

  test('answers the token as Mastodon does, uncached and without a refresh token', async () => {
    const { authorize, http, register } = setup()
    const { client_id, client_secret } = await register()
    const res = await http.post('/oauth/token').send({
      client_id,
      client_secret,
      code: await authorize(client_id, 'profile'),
      code_verifier,
      grant_type: 'authorization_code',
      redirect_uri,
      scope: 'profile write:statuses',
    })

    expect(res.status).toBe(200)
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.body).toEqual({
      access_token: expect.stringMatching(/^aur_at_/),
      created_at: expect.any(Number),
      scope: 'profile',
      token_type: 'Bearer',
    })
  })

  test('the user sees it connected, and its token stops right after a disconnect', async () => {
    const { connect, deps, http } = setup()
    const { client_id, token } = await connect()
    const asAlice = ['Authorization', 'Bearer alice-session'] as const

    const listed = await http.get('/oauth/connections').set(...asAlice)
    expect(listed.body.apps).toEqual([expect.objectContaining({ client_id, name: 'Comments' })])
    expect((await http.delete(`/oauth/connections/${client_id}`).set(...asAlice)).status).toBe(200)
    expect(await validateScopedToken(deps, token, ['profile'])).toBeNull()
  })
})

describe('POST /oauth/token', () => {
  test.each(['client_id', 'client_secret', 'code', 'code_verifier', 'redirect_uri'])(
    'is an invalid_request without %s',
    async (name) => {
      const { authorize, http, register, tokens } = setup()
      const { client_id, client_secret } = await register()
      const body: Record<string, string> = {
        client_id,
        client_secret,
        code: await authorize(client_id),
        code_verifier,
        grant_type: 'authorization_code',
        redirect_uri,
      }
      delete body[name]
      const res = await http.post('/oauth/token').type('form').send(body)

      expect(res.status).toBe(400)
      expect(res.body.error).toBe('invalid_request')
      expect(tokens).toEqual([])
    },
  )

  test('tells a wrong secret from a bad code, and a wrong secret does not use the code up', async () => {
    const { authorize, http, register } = setup()
    const { client_id, client_secret } = await register()
    const code = await authorize(client_id)
    const exchange = (override: Record<string, string>) =>
      http
        .post('/oauth/token')
        .type('form')
        .send({
          client_id,
          client_secret,
          code,
          code_verifier,
          grant_type: 'authorization_code',
          redirect_uri,
          ...override,
        })

    const wrongSecret = await exchange({ client_secret: 'wrong' })
    expect([wrongSecret.status, wrongSecret.body.error]).toEqual([401, 'invalid_client'])
    const badCode = await exchange({ code: 'nope' })
    expect([badCode.status, badCode.body.error]).toEqual([400, 'invalid_grant'])
    expect((await exchange({})).status).toBe(200)
    const used = await exchange({})
    expect([used.status, used.body.error]).toEqual([400, 'invalid_grant'])
  })

  test('is not for an MCP client, which has no secret', async () => {
    const { authorize, http, tokens } = setup()
    const { body } = await http
      .post('/register')
      .send({ client_name: 'Claude', redirect_uris: [redirect_uri] })
    const res = await http
      .post('/oauth/token')
      .type('form')
      .send({
        client_id: body.client_id,
        client_secret: 'anything',
        code: await authorize(body.client_id),
        code_verifier,
        grant_type: 'authorization_code',
        redirect_uri,
      })

    expect([res.status, res.body.error]).toEqual([401, 'invalid_client'])
    expect(tokens).toEqual([])
  })

  test('client_credentials tells a registered app from an unknown one, and issues nothing', async () => {
    const { http, register, tokens } = setup()
    const { client_id, client_secret } = await register()
    const mcpClient = await http
      .post('/register')
      .send({ client_name: 'Claude', redirect_uris: [redirect_uri] })
    const ask = (body: Record<string, string>) =>
      http
        .post('/oauth/token')
        .type('form')
        .send({ grant_type: 'client_credentials', ...body })

    const known = await ask({ client_id, client_secret })
    expect([known.status, known.body]).toEqual([400, { error: 'unsupported_grant_type' }])
    for (const body of [
      { client_id, client_secret: 'wrong' },
      { client_id },
      { client_id: 'aur_nobody', client_secret },
      { client_id: mcpClient.body.client_id as string, client_secret: 'anything' },
    ] as Record<string, string>[]) {
      const res = await ask(body)
      expect([res.status, res.body]).toEqual([401, { error: 'invalid_client' }])
    }
    expect(tokens).toEqual([])
  })

  test('knows no other grant type', async () => {
    const { http } = setup()
    const other = await http.post('/oauth/token').type('form').send({ grant_type: 'refresh_token' })
    expect([other.status, other.body]).toEqual([400, { error: 'unsupported_grant_type' }])
    const none = await http.post('/oauth/token')
    expect([none.status, none.body.error]).toEqual([400, 'invalid_request'])
  })
})

describe('POST /oauth/revoke', () => {
  test('is refused with a wrong secret, and leaves the token working', async () => {
    const { connect, deps, http } = setup()
    const { client_id, token } = await connect()
    const res = await http.post('/oauth/revoke').send({ client_id, client_secret: 'wrong', token })

    expect([res.status, res.body.error]).toEqual([401, 'invalid_client'])
    expect(await validateScopedToken(deps, token, ['profile'])).not.toBeNull()
  })

  test('answers success for a token that is not the app’s', async () => {
    const { connect, http, register, tokens } = setup()
    const { token } = await connect()
    const { client_id, client_secret } = await register()
    const res = await http.post('/oauth/revoke').send({ client_id, client_secret, token })

    expect([res.status, res.body]).toEqual([200, {}])
    expect(tokens.map((stored) => stored.revoked)).toEqual([false])
  })

  test('is an invalid_request without a token', async () => {
    const { http, register } = setup()
    const { client_id, client_secret } = await register()
    const res = await http.post('/oauth/revoke').send({ client_id, client_secret })
    expect([res.status, res.body.error]).toEqual([400, 'invalid_request'])
  })
})

test.each(['/v1/apps', '/oauth/token', '/oauth/revoke'])(
  '%s does not echo a body it cannot read',
  async (path) => {
    const res = await setup()
      .http.post(path)
      .set('Content-Type', 'application/json')
      .send('client_secret=s3cret')

    expect(res.status).toBe(400)
    expect(res.text).not.toContain('client_secret')
    expect(res.text).not.toContain('s3cret')
  },
)

describe('the token endpoint of MCP clients', () => {
  test('still signs an MCP client in, whose token opens /mcp and is refreshed', async () => {
    const { authorize, http, mcp } = setup()
    const { body: client } = await http
      .post('/register')
      .send({ client_name: 'Claude', redirect_uris: [redirect_uri] })
    const { client_id } = client as { client_id: string }
    const signIn = await http
      .post('/token')
      .type('form')
      .send({
        client_id,
        code: await authorize(client_id, 'whatever'),
        code_verifier,
        grant_type: 'authorization_code',
        redirect_uri,
      })
    expect(signIn.body).toEqual({
      access_token: expect.stringMatching(/^aur_at_/),
      expires_in: 3600,
      refresh_token: expect.stringMatching(/^aur_rt_/),
      token_type: 'bearer',
    })
    expect((await mcp(signIn.body.access_token)).status).toBe(200)

    const refreshed = await http
      .post('/token')
      .type('form')
      .send({ client_id, grant_type: 'refresh_token', refresh_token: signIn.body.refresh_token })
    expect((await mcp(refreshed.body.access_token)).status).toBe(200)
    expect((await mcp(signIn.body.access_token)).status).toBe(401)
  })

  test('takes the code of an app only with its secret, and answers an app token', async () => {
    const { authorize, http, register } = setup()
    const { client_id, client_secret } = await register()
    const form = {
      client_id,
      code: await authorize(client_id),
      code_verifier,
      grant_type: 'authorization_code',
      redirect_uri,
    }
    const without = await http.post('/token').type('form').send(form)
    expect([without.status, without.body.error]).toEqual([401, 'invalid_client'])
    const withSecret = await http
      .post('/token')
      .type('form')
      .send({ ...form, client_secret })
    expect(withSecret.body).toMatchObject({ scope: 'profile write:statuses', token_type: 'Bearer' })
    expect(withSecret.body).not.toHaveProperty('refresh_token')
  })
})
