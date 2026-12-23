import type { Request, Response } from 'express'

import { describe, expect, test, vi } from 'vitest'

import type { OAuthToken } from '../db/types.ts'

import {
  createOAuth2Client,
  type OAuth2ClientDeps,
  type OAuth2ProviderSpec,
  postTokenForm,
} from './oauth2-client.ts'
import { SIGNED_STATE_MAX_AGE_MS, signOAuthState } from './signed-oauth-state.ts'

const NOW = new Date('2026-12-21T12:00:00Z')
const CREDENTIALS = { clientId: 'client-id', clientSecret: 'client-secret' }
const API = 'https://api.example.org'

const token = (overrides: Record<string, unknown> = {}) => ({
  access_token: 'access-new',
  expires_in: 3600,
  refresh_token: 'refresh-new',
  scope: 'a b',
  ...overrides,
})

const grant = (overrides: Partial<OAuthToken> = {}): OAuthToken => ({
  access_token: 'access-old',
  expires_at: new Date(NOW.getTime() + 3600_000),
  provider: 'dropbox',
  refresh_token: 'refresh-old',
  ...overrides,
})

const setup = (
  spec: Partial<OAuth2ProviderSpec> = {},
  { stored = null as OAuthToken | null, credentials = CREDENTIALS as typeof CREDENTIALS | null } = {},
) => {
  const deps: Omit<OAuth2ClientDeps, 'fetch'> = {
    auditWarn: vi.fn(async () => {}),
    clearSyncAuthFailures: vi.fn(async () => {}),
    deleteOAuthToken: vi.fn(async () => true),
    ensureUserSchema: vi.fn(async () => {}),
    getOAuthToken: vi.fn(async () => stored),
    markOAuthTokenRefused: vi.fn(async () => {}),
    now: () => NOW,
    upsertOAuthToken: vi.fn(async () => {}),
  }
  const fullSpec: OAuth2ProviderSpec = {
    authorizeUrl: 'https://provider.example/authorize',
    isRefusal: (error) => error instanceof Error && error.message === 'invalid_grant',
    label: 'Dropbox',
    provider: 'dropbox',
    scopeSeparator: ' ',
    scopes: ['a', 'b'],
    tokenRequest: vi.fn(async () => token()),
    ...spec,
  }
  return { client: createOAuth2Client(fullSpec, async () => credentials, API, deps), deps, spec: fullSpec }
}

const state = (user = 'alice') => signOAuthState({ provider: 'dropbox', user }, 'client-secret', NOW)

describe('getAuthorizeUrl', () => {
  test('names the app, the redirect, the joined scopes, the extra params and a signed state', async () => {
    const { client } = setup({ extraAuthorizeParams: { token_access_type: 'offline' }, scopeSeparator: ',' })
    const json = vi.fn()
    await client.getAuthorizeUrl({ user: 'alice' } as Request, { json } as unknown as Response)
    const url = new URL(json.mock.calls[0][0].url)
    expect(url.origin + url.pathname).toBe('https://provider.example/authorize')
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: 'client-id',
      redirect_uri: `${API}/auth/dropboxcb`,
      response_type: 'code',
      scope: 'a,b',
      token_access_type: 'offline',
    })
    expect(url.searchParams.get('state')).toMatch(/\./)
  })

  test('answers 400 without credentials', async () => {
    const { client } = setup({}, { credentials: null })
    const json = vi.fn()
    const status = vi.fn(() => ({ json }))
    await client.getAuthorizeUrl({ user: 'alice' } as Request, { status } as unknown as Response)
    expect(status).toHaveBeenCalledWith(400)
    expect(json.mock.calls[0][0].error).toContain('Dropbox not configured')
  })
})

