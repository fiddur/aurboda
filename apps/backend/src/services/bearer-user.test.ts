import type { Request } from 'express'

import { describe, expect, test } from 'vitest'

import { createAuth } from '../auth.ts'
import { type ApiTokenSeed, createTestApiTokenAuth } from '../test/fake-api-tokens-db.ts'
import { createBearerUser, isApiTokenRequest, requestTokenNeed } from './bearer-user.ts'

const request = (authorization?: string) =>
  ({ headers: authorization === undefined ? {} : { authorization } }) as Request

const accepted = (user: string) => ({ outcome: 'accepted', user })
const unknown = { outcome: 'unknown' }

const setup = (seeds: ApiTokenSeed[] = []) => {
  const decoded: string[] = []
  const { apiTokenAuth, calls } = createTestApiTokenAuth(seeds)
  const bearerAuth = createBearerUser({
    apiTokens: apiTokenAuth,
    auth: {
      getUsernameFromToken: (token) => {
        decoded.push(token)
        if (!token.startsWith('session:')) throw new Error('unauthenticated')
        return token.slice('session:'.length)
      },
    },
  })
  return { bearerAuth, calls, decoded }
}

const BOB: ApiTokenSeed = { token: 'aur_pat_abc', username: 'bob' }

describe('createBearerUser', () => {
  test('a session token is decoded, and accepted for any need', async () => {
    const { bearerAuth, calls } = setup()
    const req = request('Bearer session:alice')
    expect(await bearerAuth.authorize(req, 'full')).toEqual(accepted('alice'))
    expect(await bearerAuth.check(req, 'source:owntracks')).toEqual(accepted('alice'))
    expect(await bearerAuth.holder(req)).toBe('alice')
    expect(calls.find).toBe(0)
  })

  test('an API token is looked up, not decoded', async () => {
    const { bearerAuth, decoded } = setup([BOB])
    const req = request('Bearer aur_pat_abc')
    expect(await bearerAuth.authorize(req, 'full')).toEqual(accepted('bob'))
    expect(await bearerAuth.holder(req)).toBe('bob')
    expect(decoded).toEqual([])
  })

  test('an unknown API token or a bad session token is unknown, and nobody’s', async () => {
    const { bearerAuth } = setup()
    for (const header of ['Bearer aur_pat_unknown', 'Bearer garbage']) {
      expect(await bearerAuth.authorize(request(header), 'full')).toEqual(unknown)
      expect(await bearerAuth.check(request(header), 'full')).toEqual(unknown)
      expect(await bearerAuth.holder(request(header))).toBeNull()
    }
  })

  test('an OAuth access token, an app’s scoped one included, is not a credential for the REST API', async () => {
    const { apiTokenAuth, calls } = createTestApiTokenAuth([
      { token: 'aur_at_an-app-token', username: 'alice' },
    ])
    const bearerAuth = createBearerUser({ apiTokens: apiTokenAuth, auth: createAuth('x'.repeat(32)) })
    expect(await bearerAuth.authorize(request('Bearer aur_at_an-app-token'), 'full')).toEqual(unknown)
    expect(calls.find).toBe(0)
  })

  test('no header is unknown', async () => {
    const { bearerAuth, calls, decoded } = setup()
    expect(await bearerAuth.authorize(request(), 'full')).toEqual(unknown)
    expect(await bearerAuth.holder(request())).toBeNull()
    expect({ decoded, find: calls.find }).toEqual({ decoded: [], find: 0 })
  })

  test('keeps accepting the token after any seven characters, as before', async () => {
    const { bearerAuth } = setup([BOB])
    expect(await bearerAuth.authorize(request('bearer session:alice'), 'full')).toEqual(accepted('alice'))
    expect(await bearerAuth.authorize(request('BEARER aur_pat_abc'), 'full')).toEqual(accepted('bob'))
  })

  test('a Basic header never resolves to a user', async () => {
    const { bearerAuth, calls, decoded } = setup([BOB])
    const basic = `Basic ${Buffer.from('bob:aur_pat_abc').toString('base64')}`
    expect(await bearerAuth.authorize(request(basic), 'full')).toEqual(unknown)
    expect(await bearerAuth.authorize(request('basic xsession:alice'), 'full')).toEqual(unknown)
    expect({ decoded, find: calls.find }).toEqual({ decoded: [], find: 0 })
  })

  test('one lookup serves the audit log, the limiter and the gate', async () => {
    const { bearerAuth, calls } = setup([BOB])
    const req = request('Bearer aur_pat_abc')
    expect(
      await Promise.all([
        bearerAuth.holder(req),
        bearerAuth.check(req, 'full'),
        bearerAuth.authorize(req, 'full'),
      ]),
    ).toEqual(['bob', accepted('bob'), accepted('bob')])
    expect(calls.find).toBe(1)
    await bearerAuth.authorize(request('Bearer aur_pat_abc'), 'full')
    expect(calls.find).toBe(2)
  })

  test('check records no use, and nor does holder', async () => {
    const { bearerAuth, calls } = setup([BOB])
    const req = request('Bearer aur_pat_abc')
    await bearerAuth.holder(req)
    await bearerAuth.check(req, 'full')
    expect(calls.recorded).toEqual([])
    await bearerAuth.authorize(req, 'full')
    expect(calls.recorded.map(({ need }) => need)).toEqual(['full'])
  })

  test('the need is taken per call', async () => {
    const { bearerAuth, calls } = setup([{ ...BOB, scopes: ['source:activitywatch'] }])
    const req = request('Bearer aur_pat_abc')
    expect(await bearerAuth.authorize(req, 'source:activitywatch')).toEqual(accepted('bob'))
    expect(await bearerAuth.authorize(req, 'full')).toMatchObject({ outcome: 'refused', status: 403 })
    expect(await bearerAuth.check(req, 'source:owntracks')).toMatchObject({ outcome: 'refused', status: 403 })
    expect(calls.find).toBe(1)
  })

  test('a refused token still has a holder', async () => {
    const { bearerAuth } = setup([{ ...BOB, expires_at: new Date(0) }])
    const req = request('Bearer aur_pat_abc')
    expect(await bearerAuth.authorize(req, 'full')).toMatchObject({ outcome: 'refused', status: 401 })
    expect(await bearerAuth.holder(req)).toBe('bob')
  })
})

