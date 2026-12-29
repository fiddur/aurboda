import { createServer, type Server } from 'node:http'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { createGuardedFetch } from './guarded-fetch.ts'
import {
  allowHttpIssuer,
  checkedAuthorizationUrl,
  createDiscoveryCache,
  createOidcClient,
  isOidcClientRefusedError,
  issuerUrlProblem,
  oidcClientRefusedError,
} from './oidc-client.ts'

describe('issuerUrlProblem', () => {
  test('takes https, and http only when allowed', () => {
    expect(issuerUrlProblem('https://accounts.google.com', false)).toBeNull()
    expect(issuerUrlProblem('http://localhost:8080/realms/x', false)).toBe('The issuer must be an https URL')
    expect(issuerUrlProblem('http://localhost:8080/realms/x', true)).toBeNull()
    expect(issuerUrlProblem('ftp://example.com', true)).toBe('The issuer must be an https URL')
    expect(issuerUrlProblem('not a url', true)).toBe('The issuer is not a URL')
  })

  test('OIDC_ALLOW_HTTP_ISSUER=true allows http', () => {
    expect(allowHttpIssuer({ OIDC_ALLOW_HTTP_ISSUER: 'true' })).toBe(true)
    expect(allowHttpIssuer({})).toBe(false)
  })
})

describe('checkedAuthorizationUrl', () => {
  test('takes https, and http only when allowed', () => {
    expect(checkedAuthorizationUrl(new URL('https://idp.example/auth?x=1'), false)).toBe(
      'https://idp.example/auth?x=1',
    )
    expect(checkedAuthorizationUrl(new URL('http://localhost/auth'), true)).toBe('http://localhost/auth')
    expect(() => checkedAuthorizationUrl(new URL('http://localhost/auth'), false)).toThrow()
  })

  test('refuses a javascript: or data: URL whatever is allowed', () => {
    expect(() => checkedAuthorizationUrl(new URL('javascript:alert(1)'), true)).toThrow()
    expect(() => checkedAuthorizationUrl(new URL('data:text/html,x'), true)).toThrow()
  })
})

describe('oidcClientRefusedError', () => {
  test('is told apart from other errors', () => {
    expect(isOidcClientRefusedError(oidcClientRefusedError(new Error('x')))).toBe(true)
    expect(isOidcClientRefusedError(new Error('x'))).toBe(false)
    expect(isOidcClientRefusedError('invalid_client')).toBe(false)
  })
})

