import type { AxiosInstance } from 'axios'
import type { Request, Response } from 'express'

import { describe, expect, it, vi } from 'vitest'

import type { OAuthToken, SyncState } from '../../db/types.ts'

vi.mock('../../db/index.ts', () => ({
  clearSyncAuthFailures: vi.fn(),
  deleteOAuthToken: vi.fn(),
  getOAuthToken: vi.fn(),
  getSyncState: vi.fn(),
  initializeSchema: vi.fn(),
  insertAuditLog: vi.fn(),
  markOAuthTokenRefused: vi.fn(),
  resetSyncState: vi.fn(),
  schemaInitialized: vi.fn(),
  upsertOAuthToken: vi.fn(),
  upsertSyncState: vi.fn(),
}))
vi.mock('../../services/central-db.ts', () => ({ getCentralDb: vi.fn() }))

import { signOAuthState } from '../../services/signed-oauth-state.ts'
import {
  createWithingsHttp,
  isWithingsAuthFailure,
  isWithingsRateLimit,
  WITHINGS_NOTIFY_APPLIS,
  isWithingsApiError,
  withingsClient,
  withingsNotifyToken,
  withingsUserNotifyUrl,
} from './client.ts'

const NOW = new Date('2026-12-19T10:00:00Z')
const credentials = { clientId: 'withings-id', clientSecret: 'withings-secret' }
const API = 'https://api.example.test/api'
const NOTIFY = `${API}/webhooks/withings`
const ALICE_TOKEN = withingsNotifyToken(credentials.clientSecret, 'alice')
const ALICE_NOTIFY = `${NOTIFY}?token=${ALICE_TOKEN}`

const ok = (body: unknown = {}) => ({ data: { body, status: 0 } })
const failed = (status: number, error?: string) => ({ data: { error, status } })

const tokenBody = (overrides: Record<string, unknown> = {}) => ({
  access_token: 'access-new',
  expires_in: 10800,
  refresh_token: 'refresh-new',
  scope: 'user.metrics,user.info',
  token_type: 'Bearer',
  userid: 1234567,
  ...overrides,
})

const live: OAuthToken = {
  access_token: 'access-old',
  expires_at: new Date('2026-12-19T12:00:00Z'),
  provider: 'withings',
  refresh_token: 'refresh-old',
}

const expiring: OAuthToken = { ...live, expires_at: new Date('2026-12-19T10:01:00Z') }

const formOf = (call: unknown[]) => Object.fromEntries(call[1] as URLSearchParams)

const makeClient = (
  options: {
    configured?: boolean
    grant?: OAuthToken | null
    mapped?: boolean
    post?: ReturnType<typeof vi.fn>
    pushState?: SyncState | null
  } = {},
) => {
  let pushState = options.pushState ?? null
  let grant = options.grant ?? null
  const deps = {
    auditInfo: vi.fn(async () => {}),
    auditWarn: vi.fn(async () => {}),
    clearSyncAuthFailures: vi.fn(async () => {}),
    deleteOAuthToken: vi.fn(async () => true),
    deleteUserMappingByUsername: vi.fn(async () => true),
    ensureUserSchema: vi.fn(async () => {}),
    getOAuthToken: vi.fn(async () => grant),
    getSyncState: vi.fn(async () => pushState),
    getWithingsUserIdByUsername: vi.fn(async () => (options.mapped === false ? null : '1234567')),
    http: { post: options.post ?? vi.fn() } as unknown as AxiosInstance,
    markOAuthTokenRefused: vi.fn(async () => {}),
    now: () => NOW,
    resetSyncState: vi.fn(async () => {}),
    upsertOAuthToken: vi.fn(async (_user: string, token: OAuthToken) => {
      grant = token
    }),
    upsertSyncState: vi.fn(async (_user: string, state: SyncState) => {
      pushState = { ...state, updated_at: NOW }
    }),
    upsertUserMapping: vi.fn(async () => {}),
  }
  const client = withingsClient(async () => (options.configured === false ? null : credentials), API, deps)
  return { client, deps, post: deps.http.post as ReturnType<typeof vi.fn> }
}

