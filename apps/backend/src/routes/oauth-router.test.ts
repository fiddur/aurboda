import express from 'express'
import supertest from 'supertest'
import { expect, test, vi } from 'vitest'

import { createOAuthRouter } from './oauth-router.ts'

const discoveryApp = (centralDb: unknown = {}) =>
  express().use(
    createOAuthRouter({
      centralDb: centralDb as never,
      webHost: 'https://aurboda.test',
    }),
  )

test.each(['/.well-known/oauth-protected-resource', '/.well-known/oauth-protected-resource/mcp'])(
  '%s points MCP clients at the authorization server',
  async (path) => {
    const res = await supertest(discoveryApp()).get(path)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      resource: 'https://aurboda.test/mcp',
      authorization_servers: ['https://aurboda.test'],
      bearer_methods_supported: ['header'],
    })
  },
)

test('the authorization server metadata names the issuer the protected resource points at', async () => {
  const res = await supertest(discoveryApp()).get('/.well-known/oauth-authorization-server')
  expect(res.body.issuer).toBe('https://aurboda.test')
  expect(res.body.registration_endpoint).toBe('https://aurboda.test/register')
  expect(res.body).toMatchObject({
    revocation_endpoint: 'https://aurboda.test/oauth/revoke',
    revocation_endpoint_auth_methods_supported: ['client_secret_post'],
    scopes_supported: ['profile', 'read:accounts', 'write:statuses'],
    token_endpoint_auth_methods_supported: ['none'],
  })
})

test('registration answers a public client even when a secret-based method is asked for', async () => {
  const stored: unknown[] = []
  const res = await supertest(discoveryApp({ createOAuthClient: async (c: unknown) => stored.push(c) }))
    .post('/register')
    .send({
      client_name: 'Gemini',
      redirect_uris: ['https://client.test/cb'],
      token_endpoint_auth_method: 'client_secret_post',
    })

  expect(res.status).toBe(201)
  expect(res.body.token_endpoint_auth_method).toBe('none')
  expect(res.body).not.toHaveProperty('client_secret')
  expect(stored).toEqual([expect.objectContaining({ token_endpoint_auth_method: 'none' })])
})

const authorizeQuery = {
  client_id: 'aur_client',
  code_challenge: 'challenge',
  code_challenge_method: 'S256',
  redirect_uri: 'https://client.test/cb?x=1',
  scope: 'profile write:statuses',
  state: 'st&ate',
}

test('/authorize hands the request to the web app’s consent page, carrying exactly the OAuth parameters', async () => {
  const res = await supertest(discoveryApp())
    .get('/authorize')
    .query({ ...authorizeQuery, password: 'nope' })

  expect(res.status).toBe(302)
  const location = new URL(res.headers.location)
  expect(`${location.origin}${location.pathname}`).toBe('https://aurboda.test/oauth/authorize')
  expect(Object.fromEntries(location.searchParams)).toEqual(authorizeQuery)
})

test('/authorize leaves state out of the redirect when the client sent none', async () => {
  const { state: _state, ...withoutState } = authorizeQuery
  const res = await supertest(discoveryApp()).get('/authorize').query(withoutState)

  expect(res.status).toBe(302)
  expect(new URL(res.headers.location).searchParams.has('state')).toBe(false)
})

test('/authorize builds the redirect from the configured host, not the request’s', async () => {
  const res = await supertest(discoveryApp())
    .get('/authorize')
    .set('Host', 'evil.test')
    .set('X-Forwarded-Host', 'evil.test')
    .query(authorizeQuery)

  expect(new URL(res.headers.location).host).toBe('aurboda.test')
})

test('/authorize is a 400 without a required parameter', async () => {
  const { client_id: _clientId, ...withoutClient } = authorizeQuery
  const res = await supertest(discoveryApp()).get('/authorize').query(withoutClient)

  expect(res.status).toBe(400)
  expect(res.text).toBe('Missing required OAuth parameters')
})

test('/authorize takes no sign-in form any more', async () => {
  const res = await supertest(discoveryApp())
    .post('/authorize')
    .type('form')
    .send({ ...authorizeQuery, password: 'secret', username: 'alice' })

  expect(res.status).toBe(404)
})

