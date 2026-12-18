import { describe, expect, test, vi } from 'vitest'

import type { OidcProviderInput, OidcProviderRecord } from './central-oidc.ts'
import type { GuardedFetchInit } from './guarded-fetch.ts'
import type { OidcRegistration } from './oidc-client.ts'
import type { TokenBucketLimiter } from './rate-limit.ts'

import {
  createOidcDiscovery,
  dynamicIssuerProblem,
  dynamicProviderId,
  emailDomain,
  issuerFromWebfinger,
  ISSUER_CACHE_TTL_MS,
  REGISTRATION_FAILURE_TTL_MS,
  WEBFINGER_ISSUER_REL,
  webfingerUrl,
} from './oidc-discovery.ts'

const T0 = new Date('2026-11-20T10:00:00Z')

describe('emailDomain', () => {
  test.each([
    ['ada@Example.COM', 'example.com'],
    [' ada@sub.example.org ', 'sub.example.org'],
    ['a@b@example.com', 'example.com'],
    ['ada@bücher.example', 'xn--bcher-kva.example'],
  ])('%s → %s', (email, domain) => {
    expect(emailDomain(email)).toBe(domain)
  })

  test.each([
    'no-at-sign',
    '@example.com',
    'ada@',
    'ada@localhost',
    'ada@127.0.0.1',
    'ada@1.2.3',
    'ada@[::1]',
    'ada@example.com:8080',
    'ada@example.com/path',
    'ada@exa mple.com',
    `ada@${'a'.repeat(250)}.com`,
    'ada@-bad.example',
  ])('refuses %s', (email) => {
    expect(emailDomain(email)).toBeNull()
  })
})

describe('webfingerUrl and issuerFromWebfinger', () => {
  test('asks for the OpenID issuer relation of the acct: resource', () => {
    const url = new URL(webfingerUrl('https://example.com/', 'ada+x@example.com'))
    expect(url.origin + url.pathname).toBe('https://example.com/.well-known/webfinger')
    expect(url.searchParams.get('resource')).toBe('acct:ada+x@example.com')
    expect(url.searchParams.get('rel')).toBe(WEBFINGER_ISSUER_REL)
  })

  test('takes the href of the issuer link only', () => {
    expect(
      issuerFromWebfinger({
        links: [
          { href: 'https://other', rel: 'self' },
          { href: 'https://idp.example', rel: WEBFINGER_ISSUER_REL },
        ],
      }),
    ).toBe('https://idp.example')
    expect(issuerFromWebfinger({ links: [{ href: 'https://other', rel: 'self' }] })).toBeNull()
    expect(issuerFromWebfinger({ links: [{ href: 42, rel: WEBFINGER_ISSUER_REL }] })).toBeNull()
    expect(issuerFromWebfinger({ links: 'nope' })).toBeNull()
    expect(issuerFromWebfinger(null)).toBeNull()
    expect(issuerFromWebfinger('x')).toBeNull()
  })
})

describe('dynamicIssuerProblem', () => {
  test('takes a plain https issuer, with or without a path', () => {
    expect(dynamicIssuerProblem('https://idp.example')).toBeNull()
    expect(dynamicIssuerProblem('https://idp.example/realms/x')).toBeNull()
  })

  test.each([
    ['http://idp.example', 'not https'],
    ['https://idp.example/?x=1', 'has a query'],
    ['https://idp.example/?', 'has a query'],
    ['https://idp.example/#x', 'has a fragment'],
    ['https://user:pw@idp.example', 'has credentials'],
    ['https://10.0.0.1', 'is an IP address'],
    ['https://[::1]', 'is an IP address'],
    ['javascript:alert(1)', 'not https'],
    ['not a url', 'not a URL'],
  ])('refuses %s (%s)', (issuer, problem) => {
    expect(dynamicIssuerProblem(issuer)).toBe(problem)
  })

  test('the test mode allows http on 127.0.0.1', () => {
    expect(dynamicIssuerProblem('http://127.0.0.1:4000', true)).toBeNull()
  })
})

describe('dynamicProviderId', () => {
  test('is dyn- and 24 hex characters, the same for the same issuer', () => {
    const id = dynamicProviderId('https://idp.example')
    expect(id).toMatch(/^dyn-[0-9a-f]{24}$/)
    expect(dynamicProviderId('https://idp.example')).toBe(id)
    expect(dynamicProviderId('https://idp2.example')).not.toBe(id)
  })
})

