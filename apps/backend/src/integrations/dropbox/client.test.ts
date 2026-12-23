import type { Request, Response } from 'express'

import { afterEach, describe, expect, test, vi } from 'vitest'

import type { OAuthToken } from '../../db/types.ts'

import { signOAuthState } from '../../services/signed-oauth-state.ts'
import {
  dropboxApiArg,
  dropboxClient,
  type DropboxClientDeps,
  dropboxListPath,
  isDropboxApiError,
  isOversizedDownload,
} from './client.ts'

const NOW = new Date('2026-06-01T12:00:00Z')
const CREDENTIALS = { clientId: 'app-key', clientSecret: 'app-secret' }

interface Call {
  url: string
  init: RequestInit
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' }, status })

const setup = (
  answers: ((call: Call) => globalThis.Response)[],
  {
    grant = null as OAuthToken | null,
    credentials = CREDENTIALS as typeof CREDENTIALS | null,
    storedEmail = null as string | null,
  } = {},
) => {
  const calls: Call[] = []
  const queue = [...answers]
  const deps: DropboxClientDeps = {
    auditWarn: vi.fn(async () => {}),
    clearCursor: vi.fn(async () => {}),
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
    getStoredAccountEmail: vi.fn(async () => storedEmail),
    markOAuthTokenRefused: vi.fn(async () => {}),
    now: () => NOW,
    setAccountEmail: vi.fn(async () => {}),
    upsertOAuthToken: vi.fn(async () => {}),
  }
  const client = dropboxClient(async () => credentials, 'https://api.example.org', deps)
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
  provider: 'dropbox',
  refresh_token: 'refresh-1',
  ...overrides,
})

describe('dropboxApiArg', () => {
  test('escapes every non-ASCII character as \\uXXXX', () => {
    expect(dropboxApiArg({ path: '/Åkning/ride.fit' })).toBe('{"path":"/\\u00c5kning/ride.fit"}')
    expect(JSON.parse(dropboxApiArg({ path: '/Åkning' }))).toEqual({ path: '/Åkning' })
  })

  test('leaves ASCII as JSON.stringify writes it', () => {
    expect(dropboxApiArg({ path: 'id:abc' })).toBe('{"path":"id:abc"}')
  })
})

describe('dropboxListPath', () => {
  test('names the root "" and any other folder as it is', () => {
    expect(dropboxListPath('/')).toBe('')
    expect(dropboxListPath('/Apps/WahooFitness')).toBe('/Apps/WahooFitness')
  })
})

describe('getAuthorizeUrl', () => {
  test('asks for offline access with the scopes and a signed state', async () => {
    const { client } = setup([])
    const { api, res } = fakeRes()
    await client.getAuthorizeUrl({ user: 'alice' } as Request, api)
    const url = new URL((res.body as { url: string }).url)
    expect(url.origin + url.pathname).toBe('https://www.dropbox.com/oauth2/authorize')
    expect(url.searchParams.get('client_id')).toBe('app-key')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('token_access_type')).toBe('offline')
    expect(url.searchParams.get('scope')).toBe('files.metadata.read files.content.read account_info.read')
    expect(url.searchParams.get('redirect_uri')).toBe('https://api.example.org/auth/dropboxcb')
    expect(url.searchParams.get('state')).toBeTruthy()
  })

  test('answers 400 when the server has no Dropbox app', async () => {
    const { client } = setup([], { credentials: null })
    const { api, res } = fakeRes()
    await client.getAuthorizeUrl({ user: 'alice' } as Request, api)
    expect(res.statusCode).toBe(400)
  })
})