const stateFor = (user: string) =>
  signOAuthState({ provider: 'withings', user }, credentials.clientSecret, NOW)

describe('getAuthorizeUrl', () => {
  it('sends the browser to Withings with the scopes, redirect URI and a signed state', async () => {
    const { client } = makeClient()
    const json = vi.fn()
    await client.getAuthorizeUrl({ user: 'alice' } as Request, { json } as unknown as Response)
    const url = new URL(json.mock.calls[0][0].url)
    expect(url.origin + url.pathname).toBe('https://account.withings.com/oauth2_user/authorize2')
    expect(url.searchParams.get('scope')).toBe('user.metrics,user.info')
    expect(url.searchParams.get('redirect_uri')).toBe(`${API}/auth/withingscb`)
    expect(url.searchParams.get('client_id')).toBe('withings-id')
    expect(url.searchParams.get('response_type')).toBe('code')
    expect(url.searchParams.get('state')).toMatch(/\./)
  })

  it('answers 400 when the server has no Withings credentials', async () => {
    const { client } = makeClient({ configured: false })
    const json = vi.fn()
    const status = vi.fn(() => ({ json }))
    await client.getAuthorizeUrl({ user: 'alice' } as Request, { status } as unknown as Response)
    expect(status).toHaveBeenCalledWith(400)
  })
})

describe('authCb', () => {
  it('hands the code and state to the Withings page', async () => {
    const { client } = makeClient()
    const redirect = vi.fn()
    const state = stateFor('alice')
    await client.authCb(
      { query: { code: 'c0de', state } } as unknown as Request,
      {
        redirect,
      } as unknown as Response,
    )
    expect(redirect.mock.calls[0][0]).toBe(
      `/data-sources/withings?${new URLSearchParams({ withings_code: 'c0de', withings_state: state })}`,
    )
  })

  it('refuses a tampered state', async () => {
    const { client } = makeClient()
    const redirect = vi.fn()
    await client.authCb(
      { query: { code: 'c0de', state: 'x.y' } } as unknown as Request,
      {
        redirect,
      } as unknown as Response,
    )
    expect(redirect).toHaveBeenCalledWith('/data-sources/withings?error=invalid_state')
  })
})