const record = (overrides: Partial<OidcProviderRecord> = {}): OidcProviderRecord => ({
  allow_signup: false,
  allowed_email_domains: [],
  client_id: 'client',
  client_secret: 'secret',
  client_secret_expires_at: null,
  created_at: T0,
  discovered_domains: [],
  display_name: 'Configured',
  dynamic: false,
  enabled: true,
  id: 'configured',
  issuer: 'https://configured.example',
  last_used_at: null,
  preset: null,
  show_on_login: false,
  token_endpoint_auth_method: null,
  updated_at: T0,
  ...overrides,
})

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', ...headers }, status })

const webfingerFor = (issuer: string) => json(200, { links: [{ href: issuer, rel: WEBFINGER_ISSUER_REL }] })

const allowAll = (): TokenBucketLimiter => ({ take: vi.fn(() => ({ allowed: true as const })) })

const setup = ({
  providers = [] as OidcProviderRecord[],
  respond = (_url: string): Response | Promise<Response> => json(404, {}),
  enabled = true,
}: {
  providers?: OidcProviderRecord[]
  respond?: (url: string) => Response | Promise<Response>
  enabled?: boolean
} = {}) => {
  const rows = [...providers]
  let clock = T0.getTime()
  let registrations = 0
  const store = {
    getDynamicOidcProviderByIssuer: vi.fn(
      async (issuer: string) => rows.find((p) => p.dynamic && p.issuer === issuer) ?? null,
    ),
    getOidcProvider: vi.fn(async (id: string) => rows.find((p) => p.id === id) ?? null),
    insertOidcProvider: vi.fn(async (input: OidcProviderInput) => {
      if (rows.some((p) => p.id === input.id || (p.dynamic && input.dynamic && p.issuer === input.issuer))) {
        return null
      }
      const inserted = record({ ...input, created_at: new Date(clock), updated_at: new Date(clock) })
      rows.push(inserted)
      return inserted
    }),
    listOidcProviders: vi.fn(async () => rows),
    noteOidcDiscovery: vi.fn(async (id: string, domain: string, at: Date) => {
      const row = rows.find((p) => p.id === id)
      if (!row) return
      row.last_used_at = at
      if (!row.discovered_domains.includes(domain)) {
        row.discovered_domains = [...row.discovered_domains, domain]
      }
    }),
    updateDynamicOidcRegistration: vi.fn(async (id: string, registration: OidcRegistration) => {
      const row = rows.find((p) => p.id === id)
      if (!row) return null
      Object.assign(row, registration, { updated_at: new Date(clock + 1) })
      return row
    }),
  }
  const fetch = vi.fn(async (url: string | URL, _init?: GuardedFetchInit) => respond(String(url)))
  const register = vi.fn(
    async (_issuer: string): Promise<OidcRegistration> => ({
      client_id: `registered-${++registrations}`,
      client_secret: 'dyn-secret',
      client_secret_expires_at: null,
      token_endpoint_auth_method: 'client_secret_basic',
    }),
  )
  const limiters = { perClient: allowAll(), perDomain: allowAll() }
  const warn = vi.fn()
  const discovery = createOidcDiscovery({
    enabled: async () => enabled,
    fetch,
    limiters,
    log: { warn },
    now: () => new Date(clock),
    register,
    store,
  })
  return {
    advance: (ms: number) => {
      clock += ms
    },
    discovery,
    fetch,
    limiters,
    register,
    rows,
    store,
  }
}

const IDP = 'https://idp.example.org'