describe('authCb', () => {
  test('hands a verified code to the Dropbox page', async () => {
    const { client } = setup([])
    const state = signOAuthState({ provider: 'dropbox', user: 'alice' }, 'app-secret', NOW)
    const { api, res } = fakeRes()
    await client.authCb({ query: { code: 'the-code', state } } as unknown as Request, api)
    expect(res.redirected).toBe(
      `/data-sources/dropbox?${new URLSearchParams({ dropbox_code: 'the-code', dropbox_state: state })}`,
    )
  })

  test('refuses a state signed for another provider', async () => {
    const { client } = setup([])
    const state = signOAuthState({ provider: 'strava', user: 'alice' }, 'app-secret', NOW)
    const { api, res } = fakeRes()
    await client.authCb({ query: { code: 'c', state } } as unknown as Request, api)
    expect(res.redirected).toBe('/data-sources/dropbox?error=invalid_state')
  })

  test('says not_configured without a Dropbox app', async () => {
    const { client } = setup([], { credentials: null })
    const { api, res } = fakeRes()
    await client.authCb({ query: { code: 'c', state: 's' } } as unknown as Request, api)
    expect(res.redirected).toBe('/data-sources/dropbox?error=not_configured')
  })
})

describe('complete', () => {
  const state = signOAuthState({ provider: 'dropbox', user: 'alice' }, 'app-secret', NOW)

  test('exchanges the code and stores the grant', async () => {
    const { calls, client, deps } = setup([
      () =>
        jsonResponse({
          access_token: 'a',
          expires_in: 14400,
          refresh_token: 'r',
          scope: 'files.metadata.read',
        }),
      () => jsonResponse({ email: 'a@example.org' }),
    ])
    expect(await client.complete('alice', 'the-code', state)).toEqual({ ok: true })
    expect(calls[0].url).toBe('https://api.dropboxapi.com/oauth2/token')
    const form = new URLSearchParams(String(calls[0].init.body))
    expect(Object.fromEntries(form)).toEqual({
      client_id: 'app-key',
      client_secret: 'app-secret',
      code: 'the-code',
      grant_type: 'authorization_code',
      redirect_uri: 'https://api.example.org/auth/dropboxcb',
    })
    expect(deps.upsertOAuthToken).toHaveBeenCalledWith('alice', {
      access_token: 'a',
      expires_at: new Date(NOW.getTime() + 14400_000),
      provider: 'dropbox',
      refresh_token: 'r',
      scopes: ['files.metadata.read'],
    })
    expect(deps.clearSyncAuthFailures).toHaveBeenCalledWith('alice', ['dropbox'])
    expect(calls[1].url).toBe('https://api.dropboxapi.com/2/users/get_current_account')
    expect(deps.setAccountEmail).toHaveBeenCalledWith('alice', 'a@example.org')
  })

  test('a connection stands when the account email cannot be read', async () => {
    const { client, deps } = setup([
      () => jsonResponse({ access_token: 'a', expires_in: 14400, refresh_token: 'r' }),
      () => jsonResponse({ error_summary: 'boom' }, 500),
    ])
    expect(await client.complete('alice', 'the-code', state)).toEqual({ ok: true })
    expect(deps.setAccountEmail).toHaveBeenCalledWith('alice', null)
  })

  const tokenAnswer = () => jsonResponse({ access_token: 'a', expires_in: 14400, refresh_token: 'r' })

  test('connecting the same account again keeps the listing position', async () => {
    const { client, deps } = setup([tokenAnswer, () => jsonResponse({ email: 'a@example.org' })], {
      storedEmail: 'a@example.org',
    })
    expect(await client.complete('alice', 'c', state)).toEqual({ ok: true })
    expect(deps.clearCursor).not.toHaveBeenCalled()
  })

  test.each([
    ['another account', { email: 'b@example.org' }, 'a@example.org'],
    ['an account whose email cannot be read', {}, 'a@example.org'],
    ['an account when none is stored', { email: 'a@example.org' }, null],
  ])('connecting %s lists the folder from the start', async (_name, account, storedEmail) => {
    const { client, deps } = setup([tokenAnswer, () => jsonResponse(account)], { storedEmail })
    expect(await client.complete('alice', 'c', state)).toEqual({ ok: true })
    expect(deps.clearCursor).toHaveBeenCalledWith('alice')
  })

  test('a listing position that cannot be cleared keeps the old email, so the next connection clears it', async () => {
    const { client, deps } = setup([tokenAnswer, () => jsonResponse({ email: 'b@example.org' })], {
      storedEmail: 'a@example.org',
    })
    vi.mocked(deps.clearCursor).mockRejectedValue(new Error('db down'))
    expect(await client.complete('alice', 'c', state)).toEqual({ ok: true })
    expect(deps.setAccountEmail).not.toHaveBeenCalled()
    expect(deps.auditWarn).toHaveBeenCalled()
  })

  test('refuses a sign-in started by another user', async () => {
    const { client, deps } = setup([])
    expect(await client.complete('mallory', 'c', state)).toEqual({ ok: false, reason: 'wrong_user' })
    expect(deps.upsertOAuthToken).not.toHaveBeenCalled()
  })

  test('answers auth_failed when Dropbox turns the code down, without leaking the secret', async () => {
    const { client, deps } = setup([() => jsonResponse({ error: 'invalid_grant app-secret' }, 400)])
    expect(await client.complete('alice', 'c', state)).toEqual({ ok: false, reason: 'auth_failed' })
    const [, , , details] = vi.mocked(deps.auditWarn).mock.calls[0]
    expect(JSON.stringify(details)).not.toContain('app-secret')
  })
})