describe('complete', () => {
  it('refuses a state started by another user and audits it', async () => {
    const { client, deps, post } = makeClient()
    await expect(client.complete('bob', 'c0de', stateFor('alice'))).resolves.toEqual({
      ok: false,
      reason: 'wrong_user',
    })
    expect(deps.auditWarn).toHaveBeenCalledWith('bob', 'auth', expect.stringContaining('another account'))
    expect(post).not.toHaveBeenCalled()
  })

  it('refuses an invalid state', async () => {
    const { client } = makeClient()
    await expect(client.complete('alice', 'c0de', 'nope')).resolves.toEqual({
      ok: false,
      reason: 'invalid_state',
    })
  })

  it('answers auth_failed and audits without secrets when Withings refuses the code', async () => {
    const post = vi.fn().mockResolvedValue(failed(503, 'Invalid Params: invalid code'))
    const { client, deps } = makeClient({ post })
    await expect(client.complete('alice', 'c0de', stateFor('alice'))).resolves.toEqual({
      ok: false,
      reason: 'auth_failed',
    })
    expect(deps.upsertOAuthToken).not.toHaveBeenCalled()
    const [, , message, details] = deps.auditWarn.mock.calls[0] as unknown as [
      string,
      string,
      string,
      { error: string },
    ]
    expect(message).toBe('Withings OAuth connection failed')
    expect(details.error).toContain('503')
    expect(details.error).not.toContain('withings-secret')
  })

  it('stores the grant, maps the string user id and subscribes every appli', async () => {
    const post = vi.fn().mockResolvedValueOnce(ok(tokenBody())).mockResolvedValue(ok())
    const { client, deps } = makeClient({ post })
    await expect(client.complete('alice', 'c0de', stateFor('alice'))).resolves.toEqual({ ok: true })

    expect(post.mock.calls[0][0]).toBe('https://wbsapi.withings.net/v2/oauth2')
    expect(formOf(post.mock.calls[0])).toEqual({
      action: 'requesttoken',
      client_id: 'withings-id',
      client_secret: 'withings-secret',
      code: 'c0de',
      grant_type: 'authorization_code',
      redirect_uri: `${API}/auth/withingscb`,
    })
    expect(deps.upsertOAuthToken).toHaveBeenCalledWith('alice', {
      access_token: 'access-new',
      expires_at: new Date('2026-12-19T13:00:00Z'),
      provider: 'withings',
      refresh_token: 'refresh-new',
      scopes: ['user.metrics', 'user.info'],
    })
    expect(deps.upsertUserMapping).toHaveBeenCalledWith('1234567', 'alice')
    expect(deps.clearSyncAuthFailures).toHaveBeenCalledWith('alice', ['withings'])

    const subscribes = post.mock.calls.slice(1).map(formOf)
    expect(subscribes.map((form) => Number(form.appli))).toEqual([...WITHINGS_NOTIFY_APPLIS])
    expect(subscribes[0]).toMatchObject({ action: 'subscribe', callbackurl: ALICE_NOTIFY })
    expect(new Set(subscribes.map((form) => form.callbackurl))).toEqual(new Set([ALICE_NOTIFY]))
    expect(deps.upsertSyncState).toHaveBeenLastCalledWith(
      'alice',
      expect.objectContaining({ provider: 'withings_push', status: 'idle' }),
    )
  })

  it('keeps the connection when the subscription is refused, and records why', async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce(ok(tokenBody({ userid: '42' })))
      .mockResolvedValue(failed(293, 'Callback URL is not reachable'))
    const { client, deps } = makeClient({ post })
    await expect(client.complete('alice', 'c0de', stateFor('alice'))).resolves.toEqual({ ok: true })
    expect(deps.upsertUserMapping).toHaveBeenCalledWith('42', 'alice')
    expect(deps.auditWarn).toHaveBeenCalledWith(
      'alice',
      'sync',
      'Withings push subscription failed',
      expect.objectContaining({ callback_url: NOTIFY }),
    )
    await expect(client.getPushStatus('alice')).resolves.toMatchObject({
      error: expect.stringContaining('not reachable'),
      status: 'failed',
    })
  })
})

describe('getAccessToken', () => {
  it('answers a token that is still fresh without asking Withings', async () => {
    const { client, post } = makeClient({ grant: live })
    await expect(client.getAccessToken('alice')).resolves.toBe('access-old')
    expect(post).not.toHaveBeenCalled()
  })

  it('refreshes a token about to expire and stores the rotated refresh token', async () => {
    const post = vi.fn().mockResolvedValue(ok(tokenBody()))
    const { client, deps } = makeClient({ grant: expiring, post })
    await expect(client.getAccessToken('alice')).resolves.toBe('access-new')
    expect(formOf(post.mock.calls[0])).toMatchObject({
      action: 'requesttoken',
      grant_type: 'refresh_token',
      refresh_token: 'refresh-old',
    })
    expect(deps.upsertOAuthToken).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ access_token: 'access-new', refresh_token: 'refresh-new' }),
    )
  })

  it('shares one refresh between concurrent callers', async () => {
    const post = vi.fn().mockResolvedValue(ok(tokenBody()))
    const { client } = makeClient({ grant: expiring, post })
    await Promise.all([client.getAccessToken('alice'), client.getAccessToken('alice')])
    expect(post).toHaveBeenCalledTimes(1)
  })

  it('marks the grant refused when Withings turns the refresh token down', async () => {
    const post = vi.fn().mockResolvedValue(failed(401, 'invalid refresh_token'))
    const { client, deps } = makeClient({ grant: expiring, post })
    expect(isWithingsApiError(await client.getAccessToken('alice').catch((e: unknown) => e))).toBe(true)
    expect(deps.markOAuthTokenRefused).toHaveBeenCalledWith('alice', 'withings', 'refresh-old')
  })

  it('does not mark the grant refused on a transient failure', async () => {
    const post = vi.fn().mockResolvedValue(failed(2554, 'Unknown error'))
    const { client, deps } = makeClient({ grant: expiring, post })
    await expect(client.getAccessToken('alice')).rejects.toThrow()
    expect(deps.markOAuthTokenRefused).not.toHaveBeenCalled()
  })

  it('throws when Withings is not connected', async () => {
    const { client } = makeClient({ grant: { access_token: '', provider: 'withings' } })
    await expect(client.getAccessToken('alice')).rejects.toThrow('not connected')
  })
})