test.each([
  { redirect_uris: ['https://client.test/cb'] },
  { client_name: 'Gemini', redirect_uris: [] },
  { client_name: 'Gemini', redirect_uris: 'https://client.test/cb' },
  { client_name: 'Gemini', redirect_uris: [42] },
  { client_name: 'x'.repeat(201), redirect_uris: ['https://client.test/cb'] },
  { client_name: 'Gemini', redirect_uris: Array.from({ length: 11 }, (_, n) => `https://client.test/${n}`) },
  { client_name: 'Gemini', redirect_uris: [`https://client.test/${'x'.repeat(2000)}`] },
  { client_name: 'Gemini', redirect_uris: ['https://client.test/cb', 'javascript:alert(1)'] },
  { client_name: 'Gemini', redirect_uris: ['not a url'] },
])('registration refuses client metadata %j with an RFC 7591 error, storing nothing', async (body) => {
  const stored: unknown[] = []
  const res = await supertest(discoveryApp({ createOAuthClient: async (c: unknown) => stored.push(c) }))
    .post('/register')
    .send(body)

  expect(res.status).toBe(400)
  expect(res.body).toEqual({
    error: 'invalid_client_metadata',
    error_description:
      'client_name (at most 200 characters) and redirect_uris (1 to 10 web or app-scheme URIs of at most 2000 characters each) are required',
  })
  expect(stored).toEqual([])
})

test.each([
  'https://claude.ai/api/mcp/auth_callback',
  'http://localhost:6274/oauth/callback',
  'cursor://anysphere.cursor-mcp/oauth/callback',
])('registration takes the redirect URI %s, ignoring the other metadata clients send', async (uri) => {
  const stored: unknown[] = []
  const res = await supertest(discoveryApp({ createOAuthClient: async (c: unknown) => stored.push(c) }))
    .post('/register')
    .send({
      client_name: 'Claude',
      grant_types: ['authorization_code', 'refresh_token'],
      redirect_uris: [uri],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    })

  expect(res.status).toBe(201)
  expect(res.body).toMatchObject({ client_name: 'Claude', redirect_uris: [uri] })
  expect(stored).toHaveLength(1)
})

test('registration refuses a body over 16 kB, storing nothing', async () => {
  const stored: unknown[] = []
  const res = await supertest(discoveryApp({ createOAuthClient: async (c: unknown) => stored.push(c) }))
    .post('/register')
    .send({
      client_name: 'Claude',
      logo_uri: 'x'.repeat(17 * 1024),
      redirect_uris: ['https://client.test/cb'],
    })

  expect(res.status).toBe(413)
  expect(stored).toEqual([])
})

test('a registration the database refuses is logged and does not answer its message', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const failure = new Error('relation "oauth_clients" does not exist')
  const res = await supertest(discoveryApp({ createOAuthClient: () => Promise.reject(failure) }))
    .post('/register')
    .send({ client_name: 'Claude', redirect_uris: ['https://client.test/cb'] })

  expect(res.status).toBe(400)
  expect(res.body).toEqual({
    error: 'invalid_client_metadata',
    error_description: 'The client could not be registered',
  })
  expect(consoleError).toHaveBeenCalledWith(expect.any(String), failure)
  consoleError.mockRestore()
})

test.each([
  [{ client_id: 'aur_client', grant_type: 'password' }, { error: 'unsupported_grant_type' }],
  [
    { client_id: 'aur_client', code: 'code', grant_type: 'authorization_code' },
    { error: 'invalid_request', error_description: 'Missing required parameters' },
  ],
  [
    { client_id: 'aur_client', grant_type: 'refresh_token' },
    { error: 'invalid_request', error_description: 'Missing required parameters' },
  ],
])('the token endpoint answers %j with the RFC 6749 error %j', async (form, error) => {
  const res = await supertest(discoveryApp()).post('/token').type('form').send(form)

  expect(res.status).toBe(400)
  expect(res.body).toEqual(error)
})

test.each([
  'client_id=a&client_id=b&code=c&code_verifier=v&grant_type=authorization_code&redirect_uri=r',
  'client_id=a&code=c&code=d&code_verifier=v&grant_type=authorization_code&redirect_uri=r',
  'client_id=a&grant_type=refresh_token&refresh_token=x&refresh_token=y',
])('the token endpoint refuses a parameter given twice, as RFC 6749 says: %s', async (form) => {
  const res = await supertest(discoveryApp()).post('/token').type('form').send(form)

  expect(res.status).toBe(400)
  expect(res.body).toEqual({ error: 'invalid_request', error_description: 'A parameter is given twice' })
})