describe('getAccessToken', () => {
  test('answers a live token without a request', async () => {
    const { client, spec } = setup({}, { stored: grant() })
    expect(await client.getAccessToken('alice')).toBe('access-old')
    expect(spec.tokenRequest).not.toHaveBeenCalled()
  })

  test('refreshes an expiring token once for concurrent callers, keeping the refresh token Dropbox left out', async () => {
    const tokenRequest = vi.fn(async () => token({ refresh_token: undefined }))
    const { client, deps } = setup(
      { tokenRequest },
      { stored: grant({ expires_at: new Date(NOW.getTime() + 30_000) }) },
    )
    const [a, b] = await Promise.all([client.getAccessToken('alice'), client.getAccessToken('alice')])
    expect([a, b]).toEqual(['access-new', 'access-new'])
    expect(tokenRequest).toHaveBeenCalledTimes(1)
    expect(tokenRequest).toHaveBeenCalledWith({
      client_id: 'client-id',
      client_secret: 'client-secret',
      grant_type: 'refresh_token',
      refresh_token: 'refresh-old',
    })
    expect(deps.upsertOAuthToken).toHaveBeenCalledWith('alice', {
      access_token: 'access-new',
      expires_at: new Date(NOW.getTime() + 3600_000),
      provider: 'dropbox',
      refresh_token: 'refresh-old',
      scopes: ['a', 'b'],
    })
  })

  test('marks the grant refused only on a refusal', async () => {
    const expiring = grant({ expires_at: new Date(NOW.getTime() - 1000) })
    const refused = setup(
      { tokenRequest: vi.fn().mockRejectedValue(new Error('invalid_grant')) },
      { stored: expiring },
    )
    await expect(refused.client.getAccessToken('alice')).rejects.toThrow('invalid_grant')
    expect(refused.deps.markOAuthTokenRefused).toHaveBeenCalledWith('alice', 'dropbox', 'refresh-old')

    const transient = setup(
      { tokenRequest: vi.fn().mockRejectedValue(new Error('503')) },
      { stored: expiring },
    )
    await expect(transient.client.getAccessToken('alice')).rejects.toThrow('503')
    expect(transient.deps.markOAuthTokenRefused).not.toHaveBeenCalled()
  })

  test('throws when not connected', async () => {
    const { client } = setup({}, { stored: grant({ access_token: '' }) })
    await expect(client.getAccessToken('alice')).rejects.toThrow('Dropbox is not connected')
  })
})

describe('complete', () => {
  test('refuses an invalid state and a state another user started', async () => {
    const { client, deps, spec } = setup()
    expect(await client.complete('alice', 'code', 'nope')).toEqual({ ok: false, reason: 'invalid_state' })
    expect(await client.complete('mallory', 'code', state())).toEqual({ ok: false, reason: 'wrong_user' })
    expect(deps.auditWarn).toHaveBeenCalledWith('mallory', 'auth', expect.stringContaining('another account'))
    expect(spec.tokenRequest).not.toHaveBeenCalled()
  })

  test('refuses an expired state, a tampered one and one of another provider', async () => {
    const { client, spec } = setup()
    const signed = (provider: string, at: Date) =>
      signOAuthState({ provider, user: 'alice' }, 'client-secret', at)
    const [payload, signature] = state('mallory').split('.')
    const tampered = `${Buffer.from(
      Buffer.from(payload, 'base64url').toString().replace('mallory', 'alice'),
    ).toString('base64url')}.${signature}`
    for (const refused of [
      signed('dropbox', new Date(NOW.getTime() - SIGNED_STATE_MAX_AGE_MS - 1)),
      tampered,
      signed('strava', NOW),
    ]) {
      expect(await client.complete('alice', 'code', refused)).toEqual({ ok: false, reason: 'invalid_state' })
    }
    expect(spec.tokenRequest).not.toHaveBeenCalled()
  })

  test('exchanges the code, links the account after storing the grant, then runs onConnected', async () => {
    const order: string[] = []
    const save = vi.fn(async () => {
      order.push('save')
    })
    const onConnected = vi.fn(async () => {
      order.push('connected')
    })
    const { client, deps } = setup({
      linkAccount: { externalId: async () => 'ext-1', save },
      onConnected,
    })
    vi.mocked(deps.upsertOAuthToken).mockImplementation(async () => {
      order.push('store')
    })
    expect(await client.complete('alice', 'the-code', state())).toEqual({ ok: true })
    expect(save).toHaveBeenCalledWith('ext-1', 'alice')
    expect(deps.clearSyncAuthFailures).toHaveBeenCalledWith('alice', ['dropbox'])
    expect(order).toEqual(['store', 'save', 'connected'])
  })

  test('a failure after the exchange revokes the token, deletes a stored grant and audits without secrets', async () => {
    const revoke = vi.fn(async () => {})
    const { client, deps } = setup({
      linkAccount: {
        externalId: async () => 'ext-1',
        save: async () => {
          throw new Error('db down client-secret')
        },
      },
      revoke,
    })
    expect(await client.complete('alice', 'the-code', state())).toEqual({ ok: false, reason: 'auth_failed' })
    expect(revoke).toHaveBeenCalledWith('access-new')
    expect(deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'dropbox')
    expect(deps.clearSyncAuthFailures).not.toHaveBeenCalled()
    expect(JSON.stringify(vi.mocked(deps.auditWarn).mock.calls)).not.toContain('client-secret')
  })

  test('a failed account lookup stores no grant', async () => {
    const { client, deps } = setup({
      linkAccount: {
        externalId: async () => {
          throw new Error('lookup failed')
        },
        save: vi.fn(),
      },
    })
    expect(await client.complete('alice', 'the-code', state())).toEqual({ ok: false, reason: 'auth_failed' })
    expect(deps.upsertOAuthToken).not.toHaveBeenCalled()
    expect(deps.deleteOAuthToken).not.toHaveBeenCalled()
  })
})