describe('getMeasureGroups', () => {
  const group = (grpid: number) => ({ category: 1, date: 1766130000, grpid, measures: [] })

  it('follows more/offset until Withings has no more', async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce(ok({ measuregrps: [group(1)], more: 1, offset: 1 }))
      .mockResolvedValueOnce(ok({ measuregrps: [group(2)], more: true, offset: 2 }))
      .mockResolvedValueOnce(ok({ measuregrps: [group(3)], more: 0 }))
    const { client } = makeClient({ post })
    const groups = await client.getMeasureGroups('tok', { lastupdate: 1766000000 }, [1, 6])
    expect(groups.map((g) => g.grpid)).toEqual([1, 2, 3])
    expect(post.mock.calls[0][2].headers.Authorization).toBe('Bearer tok')
    expect(formOf(post.mock.calls[0])).toEqual({
      action: 'getmeas',
      category: '1',
      lastupdate: '1766000000',
      meastypes: '1,6',
    })
    expect(formOf(post.mock.calls[1]).offset).toBe('1')
    expect(formOf(post.mock.calls[2]).offset).toBe('2')
  })

  it('maps status 601 to a rate limit and 401 to an auth failure', async () => {
    const limited = makeClient({ post: vi.fn().mockResolvedValue(failed(601)) })
    const limitError = await limited.client.getMeasureGroups('tok', { lastupdate: 0 }, [1]).catch((e) => e)
    expect(isWithingsRateLimit(limitError)).toBe(true)

    const refused = makeClient({ post: vi.fn().mockResolvedValue(failed(401)) })
    const authError = await refused.client.getMeasureGroups('tok', { lastupdate: 0 }, [1]).catch((e) => e)
    expect(isWithingsAuthFailure(authError)).toBe(true)
    expect(isWithingsRateLimit(authError)).toBe(false)
  })

  it('gives up on a list that never ends', async () => {
    let offset = 0
    const post = vi.fn(async () => ok({ measuregrps: [], more: 1, offset: ++offset }))
    const { client } = makeClient({ post })
    const error = await client.getMeasureGroups('tok', { lastupdate: 0 }, [1]).catch((e: unknown) => e)
    expect(error).toMatchObject({ message: 'Withings kept paging past 500 pages', status: -1 })
    expect(post).toHaveBeenCalledTimes(500)
  })
})

describe('disconnect', () => {
  it('revokes every appli, tolerating refusals, then drops the mapping, the grant and the push state', async () => {
    const post = vi.fn().mockResolvedValueOnce(failed(294)).mockResolvedValue(ok())
    const { client, deps } = makeClient({ grant: live, post })
    await client.disconnect('alice')
    expect(post.mock.calls.map(formOf).map((f) => [f.action, Number(f.appli)])).toEqual(
      WITHINGS_NOTIFY_APPLIS.map((appli) => ['revoke', appli]),
    )
    expect(new Set(post.mock.calls.map(formOf).map((f) => f.callbackurl))).toEqual(new Set([ALICE_NOTIFY]))
    expect(deps.deleteUserMappingByUsername).toHaveBeenCalledWith('alice')
    expect(deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'withings')
    expect(deps.resetSyncState).toHaveBeenCalledWith('alice', 'withings_push')
  })

  it('disconnects locally even when the token cannot be refreshed', async () => {
    const post = vi.fn().mockRejectedValue(new Error('network down'))
    const { client, deps } = makeClient({ grant: expiring, post })
    await client.disconnect('alice')
    expect(deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'withings')
    expect(deps.deleteUserMappingByUsername).toHaveBeenCalledWith('alice')
  })
})