describe('createOidcClient against a fake issuer', () => {
  let server: Server | undefined
  afterEach(async () => {
    await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
    server = undefined
  })

  const startIssuer = async (
    registration: Record<string, unknown> | null,
    authorizationEndpoint?: (issuer: string) => string,
  ) => {
    let issuer = ''
    const registered: unknown[] = []
    server = createServer((req, res) => {
      const json = (status: number, body: unknown) => {
        res.writeHead(status, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(body))
      }
      if (req.url === '/.well-known/openid-configuration') {
        return json(200, {
          authorization_endpoint: authorizationEndpoint?.(issuer) ?? `${issuer}/authorize`,
          issuer,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          token_endpoint: `${issuer}/token`,
          ...(registration ? { registration_endpoint: `${issuer}/register` } : {}),
        })
      }
      if (req.url === '/register' && req.method === 'POST') {
        let body = ''
        req.on('data', (chunk) => (body += chunk))
        req.on('end', () => {
          const asked = JSON.parse(body) as Record<string, unknown>
          registered.push(asked)
          json(201, { ...asked, ...registration })
        })
        return
      }
      json(404, {})
    })
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('no port')
    issuer = `http://127.0.0.1:${address.port}`
    return { issuer, registered }
  }

  const oidcClient = () =>
    createOidcClient({
      allowHttp: false,
      allowHttpDynamic: true,
      guardedFetch: createGuardedFetch({ allowInsecure: true }),
      redirectUri: 'https://aurboda.test/api/auth/oidc/callback',
      webHost: 'https://aurboda.test',
    })

  test('registers with the metadata Aurboda needs and reads back the client', async () => {
    const { issuer, registered } = await startIssuer({
      client_id: 'dyn-client',
      client_secret: 'dyn-secret',
      client_secret_expires_at: 2_000_000_000,
    })
    expect(await oidcClient().register(issuer)).toEqual({
      client_id: 'dyn-client',
      client_secret: 'dyn-secret',
      client_secret_expires_at: new Date(2_000_000_000 * 1000),
      token_endpoint_auth_method: 'client_secret_basic',
    })
    expect(registered).toEqual([
      {
        application_type: 'web',
        client_name: 'Aurboda',
        client_uri: 'https://aurboda.test',
        grant_types: ['authorization_code'],
        redirect_uris: ['https://aurboda.test/api/auth/oidc/callback'],
        response_types: ['code'],
        subject_type: 'public',
        token_endpoint_auth_method: 'client_secret_basic',
      },
    ])
  })

  test('a secret that never expires reads as null', async () => {
    const { issuer } = await startIssuer({ client_id: 'c', client_secret: 's', client_secret_expires_at: 0 })
    expect((await oidcClient().register(issuer)).client_secret_expires_at).toBeNull()
  })

  test('refuses an unsupported auth method, or a missing secret', async () => {
    const jwt = await startIssuer({ client_id: 'c', token_endpoint_auth_method: 'private_key_jwt' })
    await expect(oidcClient().register(jwt.issuer)).rejects.toThrow(/unsupported/)
    await new Promise<void>((resolve) => server!.close(() => resolve()))
    const noSecret = await startIssuer({ client_id: 'c' })
    await expect(oidcClient().register(noSecret.issuer)).rejects.toThrow(/no client secret/)
  })

  test('fails without a registration endpoint', async () => {
    const { issuer } = await startIssuer(null)
    await expect(oidcClient().register(issuer)).rejects.toThrow()
  })

  test('a dynamic issuer is never http unless the test flag allows it', async () => {
    const { issuer } = await startIssuer({ client_id: 'c', client_secret: 's' })
    const strict = createOidcClient({
      allowHttp: true,
      guardedFetch: createGuardedFetch({ allowInsecure: true }),
      redirectUri: 'https://aurboda.test/api/auth/oidc/callback',
      webHost: 'https://aurboda.test',
    })
    await expect(strict.register(issuer)).rejects.toThrow(/https/)
    await expect(strict.discover(issuer, 'c', 's', { dynamic: true })).rejects.toThrow(/https/)
  })

  test('sends max_age only when asked to', async () => {
    const { issuer } = await startIssuer(null)
    const provider = await oidcClient().discover(issuer, 'c', 's', { dynamic: true })
    const maxAge = async (maxAgeSeconds?: number) =>
      new URL(
        await provider.authorizationUrl({
          codeVerifier: 'v'.repeat(43),
          maxAgeSeconds,
          nonce: 'n',
          redirectUri: 'https://aurboda.test/api/auth/oidc/callback',
          state: 's',
        }),
      ).searchParams.get('max_age')
    expect(await maxAge(60)).toBe('60')
    expect(await maxAge()).toBeNull()
  })

  test('sends login_hint, and refuses an authorization endpoint that is not http(s)', async () => {
    const good = await startIssuer(null)
    const provider = await oidcClient().discover(good.issuer, 'c', 's', { dynamic: true })
    const url = new URL(
      await provider.authorizationUrl({
        codeVerifier: 'v'.repeat(43),
        loginHint: 'ada@example.com',
        nonce: 'n',
        redirectUri: 'https://aurboda.test/api/auth/oidc/callback',
        state: 's',
      }),
    )
    expect(url.searchParams.get('login_hint')).toBe('ada@example.com')
    await new Promise<void>((resolve) => server!.close(() => resolve()))

    const evil = await startIssuer(null, () => 'javascript:alert(document.cookie)')
    const evilProvider = await oidcClient().discover(evil.issuer, 'c', 's', { dynamic: true })
    await expect(
      evilProvider.authorizationUrl({
        codeVerifier: 'v'.repeat(43),
        nonce: 'n',
        redirectUri: 'https://aurboda.test/api/auth/oidc/callback',
        state: 's',
      }),
    ).rejects.toThrow(/https/i)
  })
})

describe('createDiscoveryCache', () => {
  const provider = (updatedAt: string) => ({
    client_id: 'c',
    client_secret: 's',
    dynamic: false,
    id: 'google',
    issuer: 'https://accounts.google.com',
    token_endpoint_auth_method: null,
    updated_at: new Date(updatedAt),
  })

  test('reuses a discovery for an hour, and rediscovers after it or after a change', async () => {
    let clock = 0
    const discover = vi.fn(async () => ({ authorizationUrl: vi.fn(), exchange: vi.fn() }))
    const cached = createDiscoveryCache({ discover }, () => clock)
    await cached(provider('2026-11-16T10:00:00Z'))
    await cached(provider('2026-11-16T10:00:00Z'))
    expect(discover).toHaveBeenCalledTimes(1)
    clock = 60 * 60 * 1000
    await cached(provider('2026-11-16T10:00:00Z'))
    expect(discover).toHaveBeenCalledTimes(2)
    await cached(provider('2026-11-16T11:00:00Z'))
    expect(discover).toHaveBeenCalledTimes(3)
  })

  test('passes a dynamic provider on with its auth method', async () => {
    const discover = vi.fn(async () => ({ authorizationUrl: vi.fn(), exchange: vi.fn() }))
    const cached = createDiscoveryCache({ discover }, () => 0)
    await cached({
      ...provider('2026-11-16T10:00:00Z'),
      dynamic: true,
      id: 'dyn-x',
      token_endpoint_auth_method: 'client_secret_post',
    })
    await cached(provider('2026-11-16T10:00:00Z'))
    expect(discover.mock.calls).toEqual([
      [
        'https://accounts.google.com',
        'c',
        's',
        { dynamic: true, tokenEndpointAuthMethod: 'client_secret_post' },
      ],
      ['https://accounts.google.com', 'c', 's', undefined],
    ])
  })

  test('does not keep a failed discovery', async () => {
    const discover = vi
      .fn()
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValueOnce({ authorizationUrl: vi.fn(), exchange: vi.fn() })
    const cached = createDiscoveryCache({ discover }, () => 0)
    await expect(cached(provider('2026-11-16T10:00:00Z'))).rejects.toThrow('down')
    await expect(cached(provider('2026-11-16T10:00:00Z'))).resolves.toBeDefined()
  })
})