describe('disconnect', () => {
  test('revokes a live grant, deletes it and clears what the provider keeps', async () => {
    const revoke = vi.fn(async () => {})
    const onDisconnected = vi.fn(async () => {})
    const { client, deps } = setup({ onDisconnected, revoke }, { stored: grant() })
    await client.disconnect('alice')
    expect(revoke).toHaveBeenCalledWith('access-old')
    expect(deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'dropbox')
    expect(onDisconnected).toHaveBeenCalledWith('alice')
    expect(deps.clearSyncAuthFailures).toHaveBeenCalledWith('alice', ['dropbox'])
  })

  test('deletes a refused grant without asking the provider, and audits a failed revoke', async () => {
    const revoke = vi.fn(async () => {
      throw new Error('boom')
    })
    const refused = setup({ revoke }, { stored: grant({ access_token: '' }) })
    await refused.client.disconnect('alice')
    expect(revoke).not.toHaveBeenCalled()
    expect(refused.deps.deleteOAuthToken).toHaveBeenCalledWith('alice', 'dropbox')

    const failing = setup({ revoke }, { stored: grant() })
    await failing.client.disconnect('alice')
    expect(failing.deps.auditWarn).toHaveBeenCalledWith(
      'alice',
      'auth',
      'Dropbox access could not be revoked',
      {
        error: 'boom',
      },
    )
    expect(failing.deps.deleteOAuthToken).toHaveBeenCalled()
  })

  test('audits a failed revoke without the tokens or the client secret', async () => {
    const revoke = vi.fn(async (accessToken: string) => {
      throw new Error(`refused ${accessToken} access-old refresh-old client-secret`)
    })
    const { client, deps } = setup(
      { revoke },
      { stored: grant({ expires_at: new Date(NOW.getTime() - 1000) }) },
    )
    await client.disconnect('alice')
    expect(revoke).toHaveBeenCalledWith('access-new')
    expect(deps.auditWarn).toHaveBeenCalledWith('alice', 'auth', 'Dropbox access could not be revoked', {
      error: 'refused [REDACTED] [REDACTED] [REDACTED] [REDACTED]',
    })
  })

  test('deletes nothing without a grant', async () => {
    const { client, deps } = setup({}, { stored: null })
    await client.disconnect('alice')
    expect(deps.deleteOAuthToken).not.toHaveBeenCalled()
  })
})

describe('postTokenForm', () => {
  test('posts the form and answers the JSON, or throws the provider error', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify(token()), { status: 200 }))
      .mockResolvedValueOnce(new Response('nope', { status: 400 }))
    const toError = async (response: globalThis.Response) => new Error(`status ${response.status}`)
    await expect(postTokenForm(fetchFn, 'https://t.example', { code: 'c' }, toError)).resolves.toEqual(
      token(),
    )
    expect(String(fetchFn.mock.calls[0][1].body)).toBe('code=c')
    await expect(postTokenForm(fetchFn, 'https://t.example', { code: 'c' }, toError)).rejects.toThrow(
      'status 400',
    )
  })
})
