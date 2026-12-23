import type { Request, Response } from 'express'

import { describe, expect, test, vi } from 'vitest'

import type { OAuthToken } from '../../db/types.ts'

import { signOAuthState } from '../../services/signed-oauth-state.ts'
import {
  isWahooApiError,
  parseWahooRateLimit,
  wahooClient,
  type WahooClientDeps,
  wahooRetryAt,
} from './client.ts'

const NOW = new Date('2026-06-01T12:00:00Z')
const CREDENTIALS = { clientId: 'client-id', clientSecret: 'client-secret' }

interface Call {
  url: string
  init: RequestInit
}

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json', ...headers }, status })

const setup = (
  answers: ((call: Call) => globalThis.Response)[],
  {
    grant = null as OAuthToken | null,
    credentials = CREDENTIALS as typeof CREDENTIALS | null,
    onUserAuthenticated = undefined as WahooClientDeps['onUserAuthenticated'],
  } = {},
) => {
  const calls: Call[] = []
  const queue = [...answers]
  const deps: WahooClientDeps = {
    auditWarn: vi.fn(async () => {}),
    clearSyncAuthFailures: vi.fn(async () => {}),
    deleteOAuthToken: vi.fn(async () => true),
    ensureUserSchema: vi.fn(async () => {}),
    fetch: vi.fn(async (url: string | URL | globalThis.Request, init?: RequestInit) => {
      const call = { init: init ?? {}, url: String(url) }
      calls.push(call)
      const answer = queue.shift()
      if (!answer) throw new Error(`Unexpected request to ${call.url}`)
      return answer(call)
    }) as unknown as typeof fetch,
    getOAuthToken: vi.fn(async () => grant),
    markOAuthTokenRefused: vi.fn(async () => {}),
    now: () => NOW,
    onUserAuthenticated,
    upsertOAuthToken: vi.fn(async () => {}),
  }
  const client = wahooClient(async () => credentials, 'https://api.example.org', deps)
  return { calls, client, deps }
}

const fakeRes = () => {
  const res = { body: undefined as unknown, redirected: '', statusCode: 200 }
  const api = {
    json: (body: unknown) => {
      res.body = body
      return api
    },
    redirect: (target: string) => {
      res.redirected = target
      return api
    },
    status: (code: number) => {
      res.statusCode = code
      return api
    },
  }
  return { api: api as unknown as Response, res }
}

const liveGrant = (overrides: Partial<OAuthToken> = {}): OAuthToken => ({
  access_token: 'access-1',
  expires_at: new Date(NOW.getTime() + 3600_000),
  provider: 'wahoo',
  refresh_token: 'refresh-1',
  ...overrides,
})

describe('parseWahooRateLimit', () => {
  test('reads limit, remaining and a reset in seconds from now', () => {
    const headers = new Headers({
      'X-RateLimit-Limit': '25',
      'X-RateLimit-Remaining': '3',
      'X-RateLimit-Reset': '120',
    })
    expect(parseWahooRateLimit(headers, NOW)).toEqual({
      limit: 25,
      remaining: 3,
      resetAt: new Date(NOW.getTime() + 120_000),
    })
  })

  test('reads a reset given as a Unix time', () => {
    const at = Math.floor(NOW.getTime() / 1000) + 600
    expect(parseWahooRateLimit(new Headers({ 'X-RateLimit-Reset': String(at) }), NOW).resetAt).toEqual(
      new Date(at * 1000),
    )
  })

  test('leaves out what is missing or not a number', () => {
    expect(parseWahooRateLimit(new Headers({ 'X-RateLimit-Remaining': 'many' }), NOW)).toEqual({
      limit: undefined,
      remaining: undefined,
      resetAt: undefined,
    })
  })
})

describe('wahooRetryAt', () => {
  test('is the reset when it lies ahead, else five minutes from now', () => {
    const later = new Date(NOW.getTime() + 60_000)
    expect(wahooRetryAt({ resetAt: later }, NOW)).toEqual(later)
    expect(wahooRetryAt({}, NOW)).toEqual(new Date(NOW.getTime() + 300_000))
    expect(wahooRetryAt({ resetAt: new Date(NOW.getTime() - 1) }, NOW)).toEqual(
      new Date(NOW.getTime() + 300_000),
    )
  })
})