describe('createOidcDiscovery', () => {
  test('off answers disabled and asks nobody', async () => {
    const { discovery, fetch } = setup({ enabled: false })
    expect(await discovery.discover('ada@example.org')).toEqual({ status: 'disabled' })
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a bad email is not_found without a request', async () => {
    const { discovery, fetch } = setup()
    expect(await discovery.discover('ada@127.0.0.1')).toEqual({ status: 'not_found' })
    expect(await discovery.discover('nonsense')).toEqual({ status: 'not_found' })
    expect(fetch).not.toHaveBeenCalled()
  })

  test('a WebFinger hit registers with the issuer it names and answers the new dynamic provider', async () => {
    const { discovery, fetch, register, rows } = setup({ respond: () => webfingerFor(IDP) })
    const result = await discovery.discover('Ada@Example.org', '1.2.3.4')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(fetch.mock.calls[0][0])).toBe(webfingerUrl('https://example.org', 'Ada@example.org'))
    expect(register).toHaveBeenCalledWith(IDP)
    expect(result).toMatchObject({
      provider: {
        allow_signup: true,
        allowed_email_domains: [],
        client_id: 'registered-1',
        discovered_domains: ['example.org'],
        display_name: 'idp.example.org',
        dynamic: true,
        enabled: true,
        id: dynamicProviderId(IDP),
        issuer: IDP,
        last_used_at: T0,
        preset: null,
      },
      status: 'found',
    })
    expect(rows).toHaveLength(1)
  })

  test('a WebFinger miss falls back to the domain as the issuer', async () => {
    const { discovery, register } = setup({ respond: () => json(404, {}) })
    expect(await discovery.discover('ada@example.org')).toMatchObject({
      provider: { issuer: 'https://example.org' },
      status: 'found',
    })
    expect(register).toHaveBeenCalledWith('https://example.org')
  })

  test('a WebFinger request that fails, or answers no JSON, falls back to the domain', async () => {
    const failing = setup({
      respond: () => {
        throw new Error('refused')
      },
    })
    expect(await failing.discovery.discover('ada@example.org')).toMatchObject({
      provider: { issuer: 'https://example.org' },
    })
    const garbage = setup({ respond: () => new Response('not json', { status: 200 }) })
    expect(await garbage.discovery.discover('ada@example.org')).toMatchObject({
      provider: { issuer: 'https://example.org' },
    })
  })

  test('follows up to three https redirects itself', async () => {
    const { discovery, fetch } = setup({
      respond: (url) => {
        if (url.startsWith('https://example.org/')) return json(301, {}, { location: 'https://a.example/wf' })
        if (url === 'https://a.example/wf') return json(302, {}, { location: '/wf2' })
        if (url === 'https://a.example/wf2') return webfingerFor(IDP)
        return json(404, {})
      },
    })
    expect(await discovery.discover('ada@example.org')).toMatchObject({ provider: { issuer: IDP } })
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      webfingerUrl('https://example.org', 'ada@example.org'),
      'https://a.example/wf',
      'https://a.example/wf2',
    ])
  })

  test('gives up after three redirects, and falls back', async () => {
    let n = 0
    const { discovery, fetch } = setup({
      respond: () => json(302, {}, { location: `https://loop.example/${++n}` }),
    })
    expect(await discovery.discover('ada@example.org')).toMatchObject({
      provider: { issuer: 'https://example.org' },
    })
    expect(fetch).toHaveBeenCalledTimes(4)
  })

  test('refuses a redirect to http, and falls back', async () => {
    const { discovery, fetch } = setup({
      respond: (url) =>
        url.startsWith('https://example.org/')
          ? json(302, {}, { location: 'http://idp.example/wf' })
          : webfingerFor('https://wrong.example'),
    })
    expect(await discovery.discover('ada@example.org')).toMatchObject({
      provider: { issuer: 'https://example.org' },
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  test.each([
    'http://idp.example',
    'https://idp.example/?x=1',
    'https://idp.example/#x',
    'https://u:p@idp.example',
    'https://10.1.2.3',
  ])('an issuer like %s is not_found, and nothing is registered', async (issuer) => {
    const { discovery, register } = setup({ respond: () => webfingerFor(issuer) })
    expect(await discovery.discover('ada@example.org')).toEqual({ status: 'not_found' })
    expect(register).not.toHaveBeenCalled()
  })

  test('an enabled configured provider with the issuer wins, and nothing is registered', async () => {
    const configured = record({ issuer: IDP })
    const { discovery, register, store } = setup({
      providers: [configured],
      respond: () => webfingerFor(IDP),
    })
    expect(await discovery.discover('ada@example.org')).toEqual({ provider: configured, status: 'found' })
    expect(register).not.toHaveBeenCalled()
    expect(store.noteOidcDiscovery).not.toHaveBeenCalled()
  })

  test('a disabled configured provider with the issuer is not_found', async () => {
    const { discovery, register } = setup({
      providers: [record({ enabled: false, issuer: IDP })],
      respond: () => webfingerFor(IDP),
    })
    expect(await discovery.discover('ada@example.org')).toEqual({ status: 'not_found' })
    expect(register).not.toHaveBeenCalled()
  })

  test('a disabled dynamic row is not_found and is not registered again', async () => {
    const { discovery, register } = setup({
      providers: [record({ dynamic: true, enabled: false, id: dynamicProviderId(IDP), issuer: IDP })],
      respond: () => webfingerFor(IDP),
    })
    expect(await discovery.discover('ada@example.org')).toEqual({ status: 'not_found' })
    expect(register).not.toHaveBeenCalled()
  })

  test('an existing dynamic row is reused and the domain that led to it noted', async () => {
    const existing = record({
      discovered_domains: ['example.org'],
      dynamic: true,
      id: dynamicProviderId(IDP),
      issuer: IDP,
    })
    const { discovery, register } = setup({ providers: [existing], respond: () => webfingerFor(IDP) })
    expect(await discovery.discover('bob@other.example')).toMatchObject({
      provider: { discovered_domains: ['example.org', 'other.example'], last_used_at: T0 },
      status: 'found',
    })
    expect(register).not.toHaveBeenCalled()
  })

  test('an expired registration is registered again on the same row', async () => {
    const existing = record({
      client_secret_expires_at: new Date(T0.getTime() - 1),
      dynamic: true,
      id: dynamicProviderId(IDP),
      issuer: IDP,
    })
    const { discovery, register, rows } = setup({ providers: [existing], respond: () => webfingerFor(IDP) })
    expect(await discovery.discover('ada@example.org')).toMatchObject({
      provider: { client_id: 'registered-1', id: existing.id },
      status: 'found',
    })
    expect(register).toHaveBeenCalledTimes(1)
    expect(rows).toHaveLength(1)
  })

  test('concurrent discoveries of one issuer register once', async () => {
    const { discovery, register, rows } = setup({ respond: () => webfingerFor(IDP) })
    const results = await Promise.all([
      discovery.discover('ada@example.org'),
      discovery.discover('bob@example.org'),
      discovery.discover('cy@example.org'),
    ])
    expect(results.map((r) => r.status)).toEqual(['found', 'found', 'found'])
    expect(register).toHaveBeenCalledTimes(1)
    expect(rows).toHaveLength(1)
  })

  test('an insert that loses a race reads the winning row', async () => {
    const { discovery, store, rows } = setup({ respond: () => webfingerFor(IDP) })
    const winner = record({ client_id: 'winner', dynamic: true, id: dynamicProviderId(IDP), issuer: IDP })
    store.getDynamicOidcProviderByIssuer.mockResolvedValueOnce(null)
    store.insertOidcProvider.mockImplementationOnce(async () => {
      rows.push(winner)
      return null
    })
    expect(await discovery.discover('ada@example.org')).toMatchObject({
      provider: { client_id: 'winner' },
      status: 'found',
    })
  })

  test('a failed registration is not_found and is not tried again for five minutes', async () => {
    const { discovery, register, advance } = setup({ respond: () => webfingerFor(IDP) })
    register.mockRejectedValueOnce(new Error('no registration_endpoint'))
    expect(await discovery.discover('ada@example.org')).toEqual({ status: 'not_found' })
    expect(await discovery.discover('bob@example.org')).toEqual({ status: 'not_found' })
    expect(register).toHaveBeenCalledTimes(1)
    advance(REGISTRATION_FAILURE_TTL_MS)
    expect(await discovery.discover('cy@example.org')).toMatchObject({ status: 'found' })
    expect(register).toHaveBeenCalledTimes(2)
  })

  test('caches the issuer per email for five minutes: a second call makes no request and takes no token', async () => {
    const { discovery, fetch, limiters, advance } = setup({ respond: () => webfingerFor(IDP) })
    await discovery.discover('ada@example.org', 'ip')
    await discovery.discover('ADA@example.org', 'ip')
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(limiters.perClient.take).toHaveBeenCalledTimes(1)
    expect(limiters.perDomain.take).toHaveBeenCalledTimes(1)
    advance(ISSUER_CACHE_TTL_MS)
    await discovery.discover('ada@example.org', 'ip')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  test('the per-client limit answers rate_limited before any request', async () => {
    const { discovery, fetch, limiters } = setup({ respond: () => webfingerFor(IDP) })
    vi.mocked(limiters.perClient.take).mockReturnValue({ allowed: false, retry_after_seconds: 42 })
    expect(await discovery.discover('ada@example.org', '1.2.3.4')).toEqual({
      retry_after_seconds: 42,
      status: 'rate_limited',
    })
    expect(limiters.perClient.take).toHaveBeenCalledWith('1.2.3.4')
    expect(fetch).not.toHaveBeenCalled()
  })

  test("with the domain's lookups spent, a new address still finds the domain's own provider, without WebFinger or caching", async () => {
    const origin = record({ id: 'origin', issuer: 'https://example.org' })
    const { discovery, fetch, limiters } = setup({ providers: [origin], respond: () => webfingerFor(IDP) })
    vi.mocked(limiters.perDomain.take).mockReturnValue({ allowed: false, retry_after_seconds: 7 })
    expect(await discovery.discover('ada@example.org', '1.2.3.4')).toEqual({
      provider: origin,
      status: 'found',
    })
    expect(limiters.perDomain.take).toHaveBeenCalledWith('example.org')
    expect(fetch).not.toHaveBeenCalled()
    expect(await discovery.vouchesFor(origin, 'ada@example.org')).toBe(false)

    vi.mocked(limiters.perDomain.take).mockReturnValue({ allowed: true })
    expect(await discovery.discover('ada@example.org', '1.2.3.4')).toMatchObject({
      provider: { issuer: IDP },
    })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  describe('vouchesFor', () => {
    const dyn = record({ dynamic: true, id: dynamicProviderId(IDP), issuer: IDP })

    test('true when the address leads to the issuer, false for another address of the domain that leads elsewhere', async () => {
      const { discovery, register, store } = setup({
        providers: [dyn],
        respond: (url) =>
          url.includes(encodeURIComponent('acct:ada@example.org'))
            ? webfingerFor(IDP)
            : webfingerFor('https://other.example'),
      })
      expect(await discovery.vouchesFor(dyn, 'ada@example.org')).toBe(true)
      expect(await discovery.vouchesFor(dyn, 'mallory@example.org')).toBe(false)
      expect(register).not.toHaveBeenCalled()
      expect(store.insertOidcProvider).not.toHaveBeenCalled()
      expect(store.noteOidcDiscovery).not.toHaveBeenCalled()
    })

    test('takes the per-domain limiter but not the per-client one, and is false when it is spent', async () => {
      const { discovery, fetch, limiters } = setup({ providers: [dyn], respond: () => webfingerFor(IDP) })
      vi.mocked(limiters.perDomain.take).mockReturnValue({ allowed: false, retry_after_seconds: 7 })
      expect(await discovery.vouchesFor(dyn, 'ada@example.org')).toBe(false)
      expect(limiters.perClient.take).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
    })

    test('false when the lookup fails, the switch is off or the email is bad', async () => {
      const failing = setup({
        providers: [dyn],
        respond: () => {
          throw new Error('refused')
        },
      })
      expect(await failing.discovery.vouchesFor(dyn, 'ada@example.org')).toBe(false)
      const off = setup({ enabled: false, providers: [dyn], respond: () => webfingerFor(IDP) })
      expect(await off.discovery.vouchesFor(dyn, 'ada@example.org')).toBe(false)
      expect(off.fetch).not.toHaveBeenCalled()
      const { discovery } = setup({ providers: [dyn], respond: () => webfingerFor(IDP) })
      expect(await discovery.vouchesFor(dyn, 'not-an-email')).toBe(false)
    })

    test('uses the issuer cache: one fetch for a discovery followed by vouchesFor', async () => {
      const { discovery, fetch } = setup({ providers: [dyn], respond: () => webfingerFor(IDP) })
      await discovery.discover('ada@example.org', 'ip')
      expect(await discovery.vouchesFor(dyn, 'ADA@example.org')).toBe(true)
      expect(fetch).toHaveBeenCalledTimes(1)
    })
  })

  describe('ensureRegistered', () => {
    test('passes a configured or unexpired provider through', async () => {
      const { discovery, register } = setup()
      const configured = record()
      expect(await discovery.ensureRegistered(configured)).toBe(configured)
      const fresh = record({ client_secret_expires_at: new Date(T0.getTime() + 1000), dynamic: true })
      expect(await discovery.ensureRegistered(fresh)).toBe(fresh)
      expect(register).not.toHaveBeenCalled()
    })

    test('registers an expired dynamic provider again and resolves to the updated row', async () => {
      const expired = record({
        client_secret_expires_at: T0,
        dynamic: true,
        id: dynamicProviderId(IDP),
        issuer: IDP,
      })
      const { discovery, register } = setup({ providers: [expired] })
      expect(await discovery.ensureRegistered(expired)).toMatchObject({
        client_id: 'registered-1',
        updated_at: new Date(T0.getTime() + 1),
      })
      expect(register).toHaveBeenCalledWith(IDP)
    })

    test('rejects when registering again fails', async () => {
      const expired = record({ client_secret_expires_at: T0, dynamic: true, issuer: IDP })
      const { discovery, register } = setup({ providers: [expired] })
      register.mockRejectedValueOnce(new Error('refused'))
      await expect(discovery.ensureRegistered(expired)).rejects.toThrow('refused')
    })
  })
})