describe('getAccessToken', () => {
  test('answers a live token as it is', async () => {
    const { calls, client } = setup([], { grant: liveGrant() })
    expect(await client.getAccessToken('alice')).toBe('access-1')
    expect(calls).toHaveLength(0)
  })

  test('refreshes an expiring token and keeps the refresh token', async () => {
    const { calls, client, deps } = setup(
      [() => jsonResponse({ access_token: 'access-2', expires_in: 14400 })],
      {
        grant: liveGrant({ expires_at: new Date(NOW.getTime() + 30_000) }),
      },
    )
    expect(await client.getAccessToken('alice')).toBe('access-2')
    expect(new URLSearchParams(String(calls[0].init.body)).get('grant_type')).toBe('refresh_token')
    expect(deps.upsertOAuthToken).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ access_token: 'access-2', refresh_token: 'refresh-1' }),
    )
  })

  test('marks the grant refused when Dropbox turns the refresh token down', async () => {
    const { client, deps } = setup([() => jsonResponse({ error: 'invalid_grant' }, 400)], {
      grant: liveGrant({ expires_at: new Date(NOW.getTime() - 1000) }),
    })
    await expect(client.getAccessToken('alice')).rejects.toThrow('invalid_grant')
    expect(deps.markOAuthTokenRefused).toHaveBeenCalledWith('alice', 'dropbox', 'refresh-1')
  })

  test('throws when not connected', async () => {
    const { client } = setup([])
    await expect(client.getAccessToken('alice')).rejects.toThrow('not connected')
  })
})

