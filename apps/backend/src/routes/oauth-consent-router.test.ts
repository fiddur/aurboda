import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { CentralDb, OAuthAuthorizationCode, OAuthClient } from '../services/central-db.ts'
import type { AnyMiddleware } from '../typed-router.ts'

import { createOAuthConsentRouter } from './oauth-consent-router.ts'

const client: OAuthClient = {
  client_id: 'aur_client',
  client_name: 'Claude',
  created_at: new Date(0),
  redirect_uris: ['https://client.test/cb'],
  token_endpoint_auth_method: 'none',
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

  test('is a 401 without a session', async () => {
    const { http, saved } = build()
    expect((await http.post('/oauth/authorizations').send(authorization)).status).toBe(401)
    expect(saved).toEqual([])
  })
})
