import { describe, expect, test, vi } from 'vitest'

import type { OidcLinkRecord, OidcProviderInput, OidcProviderRecord } from './central-oidc.ts'

import { createLoginMethodCounter } from './login-methods.ts'
import {
  createOidcProviderAdmin,
  DYNAMIC_PROVIDER_EDIT_ERROR,
  oidcRedirectUri,
  SHOW_ON_LOGIN_CONFIGURED_ERROR,
} from './oidc-providers.ts'

const T0 = new Date('2026-11-16T10:00:00Z')
const REDIRECT = oidcRedirectUri('https://aurboda.test/api')

const record = (overrides: Partial<OidcProviderRecord> = {}): OidcProviderRecord => ({
  allow_signup: false,
  allowed_email_domains: [],
  client_id: 'client',
  client_secret: 'secret',
  client_secret_expires_at: null,
  created_at: T0,
  discovered_domains: [],
  display_name: 'Google',
  dynamic: false,
  enabled: true,
  id: 'google',
  issuer: 'https://accounts.google.com',
  last_used_at: null,
  preset: 'google',
  show_on_login: false,
  token_endpoint_auth_method: null,
  updated_at: T0,
  ...overrides,
})

const link = (username: string): OidcLinkRecord => ({
  created_at: T0,
  email: null,
  id: `id-${username}`,
  issuer: 'https://accounts.google.com',
  last_login_at: null,
  provider_display_name: 'Google',
  provider_enabled: true,
  provider_id: 'google',
  subject: `sub-${username}`,
  username,
})

const setup = ({
  providers = [record()],
  links = [] as OidcLinkRecord[],
  methods = {} as Record<string, number>,
  verifyFails = false,
} = {}) => {
  const store = {
    deleteOidcProvider: vi.fn(async () => links.length),
    getOidcProvider: vi.fn(async (id: string) => providers.find((p) => p.id === id) ?? null),
    insertOidcProvider: vi.fn(async (input: OidcProviderInput) =>
      providers.some((p) => p.id === input.id) ? null : record(input),
    ),
    listOidcLinksForProvider: vi.fn(async () => links),
    listOidcProviders: vi.fn(async () => providers),
    updateOidcProvider: vi.fn(async (id: string, fields: Partial<OidcProviderRecord>) => {
      const current = providers.find((p) => p.id === id)
      return current
        ? { ...current, ...Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)) }
        : null
    }),
  }
  const verifyIssuer = vi.fn(async () => {
    if (verifyFails) throw new Error('404')
  })
  const admin = createOidcProviderAdmin({
    allowHttp: false,
    loginMethods: async (username) => methods[username] ?? 1,
    redirectUri: REDIRECT,
    store,
    verifyIssuer,
  })
  return { admin, store, verifyIssuer }
}