describe('getAuthorizeUrl', () => {
  test('asks for exactly the three scopes with a signed state', async () => {
    const { client } = setup([])
    const { api, res } = fakeRes()
    await client.getAuthorizeUrl({ user: 'alice' } as Request, api)
    const url = new URL((res.body as { url: string }).url)
    expect(url.origin + url.pathname).toBe('https://api.wahooligan.com/oauth/authorize')
    expect(url.searchParams.get('client_id')).toBe('client-id')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('scope')).toBe('user_read workouts_read offline_data')
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.example.org/auth/wahoocb')
    expect(url.searchParams.get('state')).toBeTruthy()
  })

  test('answers 400 when the server has no Wahoo app', async () => {
    const { client } = setup([], { credentials: null })
    const { api, res } = fakeRes()
    await client.getAuthorizeUrl({ user: 'alice' } as Request, api)
    expect(res.statusCode).toBe(400)
  })
})

describe('authCb', () => {
  test('hands a verified code to the Wahoo page', async () => {
    const { client } = setup([])
    const state = signOAuthState({ provider: 'wahoo', user: 'alice' }, 'client-secret', NOW)
    const { api, res } = fakeRes()
    await client.authCb({ query: { code: 'the-code', state } } as unknown as Request, api)
    expect(res.redirected).toBe(
      `/data-sources/wahoo?${new URLSearchParams({ wahoo_code: 'the-code', wahoo_state: state })}`,
    )
  })

  test('refuses a state signed for another provider', async () => {
    const { client } = setup([])
    const state = signOAuthState({ provider: 'dropbox', user: 'alice' }, 'client-secret', NOW)
    const { api, res } = fakeRes()
    await client.authCb({ query: { code: 'c', state } } as unknown as Request, api)
    expect(res.redirected).toBe('/data-sources/wahoo?error=invalid_state')
  })
})

describe('complete', () => {
  const state = signOAuthState({ provider: 'wahoo', user: 'alice' }, 'client-secret', NOW)

  test('exchanges the code and stores the grant', async () => {
    const { calls, client, deps } = setup([
      () =>
        jsonResponse({
          access_token: 'a',
          expires_in: 7200,
          refresh_token: 'r',
          scope: 'user_read workouts_read offline_data',
        }),
    ])
    expect(await client.complete('alice', 'the-code', state)).toEqual({ ok: true })
    expect(calls[0].url).toBe('https://api.wahooligan.com/oauth/token')
    expect(Object.fromEntries(new URLSearchParams(String(calls[0].init.body)))).toEqual({
      client_id: 'client-id',
      client_secret: 'client-secret',
      code: 'the-code',
      grant_type: 'authorization_code',
      redirect_uri: 'https://api.example.org/auth/wahoocb',
    })
    expect(deps.upsertOAuthToken).toHaveBeenCalledWith('alice', {
      access_token: 'a',
      expires_at: new Date(NOW.getTime() + 7200_000),
      provider: 'wahoo',
      refresh_token: 'r',
      scopes: ['user_read', 'workouts_read', 'offline_data'],
    })
    expect(deps.clearSyncAuthFailures).toHaveBeenCalledWith('alice', ['wahoo'])
  })

  test('refuses a sign-in started by another user', async () => {
    const { client, deps } = setup([])
    expect(await client.complete('mallory', 'c', state)).toEqual({ ok: false, reason: 'wrong_user' })
    expect(deps.upsertOAuthToken).not.toHaveBeenCalled()
  })

  const tokenAnswer = () => jsonResponse({ access_token: 'a', expires_in: 7200, refresh_token: 'r' })

  test('maps the Wahoo user to the account after storing the grant', async () => {
    const onUserAuthenticated = vi.fn(async () => {})
    const { calls, client, deps } = setup([tokenAnswer, () => jsonResponse({ first: 'A', id: 60462 })], {
      onUserAuthenticated,
    })
    expect(await client.complete('alice', 'c', state)).toEqual({ ok: true })
    expect(calls[1].url).toBe('https://api.wahooligan.com/v1/user')
    expect((calls[1].init.headers as Record<string, string>).Authorization).toBe('Bearer a')
    expect(onUserAuthenticated).toHaveBeenCalledWith('60462', 'alice')
    expect(vi.mocked(deps.upsertOAuthToken).mock.invocationCallOrder[0]).toBeLessThan(
      onUserAuthenticated.mock.invocationCallOrder[0],
    )
  })

  test('a user lookup that fails stores no grant and revokes the token', async () => {
    const onUserAuthenticated = vi.fn(async () => {})
    const { calls, client, deps } = setup(
      [tokenAnswer, () => jsonResponse({ error: 'boom' }, 500), () => new Response(null, { status: 204 })],
      { onUserAuthenticated },
    )
    expect(await client.complete('alice', 'c', state)).toEqual({ ok: false, reason: 'auth_failed' })
    expect(deps.upsertOAuthToken).not.toHaveBeenCalled()
    expect(onUserAuthenticated).not.toHaveBeenCalled()
    expect(calls[2].url).toBe('https://api.wahooligan.com/v1/permissions')
    expect(calls[2].init.method).toBe('DELETE')
    expect(deps.deleteOAuthToken).not.toHaveBeenCalled()
  })

  test('a mapping that cannot be stored revokes the token and deletes the stored grant', async () => {
    const onUserAuthenticated = vi.fn(async () => {
      throw new Error('central db down')
    })
    const { calls, client, deps } = setup(
      [tokenAnswer, () => jsonResponse({ id: 1 }), () => jsonResponse({ error: 'gone' }, 500)],
      { onUserAuthenticated },
    )
    expect(await client.complete('alice', 'c', state)).toEqual({ ok: false, reason: 'auth_failed' })
    expect(calls[2].init.method).toBe('DELETE')
    expect(deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'wahoo')
    expect(deps.clearSyncAuthFailures).not.toHaveBeenCalled()
    expect(deps.auditWarn).toHaveBeenCalledTimes(2)
  })

  test('answers auth_failed when Wahoo turns the code down, without leaking the secret', async () => {
    const { client, deps } = setup([() => jsonResponse({ error: 'invalid_grant client-secret' }, 400)])
    expect(await client.complete('alice', 'c', state)).toEqual({ ok: false, reason: 'auth_failed' })
    const [, , , details] = vi.mocked(deps.auditWarn).mock.calls[0]
    expect(JSON.stringify(details)).not.toContain('client-secret')
  })
})

