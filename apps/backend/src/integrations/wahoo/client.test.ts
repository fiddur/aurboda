import type { Request, Response } from 'express'

import { afterEach, describe, expect, test, vi } from 'vitest'

import type { OAuthToken } from '../../db/types.ts'

import { signOAuthState } from '../../services/signed-oauth-state.ts'
import {
  isRedirectRefused,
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

  const threeWindows = (remaining: string, reset: string) =>
    parseWahooRateLimit(
      new Headers({
        'X-RateLimit-Limit': '5000, 1000, 200',
        'X-RateLimit-Remaining': remaining,
        'X-RateLimit-Reset': reset,
      }),
      NOW,
    )

  test.each([
    ['day', '1, 800, 150', { limit: 5000, remaining: 1 }],
    ['hour', '4000, 2, 150', { limit: 1000, remaining: 2 }],
    ['five minutes', '4800, 800, 0', { limit: 200, remaining: 0 }],
  ])(
    'of the three documented windows answers the one with the fewest calls left: %s',
    (_, remaining, window) => {
      expect(threeWindows(remaining, '300')).toEqual({
        ...window,
        resetAt: new Date(NOW.getTime() + 300_000),
      })
    },
  )

  test('a reset per window is read at the position of the fewest calls left', () => {
    expect(threeWindows('4000, 2, 150', '7000, 700, 70').resetAt).toEqual(new Date(NOW.getTime() + 700_000))
  })

  test('skips empty and non-numeric parts without moving the others', () => {
    expect(threeWindows(' , many, 7', '60')).toMatchObject({ limit: 200, remaining: 7 })
    expect(threeWindows(',3,', '60')).toMatchObject({ limit: 1000, remaining: 3 })
    expect(threeWindows('4000, 2, 150', '7000, , 70').resetAt).toBeUndefined()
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
  const FILE = 'https://cdn.wahooligan.com/7.fit'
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
    expect(await client.downloadFile(FILE, 10, { followRedirects: true })).toEqual(new Uint8Array([1, 2, 3]))
    expect(calls[0].init.headers).toBeUndefined()
    expect(calls[0].init.redirect).toBe('follow')
  })

  test('downloadFile refuses a file over the cap and a URL that is not https', async () => {
    const { client } = setup([() => new Response(new Uint8Array([1, 2, 3]))])
    await expect(client.downloadFile(FILE, 2, { followRedirects: true })).rejects.toThrow('more than')
    await expect(
      client.downloadFile('http://cdn.wahooligan.com/7.fit', 2, { followRedirects: true }),
    ).rejects.toThrow('not https')
  })

  test('downloadFile reads nothing of a file declared over the cap', async () => {
    const cancel = vi.fn()
    const { client } = setup([
      () => new Response(new ReadableStream({ cancel }), { headers: { 'Content-Length': '3' } }),
    ])
    await expect(client.downloadFile(FILE, 2, { followRedirects: true })).rejects.toThrow('more than')
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  test('downloadFile stops reading a body that goes on past the cap', async () => {
    const cancel = vi.fn()
    const { client } = setup([
      () =>
        new Response(
          new ReadableStream({ cancel, pull: (controller) => controller.enqueue(new Uint8Array(4)) }),
        ),
    ])
    await expect(client.downloadFile(FILE, 10, { followRedirects: true })).rejects.toThrow('more than')
    expect(cancel).toHaveBeenCalledTimes(1)
  })

  test('downloadFile names the status of a refusal without its body', async () => {
    const { client } = setup([() => new Response('<Error>internal detail</Error>', { status: 403 })])
    const error = await client.downloadFile(FILE, 10, { followRedirects: true }).catch((e: unknown) => e)
    expect((error as Error).message).toBe("Wahoo's file server answered 403")
  })

  test('downloadFile told not to follow redirects refuses one', async () => {
    const redirect = () =>
      new Response(null, { headers: { Location: 'https://169.254.169.254/' }, status: 302 })
    const { calls, client } = setup([redirect, () => new Response(null, { status: 404 })])
    const refused = await client.downloadFile(FILE, 10, { followRedirects: false }).catch((e: unknown) => e)
    expect(isRedirectRefused(refused)).toBe(true)
    expect(calls).toHaveLength(1)
    expect(calls[0].init.redirect).toBe('manual')
    const gone = await client.downloadFile(FILE, 10, { followRedirects: false }).catch((e: unknown) => e)
    expect(isRedirectRefused(gone)).toBe(false)
  })
})

describe('error texts', () => {
  const failure = (request: Promise<unknown>) => request.then(String, (error: Error) => error.message)

  test('an answer that echoes the bearer token does not carry it into the message', async () => {
    const { client } = setup([
      () => jsonResponse({ error: 'no access for tok-secret\nforged line' }, 403),
      () => jsonResponse({ message: 'bad tok-secret' }, 403),
      () => new Response('<p>tok-secret</p>', { status: 502 }),
    ])
    for (const expected of [
      'Wahoo API 403 — no access for [REDACTED] forged line',
      'Wahoo API 403 — bad [REDACTED]',
      'Wahoo API 502 — <p>[REDACTED]</p>',
    ]) {
      expect(await failure(client.listWorkouts('tok-secret', 1, 30))).toBe(expected)
    }
  })

  test('an answer that echoes the refresh request carries neither the secret nor the refresh token', async () => {
    const { client } = setup(
      [({ init }) => jsonResponse({ error: `bad request: ${String(init.body)}` }, 400)],
      {
        grant: liveGrant({ expires_at: new Date(NOW.getTime() - 1000) }),
      },
    )
    const message = await failure(client.getAccessToken('alice'))
    expect(message).toContain('refresh_token=[REDACTED]')
    expect(message).not.toMatch(/client-secret|refresh-1/)
  })

  test('an answer that echoes the code exchange carries neither the secret nor the code', async () => {
    const state = signOAuthState({ provider: 'wahoo', user: 'alice' }, 'client-secret', NOW)
    const { client, deps } = setup([({ init }) => new Response(String(init.body), { status: 400 })])
    await client.complete('alice', 'the-code', state)
    const details = JSON.stringify(vi.mocked(deps.auditWarn).mock.calls)
    expect(details).toContain('code=[REDACTED]')
    expect(details).not.toMatch(/=client-secret|the-code/)
  })

  test('is cut to 200 characters after the secrets are taken out, JSON answers too', async () => {
    const error = `${'x'.repeat(195)}tok-secret${'y'.repeat(100)}`
    const { client } = setup([() => jsonResponse({ error }, 400)])
    expect(await failure(client.listWorkouts('tok-secret', 1, 30))).toBe(
      `Wahoo API 400 — ${'x'.repeat(195)}[REDA`,
    )
  })
})

describe('timeouts', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('API calls and token requests get 30 s, a download 5 min', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const { calls, client } = setup(
      [
        () => jsonResponse({ access_token: 'access-2', expires_in: 7200 }),
        () => jsonResponse({ workouts: [] }),
        () => new Response(new Uint8Array([1])),
      ],
      { grant: liveGrant({ expires_at: new Date(NOW.getTime() - 1000) }) },
    )
    await client.getAccessToken('alice')
    await client.listWorkouts('tok', 1, 30)
    await client.downloadFile('https://cdn.wahooligan.com/7.fit', 1, { followRedirects: true })
    expect(timeout.mock.calls).toEqual([[30_000], [30_000], [300_000]])
    expect(calls.map((call) => call.init.signal)).toEqual(timeout.mock.results.map((r) => r.value))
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