describe('OIDC provider admin', () => {
  test('lists providers without the secret, with the redirect URI', async () => {
    const { admin } = setup({
      providers: [record(), record({ client_secret: '', id: 'other', preset: null })],
    })
    const listed = await admin.list()
    expect(listed[0]).toEqual({
      allow_signup: false,
      allowed_email_domains: [],
      client_id: 'client',
      client_secret_set: true,
      created_at: T0.toISOString(),
      display_name: 'Google',
      dynamic: false,
      enabled: true,
      id: 'google',
      issuer: 'https://accounts.google.com',
      preset: 'google',
      redirect_uri: 'https://aurboda.test/api/auth/oidc/callback',
      show_on_login: false,
      updated_at: T0.toISOString(),
    })
    expect(listed[1].client_secret_set).toBe(false)
    expect(JSON.stringify(listed)).not.toContain('secret"')
  })

  test('add checks the issuer by discovery and fills the defaults', async () => {
    const { admin, store, verifyIssuer } = setup({ providers: [] })
    const result = await admin.add({
      client_id: 'c',
      client_secret: 's',
      display_name: 'Keycloak',
      id: 'keycloak',
      issuer: 'https://sso.example.com/realms/main',
    })
    expect(verifyIssuer).toHaveBeenCalledWith('https://sso.example.com/realms/main', 'c', 's')
    expect(store.insertOidcProvider).toHaveBeenCalledWith({
      allow_signup: false,
      allowed_email_domains: [],
      client_id: 'c',
      client_secret: 's',
      display_name: 'Keycloak',
      enabled: true,
      id: 'keycloak',
      issuer: 'https://sso.example.com/realms/main',
      preset: null,
    })
    expect(result).toMatchObject({ ok: true, provider: { client_secret_set: true, id: 'keycloak' } })
  })

  test('add refuses an http issuer, an issuer that is not OIDC, and a taken id', async () => {
    const body = { client_id: 'c', client_secret: 's', display_name: 'X', id: 'google' }
    expect(await setup({ providers: [] }).admin.add({ ...body, issuer: 'http://sso.example.com' })).toEqual({
      error: 'The issuer must be an https URL',
      ok: false,
      status: 400,
    })
    expect(
      await setup({ providers: [], verifyFails: true }).admin.add({ ...body, issuer: 'https://example.com' }),
    ).toMatchObject({
      error: expect.stringContaining('did not answer as an OpenID Connect issuer'),
      status: 400,
    })
    expect(await setup().admin.add({ ...body, issuer: 'https://accounts.google.com' })).toMatchObject({
      ok: false,
      status: 409,
    })
  })

  test('update keeps an omitted secret and checks only a changed issuer', async () => {
    const { admin, store, verifyIssuer } = setup()
    expect(await admin.update('google', { display_name: 'Google Workspace' })).toMatchObject({
      ok: true,
      provider: { client_secret_set: true, display_name: 'Google Workspace' },
    })
    expect(store.updateOidcProvider).toHaveBeenCalledWith('google', { display_name: 'Google Workspace' })
    expect(verifyIssuer).not.toHaveBeenCalled()
    await admin.update('google', { issuer: 'https://other.example.com' })
    expect(verifyIssuer).toHaveBeenCalledWith('https://other.example.com', 'client', 'secret')
    expect(await admin.update('nope', {})).toMatchObject({ ok: false, status: 404 })
  })

  test('update refuses a new issuer while accounts are linked, and allows the other fields', async () => {
    const { admin, store, verifyIssuer } = setup({
      links: [link('ada'), link('bob'), { ...link('ada'), id: 'id-2' }],
    })
    expect(await admin.update('google', { issuer: 'https://other.example.com' })).toEqual({
      error: expect.stringMatching(/^2 account\(s\) are linked .* would lose their sign-in/),
      ok: false,
      status: 409,
    })
    expect(verifyIssuer).not.toHaveBeenCalled()
    expect(store.updateOidcProvider).not.toHaveBeenCalled()
    expect(
      await admin.update('google', { issuer: 'https://accounts.google.com', display_name: 'G' }),
    ).toMatchObject({
      ok: true,
    })
  })

  test('delete refuses when a linked user would have no login method left, unless forced', async () => {
    const links = [link('ada'), link('bob')]
    const { admin, store } = setup({ links, methods: { ada: 1, bob: 2 } })
    expect(await admin.remove('google', false)).toMatchObject({ ok: false, status: 409, stranded_users: 1 })
    expect(store.deleteOidcProvider).not.toHaveBeenCalled()
    expect(await admin.remove('google', true)).toEqual({ ok: true, removed_links: 2, stranded_users: 1 })
  })

  test('delete goes ahead when every linked user keeps a way in', async () => {
    const { admin } = setup({ links: [link('bob')], methods: { bob: 2 } })
    expect(await admin.remove('google', false)).toEqual({ ok: true, removed_links: 1, stranded_users: 0 })
    expect(await admin.remove('nope', false)).toMatchObject({ ok: false, status: 404 })
  })

  test('delete of a provider that is turned off counts only who has nothing else', async () => {
    const off = (username: string) => ({ ...link(username), provider_enabled: false })
    const { admin } = setup({ links: [off('ada'), off('bob')], methods: { ada: 0, bob: 1 } })
    expect(await admin.remove('google', false)).toMatchObject({ ok: false, status: 409, stranded_users: 1 })
  })
})

