import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { CentralDb, OAuthAuthorizationCode, OAuthClient } from '../services/central-db.ts'
import type { AnyMiddleware } from '../typed-router.ts'

import { createFakeOAuthDb } from '../test/fake-oauth-db.ts'
import { createOAuthConsentRouter } from './oauth-consent-router.ts'

const client: OAuthClient = {
  client_id: 'aur_client',
  client_name: 'Claude',
  client_secret_hash: null,
  created_at: new Date(0),
  redirect_uris: ['https://client.test/cb'],
  scopes: null,
  token_endpoint_auth_method: 'none',
  website: null,
}

const signedIn: AnyMiddleware = (req, res, next) => {
  if (req.headers.authorization !== 'Bearer alice-token') {
    res.status(401).json({ error: 'Unauthorized', success: false })
    return
  }
  req.user = 'alice'
  next()
}

const build = () => {
  const saved: Omit<OAuthAuthorizationCode, 'created_at'>[] = []
  const centralDb = {
    getLastOAuthScope: async () => undefined,
    getOAuthClient: async (id: string) => (id === client.client_id ? client : null),
    saveAuthorizationCode: async (code: Omit<OAuthAuthorizationCode, 'created_at'>) => {
      saved.push(code)
    },
  } as unknown as CentralDb
  const app = express()
  app.use(express.json())
  app.use('/oauth', createOAuthConsentRouter(signedIn, { centralDb }))
  return { http: supertest(app), saved }
}

const authorization = {
  client_id: 'aur_client',
  code_challenge: 'challenge',
  code_challenge_method: 'S256',
  redirect_uri: 'https://client.test/cb',
  state: 'the-state',
}

describe('GET /oauth/clients/:client_id', () => {
  test('answers the client the consent screen shows', async () => {
    const res = await build().http.get('/oauth/clients/aur_client').set('Authorization', 'Bearer alice-token')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      client_id: 'aur_client',
      client_name: 'Claude',
      redirect_uris: ['https://client.test/cb'],
      success: true,
    })
  })

  test('is a 404 for an unknown client', async () => {
    const res = await build().http.get('/oauth/clients/nobody').set('Authorization', 'Bearer alice-token')

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Unknown client_id', success: false })
  })

  test('is a 401 without a session', async () => {
    expect((await build().http.get('/oauth/clients/aur_client')).status).toBe(401)
  })
})

describe('POST /oauth/authorizations', () => {
  test('issues a code for the signed-in user and answers where to send the browser', async () => {
    const { http, saved } = build()
    const res = await http
      .post('/oauth/authorizations')
      .set('Authorization', 'Bearer alice-token')
      .send(authorization)

    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    const redirect = new URL(res.body.redirect_url)
    expect(`${redirect.origin}${redirect.pathname}`).toBe('https://client.test/cb')
    expect(redirect.searchParams.get('state')).toBe('the-state')
    expect(saved).toEqual([
      expect.objectContaining({
        client_id: 'aur_client',
        code: redirect.searchParams.get('code'),
        code_challenge: 'challenge',
        code_challenge_method: 'S256',
        redirect_uri: 'https://client.test/cb',
        username: 'alice',
      }),
    ])
  })

  test('leaves state out when the client sent none', async () => {
    const { state: _state, ...withoutState } = authorization
    const res = await build()
      .http.post('/oauth/authorizations')
      .set('Authorization', 'Bearer alice-token')
      .send(withoutState)

    expect(res.status).toBe(200)
    expect(new URL(res.body.redirect_url).searchParams.has('state')).toBe(false)
  })

  test.each([
    ['an unknown client', { client_id: 'nobody' }, 'Unknown client_id'],
    ['an unregistered redirect URI', { redirect_uri: 'https://evil.test/cb' }, 'Invalid redirect_uri'],
    [
      'a method other than S256',
      { code_challenge_method: 'plain' },
      'Only S256 code_challenge_method is supported',
    ],
  ])('refuses %s with a 400 and saves nothing', async (_name, override, error) => {
    const { http, saved } = build()
    const res = await http
      .post('/oauth/authorizations')
      .set('Authorization', 'Bearer alice-token')
      .send({ ...authorization, ...override })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error, success: false })
    expect(saved).toEqual([])
  })

  test('is a 400 without a required parameter', async () => {
    const { code_challenge: _challenge, ...incomplete } = authorization
    const { http, saved } = build()
    const res = await http
      .post('/oauth/authorizations')
      .set('Authorization', 'Bearer alice-token')
      .send(incomplete)

    expect(res.status).toBe(400)
    expect(saved).toEqual([])
  })

  test.each([
    [undefined, null, 'full'],
    ['full', null, 'full'],
    ['read', 'read', 'read'],
  ])('with access %j stores the scope %j and answers %j', async (access, scope, answered) => {
    const { http, saved } = build()
    const res = await http
      .post('/oauth/authorizations')
      .set('Authorization', 'Bearer alice-token')
      .send({ ...authorization, access })

    expect(res.status).toBe(200)
    expect(res.body.access).toBe(answered)
    expect(saved).toEqual([expect.objectContaining({ scope })])
  })

  test.each(['', 'write', 'Read', null, ['read']])(
    'is a 400 for access %j, saving nothing',
    async (access) => {
      const { http, saved } = build()
      const res = await http
        .post('/oauth/authorizations')
        .set('Authorization', 'Bearer alice-token')
        .send({ ...authorization, access })

      expect(res.status).toBe(400)
      expect(saved).toEqual([])
    },
  )

  test('is a 401 without a session', async () => {
    const { http, saved } = build()
    expect((await http.post('/oauth/authorizations').send(authorization)).status).toBe(401)
    expect(saved).toEqual([])
  })
})