describe('verifyGrant', () => {
  it('answers refused and marks the grant when Withings turns the refresh down', async () => {
    const post = vi.fn().mockResolvedValue(failed(401))
    const { client, deps } = makeClient({ grant: live, post })
    await expect(client.verifyGrant('alice')).resolves.toBe('refused')
    expect(deps.markOAuthTokenRefused).toHaveBeenCalled()
  })

  it('answers ok when Withings still refreshes the grant', async () => {
    const post = vi.fn().mockResolvedValue(ok(tokenBody()))
    const { client } = makeClient({ grant: live, post })
    await expect(client.verifyGrant('alice')).resolves.toBe('ok')
  })
})

describe('ensurePush', () => {
  it('does nothing when the subscription was checked within a day', async () => {
    const { client, post } = makeClient({
      grant: live,
      pushState: {
        data_type: 'notify',
        provider: 'withings_push',
        status: 'idle',
        updated_at: new Date('2026-12-19T01:00:00Z'),
      },
    })
    await client.ensurePush('alice')
    expect(post).not.toHaveBeenCalled()
  })

  it('subscribes again when the list lacks one of ours', async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce(ok({ profiles: [{ appli: 1, callbackurl: ALICE_NOTIFY }] }))
      .mockResolvedValue(ok())
    const { client } = makeClient({ grant: live, post })
    await client.ensurePush('alice')
    expect(post.mock.calls.map(formOf).map((f) => f.action)).toEqual([
      'list',
      ...WITHINGS_NOTIFY_APPLIS.map(() => 'subscribe'),
    ])
  })

  it('only records the check when every appli is subscribed', async () => {
    const post = vi
      .fn()
      .mockResolvedValue(
        ok({ profiles: WITHINGS_NOTIFY_APPLIS.map((appli) => ({ appli, callbackurl: ALICE_NOTIFY })) }),
      )
    const { client, deps } = makeClient({ grant: live, post })
    await client.ensurePush('alice')
    expect(post).toHaveBeenCalledTimes(1)
    expect(deps.upsertSyncState).toHaveBeenCalledWith('alice', expect.objectContaining({ status: 'idle' }))
  })
})

describe('ensurePush cleanup', () => {
  it('revokes our subscriptions whose URL is not the current one, and leaves those of others', async () => {
    const old = withingsUserNotifyUrl(API, 'earlier-secret', 'alice')
    const post = vi
      .fn()
      .mockResolvedValueOnce(
        ok({
          profiles: [
            { appli: 1, callbackurl: old },
            { appli: 4, callbackurl: NOTIFY },
            { appli: 1, callbackurl: 'https://other.example.test/webhooks/withings' },
            { appli: 2, callbackurl: `${NOTIFY}-other?token=x` },
          ],
        }),
      )
      .mockResolvedValueOnce(failed(294))
      .mockResolvedValue(ok())
    const { client } = makeClient({ grant: live, post })
    await client.ensurePush('alice')
    const forms = post.mock.calls.map(formOf)
    expect(forms.filter((f) => f.action === 'revoke').map((f) => [Number(f.appli), f.callbackurl])).toEqual([
      [1, old],
      [4, NOTIFY],
    ])
    const subscribes = forms.filter((f) => f.action === 'subscribe')
    expect(subscribes.map((f) => [Number(f.appli), f.callbackurl])).toEqual(
      WITHINGS_NOTIFY_APPLIS.map((appli) => [appli, ALICE_NOTIFY]),
    )
  })

  it('passes over a listed profile without a callback URL', async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce(
        ok({
          profiles: [
            { appli: 1, callbackurl: null },
            { appli: 1 },
            { appli: 1, callbackurl: 7 },
            ...WITHINGS_NOTIFY_APPLIS.map((appli) => ({ appli, callbackurl: ALICE_NOTIFY })),
          ],
        }),
      )
      .mockResolvedValue(ok())
    const { client } = makeClient({ grant: live, post })
    await client.ensurePush('alice')
    expect(post).toHaveBeenCalledTimes(1)
    await expect(client.getPushStatus('alice')).resolves.toMatchObject({ status: 'subscribed' })
  })

  it('revokes a stale subscription beside a complete current set without subscribing again', async () => {
    const post = vi
      .fn()
      .mockResolvedValueOnce(
        ok({
          profiles: [
            { appli: 1, callbackurl: NOTIFY },
            ...WITHINGS_NOTIFY_APPLIS.map((appli) => ({ appli, callbackurl: ALICE_NOTIFY })),
          ],
        }),
      )
      .mockResolvedValue(ok())
    const { client } = makeClient({ grant: live, post })
    await client.ensurePush('alice')
    expect(post.mock.calls.map(formOf).map((f) => f.action)).toEqual(['list', 'revoke'])
  })
})