describe('getAccessToken', () => {
  test('reuses a live token without asking Wahoo', async () => {
    const { calls, client } = setup([], { grant: liveGrant() })
    expect(await client.getAccessToken('alice')).toBe('access-1')
    expect(calls).toHaveLength(0)
  })

  test('refreshes an expiring token and stores the rotated refresh token', async () => {
    const { calls, client, deps } = setup(
      [() => jsonResponse({ access_token: 'access-2', expires_in: 7200, refresh_token: 'refresh-2' })],
      { grant: liveGrant({ expires_at: new Date(NOW.getTime() + 30_000) }) },
    )
    expect(await client.getAccessToken('alice')).toBe('access-2')
    expect(Object.fromEntries(new URLSearchParams(String(calls[0].init.body)))).toEqual({
      client_id: 'client-id',
      client_secret: 'client-secret',
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
    })
    expect(deps.upsertOAuthToken).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ access_token: 'access-2', refresh_token: 'refresh-2' }),
    )
  })

  test('keeps the old refresh token when the answer has none', async () => {
    const { client, deps } = setup([() => jsonResponse({ access_token: 'access-2', expires_in: 7200 })], {
      grant: liveGrant({ expires_at: new Date(NOW.getTime() - 1000) }),
    })
    await client.getAccessToken('alice')
    expect(deps.upsertOAuthToken).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ refresh_token: 'refresh-1' }),
    )
  })

  test('refreshes once for concurrent callers', async () => {
    const { calls, client } = setup([() => jsonResponse({ access_token: 'access-2', expires_in: 7200 })], {
      grant: liveGrant({ expires_at: new Date(NOW.getTime() - 1000) }),
    })
    expect(await Promise.all([client.getAccessToken('alice'), client.getAccessToken('alice')])).toEqual([
      'access-2',
      'access-2',
    ])
    expect(calls).toHaveLength(1)
  })

  test('marks the grant refused when Wahoo turns the refresh token down', async () => {
    const { client, deps } = setup([() => jsonResponse({ error: 'invalid_grant' }, 400)], {
      grant: liveGrant({ expires_at: new Date(NOW.getTime() - 1000) }),
    })
    await expect(client.getAccessToken('alice')).rejects.toThrow('invalid_grant')
    expect(deps.markOAuthTokenRefused).toHaveBeenCalledWith('alice', 'wahoo', 'refresh-1')
  })

  test('throws when not connected', async () => {
    const { client } = setup([])
    await expect(client.getAccessToken('alice')).rejects.toThrow('not connected')
  })
})