describe('OIDC provider admin, providers found from an email', () => {
  const dynamic = () =>
    record({
      allow_signup: true,
      display_name: 'idp.example.org',
      dynamic: true,
      id: 'dyn-aaaaaaaaaaaaaaaaaaaaaaaa',
      issuer: 'https://idp.example.org',
      preset: null,
    })

  test('lists a dynamic provider as dynamic', async () => {
    const { admin } = setup({ providers: [dynamic()] })
    expect((await admin.list())[0]).toMatchObject({
      dynamic: true,
      id: 'dyn-aaaaaaaaaaaaaaaaaaaaaaaa',
      show_on_login: false,
    })
  })

  test('a dynamic provider can be shown on the login page', async () => {
    const { admin, store } = setup({ providers: [dynamic()] })
    expect(await admin.update('dyn-aaaaaaaaaaaaaaaaaaaaaaaa', { show_on_login: true })).toMatchObject({
      ok: true,
      provider: { show_on_login: true },
    })
    expect(store.updateOidcProvider).toHaveBeenCalledWith('dyn-aaaaaaaaaaaaaaaaaaaaaaaa', {
      show_on_login: true,
    })
  })

  test('show_on_login is refused for a configured provider', async () => {
    const { admin, store } = setup({ providers: [record()] })
    expect(await admin.update('google', { show_on_login: true })).toEqual({
      error: SHOW_ON_LOGIN_CONFIGURED_ERROR,
      ok: false,
      status: 400,
    })
    expect(store.updateOidcProvider).not.toHaveBeenCalled()
  })

  test('a dynamic provider can be enabled or disabled', async () => {
    const { admin, store } = setup({ providers: [dynamic()] })
    expect(await admin.update('dyn-aaaaaaaaaaaaaaaaaaaaaaaa', { enabled: false })).toMatchObject({
      ok: true,
      provider: { enabled: false },
    })
    expect(store.updateOidcProvider).toHaveBeenCalledWith('dyn-aaaaaaaaaaaaaaaaaaaaaaaa', { enabled: false })
  })

  test.each([
    { display_name: 'Mine' },
    { allowed_email_domains: ['example.org'] },
    { client_secret: 'x' },
    { enabled: true, issuer: 'https://other.example' },
    { allow_signup: false },
  ])('changing anything else on a dynamic provider is a 400: %o', async (body) => {
    const { admin, store } = setup({ providers: [dynamic()] })
    expect(await admin.update('dyn-aaaaaaaaaaaaaaaaaaaaaaaa', body)).toEqual({
      error: DYNAMIC_PROVIDER_EDIT_ERROR,
      ok: false,
      status: 400,
    })
    expect(store.updateOidcProvider).not.toHaveBeenCalled()
  })

  test('a dynamic provider can be deleted', async () => {
    const { admin } = setup({ providers: [dynamic()] })
    expect(await admin.remove('dyn-aaaaaaaaaaaaaaaaaaaaaaaa', false)).toMatchObject({ ok: true })
  })

  test('add refuses an id that starts with dyn-', async () => {
    const { admin, store, verifyIssuer } = setup({ providers: [] })
    expect(
      await admin.add({
        client_id: 'c',
        client_secret: 's',
        display_name: 'Sneaky',
        id: 'dyn-mine',
        issuer: 'https://sso.example.com',
      }),
    ).toMatchObject({ ok: false, status: 400 })
    expect(verifyIssuer).not.toHaveBeenCalled()
    expect(store.insertOidcProvider).not.toHaveBeenCalled()
  })
})

describe('createLoginMethodCounter', () => {
  test('counts a usable password, the passkeys and the links', async () => {
    const count = createLoginMethodCounter({
      countEnabledOidcLinks: async () => 1,
      countPasskeys: async () => 2,
      getPasswordLogin: async (u) => u === 'ada',
    })
    expect(await count('ada')).toBe(4)
    expect(await count('bob')).toBe(3)
  })
})