describe('two Aurboda users on one Withings account', () => {
  const TEXT =
    'Another Aurboda account connected this Withings account later and receives its notifications. This account syncs on the schedule; reconnect Withings here to move them.'

  it('the user without the mapping calls nothing at Withings, on the daily check or a manual retry', async () => {
    const { client, deps, post } = makeClient({ grant: expiring, mapped: false })
    await client.ensurePush('alice')
    await expect(client.getPushStatus('alice')).resolves.toMatchObject({ error: TEXT, status: 'failed' })
    await client.ensurePush('alice')
    expect(deps.upsertSyncState).toHaveBeenCalledTimes(1)

    await expect(client.subscribePush('alice')).resolves.toMatchObject({ error: TEXT, status: 'failed' })
    expect(post).not.toHaveBeenCalled()
  })

  it("the mapped user's check revokes the other user's URL and keeps their own", async () => {
    const bobs = withingsUserNotifyUrl(API, credentials.clientSecret, 'bob')
    const profiles = WITHINGS_NOTIFY_APPLIS.flatMap((appli) => [
      { appli, callbackurl: bobs },
      { appli, callbackurl: ALICE_NOTIFY },
    ])
    const post = vi.fn().mockResolvedValueOnce(ok({ profiles })).mockResolvedValue(ok())
    const { client } = makeClient({ grant: live, post })
    await client.ensurePush('alice')
    const forms = post.mock.calls.map(formOf)
    expect(forms.map((f) => f.action)).toEqual(['list', ...WITHINGS_NOTIFY_APPLIS.map(() => 'revoke')])
    expect(new Set(forms.slice(1).map((f) => f.callbackurl))).toEqual(new Set([bobs]))
    await expect(client.getPushStatus('alice')).resolves.toMatchObject({ status: 'subscribed' })
  })

  it('has the mapping saved before it subscribes at connect', async () => {
    const post = vi.fn().mockResolvedValueOnce(ok(tokenBody())).mockResolvedValue(ok())
    const { client, deps } = makeClient({ post })
    await client.complete('alice', 'c0de', stateFor('alice'))
    expect(deps.upsertUserMapping.mock.invocationCallOrder[0]).toBeLessThan(
      deps.getWithingsUserIdByUsername.mock.invocationCallOrder[0],
    )
  })
})