describe('workout calls', () => {
  const limits = { 'X-RateLimit-Limit': '25', 'X-RateLimit-Remaining': '20', 'X-RateLimit-Reset': '60' }

  test('listWorkouts asks for a page and answers it with the rate limit', async () => {
    const page = { page: 2, per_page: 30, total: 31, workouts: [{ id: 1, name: 'Ride' }] }
    const { calls, client } = setup([() => jsonResponse(page, 200, limits)])
    expect(await client.listWorkouts('tok', 2, 30)).toEqual({
      body: page,
      rateLimit: { limit: 25, remaining: 20, resetAt: new Date(NOW.getTime() + 60_000) },
    })
    expect(calls[0].url).toBe('https://api.wahooligan.com/v1/workouts?page=2&per_page=30')
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  test('getWorkout answers the workout with its summary', async () => {
    const workout = { id: 7, workout_summary: { file: { url: 'https://cdn.wahooligan.com/7.fit' } } }
    const { calls, client } = setup([() => jsonResponse(workout, 200, limits)])
    expect((await client.getWorkout('tok', 7)).body).toEqual(workout)
    expect(calls[0].url).toBe('https://api.wahooligan.com/v1/workouts/7')
  })

  test('getUser answers the user the token belongs to', async () => {
    const { calls, client } = setup([() => jsonResponse({ id: 60462 }, 200, limits)])
    expect((await client.getUser('tok')).body).toEqual({ id: 60462 })
    expect(calls[0].url).toBe('https://api.wahooligan.com/v1/user')
  })

  test('a 429 is a WahooApiError that carries the rate limit', async () => {
    const { client } = setup([
      () =>
        jsonResponse({ error: 'Rate limit exceeded' }, 429, {
          'X-RateLimit-Remaining': '0',
          'X-RateLimit-Reset': '90',
        }),
    ])
    const error = await client.listWorkouts('tok', 1, 30).catch((e: unknown) => e)
    expect(isWahooApiError(error) && error.status).toBe(429)
    expect(isWahooApiError(error) && error.rateLimit.resetAt).toEqual(new Date(NOW.getTime() + 90_000))
  })

  test('downloadFile fetches the file without a token', async () => {
    const { calls, client } = setup([() => new Response(new Uint8Array([1, 2, 3]))])
    expect(await client.downloadFile('https://cdn.wahooligan.com/7.fit', 10)).toEqual(
      new Uint8Array([1, 2, 3]),
    )
    expect(calls[0].init.headers).toBeUndefined()
  })

  test('downloadFile refuses a file over the cap and a URL that is not https', async () => {
    const { client } = setup([() => new Response(new Uint8Array([1, 2, 3]))])
    await expect(client.downloadFile('https://cdn.wahooligan.com/7.fit', 2)).rejects.toThrow('more than')
    await expect(client.downloadFile('http://cdn.wahooligan.com/7.fit', 2)).rejects.toThrow('not https')
  })
})

describe('disconnect', () => {
  test('revokes the permissions and deletes the grant', async () => {
    const { calls, client, deps } = setup([() => new Response(null, { status: 204 })], { grant: liveGrant() })
    await client.disconnect('alice')
    expect(calls[0].url).toBe('https://api.wahooligan.com/v1/permissions')
    expect(calls[0].init.method).toBe('DELETE')
    expect(deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'wahoo')
    expect(deps.clearSyncAuthFailures).toHaveBeenCalledWith('alice', ['wahoo'])
  })

  test('deletes the grant even when the revoke fails', async () => {
    const { client, deps } = setup([() => jsonResponse({ error: 'boom' }, 500)], { grant: liveGrant() })
    await client.disconnect('alice')
    expect(deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'wahoo')
    expect(deps.auditWarn).toHaveBeenCalled()
  })

  test('does nothing without a grant', async () => {
    const { calls, client, deps } = setup([])
    await client.disconnect('alice')
    expect(calls).toHaveLength(0)
    expect(deps.deleteOAuthToken).not.toHaveBeenCalled()
  })
})