test('the token endpoint takes a repeated `resource`, as RFC 8707 has it', async () => {
  const form = 'grant_type=password&resource=https%3A%2F%2Fa.test&resource=https%3A%2F%2Fb.test'
  const res = await supertest(discoveryApp()).post('/token').type('form').send(form)

  expect(res.body).toEqual({ error: 'unsupported_grant_type' })
})

test('/authorize answers a JSON POST as one it does not take, not as a server error', async () => {
  const res = await supertest(discoveryApp()).post('/authorize').send({ client_id: 'aur_client' })

  expect(res.status).toBe(404)
})

test('/token without a body is an RFC 6749 invalid_request', async () => {
  const res = await supertest(discoveryApp()).post('/token')

  expect(res.status).toBe(400)
  expect(res.body).toEqual({ error: 'invalid_request', error_description: 'Missing grant_type' })
})

test('/token reads a JSON body as no form at all: an invalid_request', async () => {
  const res = await supertest(discoveryApp()).post('/token').send({ grant_type: 'refresh_token' })

  expect(res.status).toBe(400)
  expect(res.body).toEqual({ error: 'invalid_request', error_description: 'Missing grant_type' })
})

test('/token answers an empty form without a grant_type as invalid_request', async () => {
  const res = await supertest(discoveryApp()).post('/token').type('form').send('')

  expect(res.status).toBe(400)
  expect(res.body).toEqual({ error: 'invalid_request', error_description: 'Missing grant_type' })
})

test('/token still answers a grant type it does not know as unsupported_grant_type', async () => {
  const res = await supertest(discoveryApp()).post('/token').type('form').send({ grant_type: 'password' })

  expect(res.status).toBe(400)
  expect(res.body).toEqual({ error: 'unsupported_grant_type' })
})

test('/register without a body is an invalid_client_metadata', async () => {
  const res = await supertest(discoveryApp()).post('/register')

  expect(res.status).toBe(400)
  expect(res.body.error).toBe('invalid_client_metadata')
})

test('/register reads a form body as no metadata: an invalid_client_metadata', async () => {
  const res = await supertest(discoveryApp())
    .post('/register')
    .type('form')
    .send({ client_name: 'Gemini', redirect_uris: 'https://client.test/cb' })

  expect(res.status).toBe(400)
  expect(res.body.error).toBe('invalid_client_metadata')
})

const tokenApp = (consumeAuthorizationCode: () => Promise<null>) =>
  discoveryApp({ consumeAuthorizationCode, getOAuthClient: async () => null })

const codeExchange = {
  client_id: 'aur_client',
  code: 'fake-code',
  code_verifier: 'fake-verifier',
  grant_type: 'authorization_code',
  redirect_uri: 'https://client.test/cb',
}

test.each([
  [
    'a database error',
    Object.assign(new Error('relation "oauth_codes" does not exist'), { code: '42P01', severity: 'ERROR' }),
  ],
  [
    'an unreachable database',
    Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), { code: 'ECONNREFUSED' }),
  ],
])('/token answers %s as a 500 without its message, and logs it', async (_name, failure) => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const res = await supertest(tokenApp(() => Promise.reject(failure)))
    .post('/token')
    .type('form')
    .send(codeExchange)

  expect(res.status).toBe(500)
  expect(res.body).toEqual({ error: 'server_error', error_description: 'Token exchange failed' })
  expect(consoleError.mock.calls).toEqual([['POST /token failed:', failure]])
  consoleError.mockRestore()
})

test('/token sends the description of a refusal, unlogged', async () => {
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
  const res = await supertest(tokenApp(async () => null))
    .post('/token')
    .type('form')
    .send(codeExchange)

  expect(res.status).toBe(400)
  expect(res.body).toEqual({
    error: 'invalid_grant',
    error_description: 'Invalid or expired authorization code',
  })
  expect(consoleError).not.toHaveBeenCalled()
  consoleError.mockRestore()
})