describe('file calls', () => {
  test('list_folder lists recursively, the root as ""', async () => {
    const { calls, client } = setup([() => jsonResponse({ cursor: 'c', entries: [], has_more: false })])
    await client.listFolder('tok', '/')
    expect(calls[0].url).toBe('https://api.dropboxapi.com/2/files/list_folder')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({
      include_deleted: false,
      path: '',
      recursive: true,
    })
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer tok')
  })

  test('continue sends the cursor', async () => {
    const { calls, client } = setup([() => jsonResponse({ cursor: 'd', entries: [], has_more: false })])
    await client.listFolderContinue('tok', 'c')
    expect(calls[0].url).toBe('https://api.dropboxapi.com/2/files/list_folder/continue')
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ cursor: 'c' })
  })

  test('an error answer becomes a DropboxApiError with its summary', async () => {
    const { client } = setup([
      () => jsonResponse({ error: { '.tag': 'path' }, error_summary: 'path/not_found/..' }, 409),
    ])
    const error = await client.listFolder('tok', '/Nope').catch((e: unknown) => e)
    expect(isDropboxApiError(error) && error.status === 409 && error.summary).toBe('path/not_found/..')
  })

  test("a 429 keeps Dropbox's Retry-After in seconds", async () => {
    const { client } = setup([
      () =>
        new Response(JSON.stringify({ error_summary: 'too_many_requests/..' }), {
          headers: { 'Retry-After': '300' },
          status: 429,
        }),
    ])
    const error = await client.download('tok', 'id:a', 100).catch((e: unknown) => e)
    expect(isDropboxApiError(error) && error.retry_after_seconds).toBe(300)
  })

  test('download sends the escaped path in Dropbox-API-Arg and answers the bytes', async () => {
    const { calls, client } = setup([() => new Response(new Uint8Array([1, 2, 3]))])
    expect(await client.download('tok', '/Å.fit', 3)).toEqual(new Uint8Array([1, 2, 3]))
    expect(calls[0].url).toBe('https://content.dropboxapi.com/2/files/download')
    expect((calls[0].init.headers as Record<string, string>)['Dropbox-API-Arg']).toBe(
      '{"path":"/\\u00c5.fit"}',
    )
  })

  test('download stops reading once more has arrived than Dropbox listed', async () => {
    const cancel = vi.fn()
    let sent = 0
    const endless = new ReadableStream<Uint8Array>({
      cancel,
      pull: (controller) => {
        sent++
        controller.enqueue(new Uint8Array(4))
      },
    })
    const { client } = setup([() => new Response(endless)])
    const error = await client.download('tok', 'id:a', 10).catch((e: unknown) => e)
    expect(isOversizedDownload(error)).toBe(true)
    expect(String(error)).toContain('more than the 10 bytes')
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(sent).toBeLessThan(6)
  })

  test('getAccountEmail reads the email of the current account', async () => {
    const { client } = setup([() => jsonResponse({ email: 'a@example.org' })])
    expect(await client.getAccountEmail('tok')).toBe('a@example.org')
  })
})

describe('timeouts', () => {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal)

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('API calls and token requests get 30 s, a download 5 min', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout')
    const { calls, client } = setup(
      [
        () => jsonResponse({ access_token: 'access-2', expires_in: 14400 }),
        () => jsonResponse({ cursor: 'c', entries: [], has_more: false }),
        () => new Response(new Uint8Array([1])),
      ],
      { grant: liveGrant({ expires_at: new Date(NOW.getTime() - 1000) }) },
    )
    await client.getAccessToken('alice')
    await client.listFolder('tok', '/')
    await client.download('tok', 'id:a', 1)
    expect(timeout.mock.calls).toEqual([[30_000], [30_000], [300_000]])
    expect(calls.map((call) => call.init.signal)).toEqual(timeout.mock.results.map((r) => r.value))
  })

  test('a download whose body hangs fails with a timeout', async () => {
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => realTimeout(5))
    const { client } = setup([
      ({ init }) =>
        new Response(
          new ReadableStream({
            start: (controller) => {
              init.signal?.addEventListener('abort', () => controller.error(init.signal?.reason))
            },
          }),
        ),
    ])
    const error = await client.download('tok', 'id:a', 10).catch((e: unknown) => e)
    expect((error as Error).name).toBe('TimeoutError')
    expect(isDropboxApiError(error) || isOversizedDownload(error)).toBe(false)
  })
})

describe('disconnect', () => {
  test('revokes and deletes the grant', async () => {
    const { calls, client, deps } = setup([() => jsonResponse(null)], { grant: liveGrant() })
    await client.disconnect('alice')
    expect(calls[0].url).toBe('https://api.dropboxapi.com/2/auth/token/revoke')
    expect(deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'dropbox')
    expect(deps.setAccountEmail).toHaveBeenCalledWith('alice', null)
  })

  test('deletes the grant even when the revoke fails', async () => {
    const { client, deps } = setup([() => jsonResponse({ error_summary: 'boom' }, 500)], {
      grant: liveGrant(),
    })
    await client.disconnect('alice')
    expect(deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'dropbox')
    expect(deps.auditWarn).toHaveBeenCalled()
  })

  test('does nothing without a grant', async () => {
    const { calls, client, deps } = setup([])
    await client.disconnect('alice')
    expect(calls).toHaveLength(0)
    expect(deps.deleteOAuthToken).not.toHaveBeenCalled()
  })
})
