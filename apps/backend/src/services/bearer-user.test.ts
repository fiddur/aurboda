import type { Request } from 'express'

import { describe, expect, test } from 'vitest'

import { createAuth } from '../auth.ts'
import { createBearerUser, isApiTokenRequest } from './bearer-user.ts'

const request = (authorization?: string) =>
  ({ headers: authorization === undefined ? {} : { authorization } }) as Request

const setup = (apiTokens: Record<string, string> = {}) => {
  const calls = { decode: [] as string[], resolve: [] as string[] }
  const bearerUser = createBearerUser({
    auth: {
      getUsernameFromToken: (token) => {
        calls.decode.push(token)
        if (!token.startsWith('session:')) throw new Error('unauthenticated')
        return token.slice('session:'.length)
      },
    },
    resolveApiToken: async (token) => {
      calls.resolve.push(token)
      return apiTokens[token] ?? null
    },
  })
  return { bearerUser, calls }
}

describe('createBearerUser', () => {
  test('a session token is decoded', async () => {
    const { bearerUser, calls } = setup()
    expect(await bearerUser(request('Bearer session:alice'))).toBe('alice')
    expect(calls.resolve).toEqual([])
  })

  test('an API token is resolved, not decoded', async () => {
    const { bearerUser, calls } = setup({ aur_pat_abc: 'bob' })
    expect(await bearerUser(request('Bearer aur_pat_abc'))).toBe('bob')
    expect(calls.decode).toEqual([])
  })

  test('an unknown API token or a bad session token is null', async () => {
    const { bearerUser } = setup()
    expect(await bearerUser(request('Bearer aur_pat_unknown'))).toBeNull()
    expect(await bearerUser(request('Bearer garbage'))).toBeNull()
  })

  test('an OAuth access token, an app’s scoped one included, is not a credential for the REST API', async () => {
    const calls: string[] = []
    const bearerUser = createBearerUser({
      auth: createAuth('x'.repeat(32)),
      resolveApiToken: async (token) => {
        calls.push(token)
        return 'alice'
      },
    })
    expect(await bearerUser(request('Bearer aur_at_an-app-token'))).toBeNull()
    expect(calls).toEqual([])
  })

  test('no header is null', async () => {
    const { bearerUser, calls } = setup()
    expect(await bearerUser(request())).toBeNull()
    expect(calls).toEqual({ decode: [], resolve: [] })
  })

  test('keeps accepting the token after any seven characters, as before', async () => {
    const { bearerUser } = setup({ aur_pat_abc: 'bob' })
    expect(await bearerUser(request('bearer session:alice'))).toBe('alice')
    expect(await bearerUser(request('BEARER aur_pat_abc'))).toBe('bob')
  })

  test('a Basic header never resolves to a user', async () => {
    const { bearerUser, calls } = setup({ aur_pat_abc: 'bob' })
    const basic = `Basic ${Buffer.from('bob:aur_pat_abc').toString('base64')}`
    expect(await bearerUser(request(basic))).toBeNull()
    expect(await bearerUser(request('basic xsession:alice'))).toBeNull()
    expect(calls).toEqual({ decode: [], resolve: [] })
  })

  test('asks once per request, and again for the next request', async () => {
    const { bearerUser, calls } = setup({ aur_pat_abc: 'bob' })
    const req = request('Bearer aur_pat_abc')
    await Promise.all([bearerUser(req), bearerUser(req)])
    expect(await bearerUser(req)).toBe('bob')
    expect(calls.resolve).toHaveLength(1)
    await bearerUser(request('Bearer aur_pat_abc'))
    expect(calls.resolve).toHaveLength(2)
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
  const bearerUser = createBearerUser({
    auth,
    resolveApiToken: async (token) => (token === 'aur_pat_alice' ? 'alice' : null),
  })

  test('a session token issued before valid-from is refused', async () => {
    const token = auth.createToken('alice', { issuedAt: new Date(validFrom.getTime() - 1) })
    expect(await bearerUser(request(`Bearer ${token}`))).toBeNull()
  })

  test('a session token issued after valid-from is accepted', async () => {
    expect(
      await bearerUser(
        request(`Bearer ${auth.createToken('alice', { issuedAt: new Date(validFrom.getTime() + 1) })}`),
      ),
    ).toBe('alice')
  })

  test('an API token is resolved whatever the valid-from', async () => {
    expect(await bearerUser(request('Bearer aur_pat_alice'))).toBe('alice')
  })
})