describe('an app on the consent page', () => {
  const setup = async () => {
    const { centralDb, codes, tokens } = createFakeOAuthDb()
    await centralDb.createOAuthClient({
      client_id: 'aur_app',
      client_name: 'Comments',
      client_secret_hash: 'not-to-be-shown',
      redirect_uris: ['https://client.test/cb'],
      scopes: 'profile write:statuses',
      token_endpoint_auth_method: 'client_secret_post',
      website: 'https://comments.example',
    })
    const audited: unknown[][] = []
    const app = express()
    app.use(express.json())
    app.use(
      '/oauth',
      createOAuthConsentRouter(signedIn, { centralDb }, async (...args) => void audited.push(args)),
    )
    const connect = (username: string) =>
      centralDb.saveOAuthToken({
        client_id: 'aur_app',
        created_at: new Date('2026-12-01T12:00:00Z'),
        expires_at: null,
        parent_token: null,
        revoked: false,
        scope: 'profile',
        token: `hash-${username}`,
        token_type: 'access',
        username,
      })
    return { audited, codes, connect, http: supertest(app), tokens }
  }
  const alice = ['Authorization', 'Bearer alice-token'] as const

  test('shows its website and scopes, and never its secret’s hash', async () => {
    const { http } = await setup()
    const res = await http.get('/oauth/clients/aur_app').set(...alice)

    expect(res.body).toEqual({
      client_id: 'aur_app',
      client_name: 'Comments',
      redirect_uris: ['https://client.test/cb'],
      scopes: ['profile', 'write:statuses'],
      success: true,
      website: 'https://comments.example',
    })
  })

  test('is allowed the scope it asks for, within what it registered', async () => {
    const { codes, http } = await setup()
    const allow = (scope: string) =>
      http
        .post('/oauth/authorizations')
        .set(...alice)
        .send({ ...authorization, client_id: 'aur_app', scope })

    expect((await allow('profile')).status).toBe(200)
    const refused = await allow('profile read:accounts')
    expect(refused.status).toBe(400)
    expect(refused.body).toEqual({ error: 'Invalid scope', success: false })
    const limited = await http
      .post('/oauth/authorizations')
      .set(...alice)
      .send({ ...authorization, access: 'read', client_id: 'aur_app', scope: 'profile' })
    expect(limited.status).toBe(400)
    expect(codes.map((code) => code.scope)).toEqual(['profile'])
  })

  test('is listed once connected, and disconnected by its user alone', async () => {
    const { audited, connect, http, tokens } = await setup()
    await connect('alice')
    await connect('bob')

    const listed = await http.get('/oauth/connections').set(...alice)
    expect(listed.status).toBe(200)
    expect(listed.body).toEqual({
      apps: [
        {
          client_id: 'aur_app',
          connected_at: '2026-12-01T12:00:00.000Z',
          name: 'Comments',
          scopes: ['profile'],
          website: 'https://comments.example',
        },
      ],
      success: true,
    })

    const disconnect = () => http.delete('/oauth/connections/aur_app').set(...alice)
    expect((await disconnect()).body).toEqual({ success: true })
    expect(tokens.map(({ revoked, username }) => [username, revoked])).toEqual([
      ['alice', true],
      ['bob', false],
    ])
    expect(audited).toEqual([['alice', 'auth', 'Connected app disconnected', { client_id: 'aur_app' }]])
    expect((await http.get('/oauth/connections').set(...alice)).body.apps).toEqual([])

    const again = await disconnect()
    expect(again.status).toBe(404)
    expect(again.body).toEqual({ error: 'No such connected app', success: false })
  })

  test('is neither listed nor disconnected without a session', async () => {
    const { connect, http, tokens } = await setup()
    await connect('alice')
    expect((await http.get('/oauth/connections')).status).toBe(401)
    expect((await http.delete('/oauth/connections/aur_app')).status).toBe(401)
    expect(tokens[0]?.revoked).toBe(false)
  })
})