describe('notify token', () => {
  it('depends on both the client secret and the user', () => {
    const token = withingsNotifyToken('secret', 'alice')
    expect(token).toMatch(/^[\w-]{32}$/)
    expect(withingsNotifyToken('secret', 'alice')).toBe(token)
    expect(withingsNotifyToken('secret', 'bob')).not.toBe(token)
    expect(withingsNotifyToken('other', 'alice')).not.toBe(token)
  })

  it('keeps the callback URL within the 255 characters Withings takes', () => {
    const url = withingsUserNotifyUrl('https://aurboda.example.com/api', 'secret', 'alice')
    expect(url).toMatch(/^https:\/\/aurboda\.example\.com\/api\/webhooks\/withings\?token=[\w-]{32}$/)
    expect(url.length).toBeLessThanOrEqual(255)
  })

  it('is valid only for its own user', async () => {
    const { client } = makeClient()
    await expect(client.isNotifyTokenValid('alice', ALICE_TOKEN)).resolves.toBe(true)
    await expect(client.isNotifyTokenValid('bob', ALICE_TOKEN)).resolves.toBe(false)
    await expect(client.isNotifyTokenValid('alice', 'x'.repeat(32))).resolves.toBe(false)
    await expect(client.isNotifyTokenValid('alice', `${ALICE_TOKEN}x`)).resolves.toBe(false)
    await expect(client.isNotifyTokenValid('alice', undefined)).resolves.toBe(false)
  })

  it('is never valid while the server has no Withings credentials', async () => {
    const { client } = makeClient({ configured: false })
    await expect(client.isNotifyTokenValid('alice', ALICE_TOKEN)).resolves.toBe(false)
  })

  it('reaches neither the audit log nor the push status, also when Withings echoes it', async () => {
    const post = vi.fn(async (_url: string, form: URLSearchParams) =>
      failed(293, `Bad callback ${form.get('callbackurl')} (${ALICE_TOKEN})`),
    )
    const { client, deps } = makeClient({ grant: live, post })
    const status = await client.subscribePush('alice')
    await client.ensurePush('alice')
    await client.disconnect('alice')
    expect(status.status).toBe('failed')
    expect(status.error).toContain('Bad callback [REDACTED] ([REDACTED])')
    expect(deps.auditWarn).toHaveBeenCalledWith(
      'alice',
      'sync',
      'Withings push subscription failed',
      expect.objectContaining({ callback_url: NOTIFY }),
    )
    const recorded = JSON.stringify([
      status,
      await client.getPushStatus('alice'),
      deps.auditWarn.mock.calls,
      deps.auditInfo.mock.calls,
      deps.upsertSyncState.mock.calls,
    ])
    expect(recorded).not.toContain(ALICE_TOKEN)
  })

  it('records a failed subscription when the server has no Withings credentials', async () => {
    const { client, post } = makeClient({ configured: false, grant: live })
    await expect(client.subscribePush('alice')).resolves.toMatchObject({
      error: 'The server has no Withings app configured',
      status: 'failed',
    })
    expect(post).not.toHaveBeenCalled()
  })
})

describe('error text', () => {
  const messageFrom = async (run: () => Promise<unknown>): Promise<string> =>
    run().then(
      () => 'did not fail',
      (error: Error) => error.message,
    )

  it('holds none of the secrets of the request Withings echoes', async () => {
    const echo = vi.fn(async (_url: string, form: URLSearchParams, config: { headers: object }) =>
      failed(503, JSON.stringify([Object.fromEntries(form), config.headers])),
    )
    const refresh = makeClient({ grant: expiring, post: echo })
    const refreshMessage = await messageFrom(() => refresh.client.getAccessToken('alice'))
    expect(refreshMessage).toContain('[REDACTED]')
    expect(refreshMessage).not.toMatch(/withings-secret|refresh-old/)

    const measureMessage = await messageFrom(() =>
      makeClient({
        post: vi.fn(async () => failed(503, 'no such token bearer-t0ken')),
      }).client.getMeasureGroups('bearer-t0ken', { lastupdate: 0 }, [1]),
    )
    expect(measureMessage).toBe('Withings status 503 — no such token [REDACTED]')

    const complete = makeClient({
      post: vi.fn(async (_url: string, form: URLSearchParams) =>
        failed(503, `code ${form.get('code')} secret ${form.get('client_secret')}`),
      ),
    })
    await complete.client.complete('alice', 'c0de', stateFor('alice'))
    expect(JSON.stringify(complete.deps.auditWarn.mock.calls)).toContain(
      'Withings status 503 — code [REDACTED] secret [REDACTED]',
    )
  })

  it('is one line of at most 200 characters, with no part of a secret at the cut', async () => {
    const text = `a\nb\u0000${'x'.repeat(186)}bearer-t0ken${'y'.repeat(300)}`
    const { client } = makeClient({ post: vi.fn(async () => failed(503, text)) })
    const message = await messageFrom(() => client.getMeasureGroups('bearer-t0ken', { lastupdate: 0 }, [1]))
    const shown = message.replace('Withings status 503 — ', '')
    expect(shown).toHaveLength(200)
    expect(shown.startsWith('a b x')).toBe(true)
    expect(shown.endsWith('x[REDACTED]')).toBe(true)
  })
})

describe('HTTP client', () => {
  it('bounds the time, the size and the redirects of a call', () => {
    expect(createWithingsHttp().defaults).toMatchObject({
      maxContentLength: 20 * 1024 * 1024,
      maxRedirects: 0,
      timeout: 30_000,
    })
  })
})