describe('requestTokenNeed', () => {
  test('is that of the whole path under a mount', () => {
    const mounted = (method: string, baseUrl: string, path: string) =>
      requestTokenNeed({ baseUrl, method, path } as Request)
    expect(mounted('POST', '/sync', '/activitywatch')).toBe('source:activitywatch')
    expect(mounted('POST', '/sync/activitywatch', '/')).toBe('source:activitywatch')
    expect(mounted('POST', '', '/activitywatch')).toBe('full')
    expect(mounted('GET', '/sync', '/activitywatch')).toBe('full')
  })
})

describe('isApiTokenRequest', () => {
  test('is true for an API token as the bearer, whether or not it is a known one', () => {
    expect(isApiTokenRequest(request('Bearer aur_pat_abc'))).toBe(true)
  })

  test('is false for a session token, a Basic header and no header', () => {
    expect(isApiTokenRequest(request('Bearer session:alice'))).toBe(false)
    expect(isApiTokenRequest(request('Basic aur_pat_abc'))).toBe(false)
    expect(isApiTokenRequest(request())).toBe(false)
  })
})

describe('createBearerUser with sessions valid-from', () => {
  const SECRET = 'test-secret-key-32-bytes-long!!!'
  const validFrom = new Date('2026-12-15T12:00:00Z')
  const auth = createAuth(SECRET, {
    now: () => validFrom.getTime() + 60_000,
    sessionsValidFrom: (username) => (username === 'alice' ? validFrom : null),
  })
  const { apiTokenAuth } = createTestApiTokenAuth([{ token: 'aur_pat_alice', username: 'alice' }])
  const bearerAuth = createBearerUser({ apiTokens: apiTokenAuth, auth })
  const authorize = (token: string) => bearerAuth.authorize(request(`Bearer ${token}`), 'full')

  test('a session token issued before valid-from is refused', async () => {
    const token = auth.createToken('alice', { issuedAt: new Date(validFrom.getTime() - 1) })
    expect(await authorize(token)).toEqual(unknown)
  })

  test('a session token issued after valid-from is accepted', async () => {
    const token = auth.createToken('alice', { issuedAt: new Date(validFrom.getTime() + 1) })
    expect(await authorize(token)).toEqual(accepted('alice'))
  })

  test('an API token is resolved whatever the valid-from', async () => {
    expect(await authorize('aur_pat_alice')).toEqual(accepted('alice'))
  })
})
