import { describe, expect, test, vi } from 'vitest'

import type { OidcLinkRecord, OidcProviderRecord } from './central-oidc.ts'
import type { OidcDiscoverResult } from './oidc-discovery.ts'

import { createLoginNext } from './login-next.ts'

const T0 = new Date('2026-12-18T10:00:00Z')

const provider = (overrides: Partial<OidcProviderRecord> = {}): OidcProviderRecord => ({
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

const link = (username: string, providerId: string, n: number): OidcLinkRecord => ({
  created_at: T0,
  email: `${username}@example.com`,
  id: `link-${n}`,
  issuer: `https://${providerId}.example`,
  last_login_at: null,
  provider_display_name: providerId,
  provider_enabled: true,
  provider_id: providerId,
  subject: `sub-${n}`,
  username,
})

const setup = ({
  providers = [provider(), provider({ display_name: 'Work', id: 'work', preset: null })],
  links = [] as OidcLinkRecord[],
  passwordLogin = {} as Record<string, boolean>,
  discover = async (): Promise<OidcDiscoverResult> => ({ status: 'not_found' }),
  passwordsOn = true,
  anyLeft = true,
} = {}) => {
  const store = {
    getOidcProvider: vi.fn(async (id: string) => providers.find((p) => p.id === id) ?? null),
    getPasswordLogin: vi.fn(async (username: string) => passwordLogin[username] ?? true),
    listOidcLinksForUser: vi.fn(async (username: string) => links.filter((l) => l.username === username)),
  }
  const discovery = { discover: vi.fn(discover) }
  const anyPasswordOnly = vi.fn(async () => anyLeft)
  const loginNext = createLoginNext({
    anyPasswordOnly,
    discovery,
    log: { warn: vi.fn() },
    passwordSignIn: async () => passwordsOn,
    store,
  })
  return { anyPasswordOnly, discovery, loginNext, store }
}

const google = { allow_signup: false, display_name: 'Google', id: 'google', preset: 'google' }
const work = { allow_signup: false, display_name: 'Work', id: 'work', preset: null }

describe('createLoginNext', () => {
  describe('an email', () => {
    test('with a provider found: that provider, with the typed email as login_hint', async () => {
      const found = provider({
        allow_signup: true,
        display_name: 'idp.example.org',
        dynamic: true,
        id: 'dyn-1',
      })
      const { loginNext, discovery, store } = setup({
        discover: async () => ({ provider: found, status: 'found' }),
      })
      expect(await loginNext.next(' Ada@Example.org ', '1.2.3.4')).toEqual({
        login_hint: 'Ada@Example.org',
        providers: [{ allow_signup: true, display_name: 'idp.example.org', id: 'dyn-1', preset: 'google' }],
        step: 'provider',
      })
      expect(discovery.discover).toHaveBeenCalledWith('Ada@Example.org', '1.2.3.4')
      expect(store.getPasswordLogin).not.toHaveBeenCalled()
      expect(store.listOidcLinksForUser).not.toHaveBeenCalled()
    })

    test.each<[string, () => Promise<OidcDiscoverResult>]>([
      ['not_found', async () => ({ status: 'not_found' })],
      ['disabled', async () => ({ status: 'disabled' })],
      ['rate_limited', async () => ({ retry_after_seconds: 30, status: 'rate_limited' })],
      [
        'a thrown error',
        async () => {
          throw new Error('boom')
        },
      ],
    ])('%s: no_provider, and no account is looked up', async (_name, discover) => {
      const { loginNext, store } = setup({ discover })
      expect(await loginNext.next('ada@example.org')).toEqual({ step: 'no_provider' })
      expect(store.getPasswordLogin).not.toHaveBeenCalled()
      expect(store.listOidcLinksForUser).not.toHaveBeenCalled()
    })
  })

  describe('a username', () => {
    test('with a password and linked providers: password, with the enabled ones once each', async () => {
      const { loginNext, discovery } = setup({
        links: [
          link('ada', 'google', 1),
          link('ada', 'work', 2),
          link('ada', 'google', 3),
          link('ada', 'off', 4),
        ],
        providers: [
          provider(),
          provider({ display_name: 'Work', id: 'work', preset: null }),
          provider({ enabled: false, id: 'off' }),
        ],
      })
      expect(await loginNext.next('ada')).toEqual({ providers: [google, work], step: 'password' })
      expect(discovery.discover).not.toHaveBeenCalled()
    })

    test('without a usable password but with a linked provider: provider, with no login_hint', async () => {
      const { loginNext } = setup({ links: [link('ada', 'work', 1)], passwordLogin: { ada: false } })
      expect(await loginNext.next('ada')).toEqual({ providers: [work], step: 'provider' })
    })

    test('without a password and with only a disabled provider (a passkey-only account): password, none', async () => {
      const { loginNext } = setup({
        links: [link('ada', 'off', 1)],
        passwordLogin: { ada: false },
        providers: [provider({ enabled: false, id: 'off' })],
      })
      expect(await loginNext.next('ada')).toEqual({ providers: [], step: 'password' })
    })

    test('an unknown username and a password-only account answer alike, after the same queries', async () => {
      const known = setup({ passwordLogin: { bob: true } })
      const unknown = setup()
      const bob = await known.loginNext.next('bob')
      const nobody = await unknown.loginNext.next('nobody')
      expect(bob).toEqual({ providers: [], step: 'password' })
      expect(nobody).toEqual(bob)
      expect(known.store.getPasswordLogin).toHaveBeenCalledTimes(1)
      expect(unknown.store.getPasswordLogin).toHaveBeenCalledTimes(1)
      expect(known.store.listOidcLinksForUser).toHaveBeenCalledTimes(1)
      expect(unknown.store.listOidcLinksForUser).toHaveBeenCalledTimes(1)
      expect(known.store.getOidcProvider).not.toHaveBeenCalled()
      expect(unknown.store.getOidcProvider).not.toHaveBeenCalled()
    })

    test('a malformed username is password with no providers', async () => {
      const { loginNext } = setup()
      expect(await loginNext.next('Not A User!')).toEqual({ providers: [], step: 'password' })
    })
  })

  describe('a username with password sign-in off', () => {
    test('with enabled linked providers: provider with them, whatever its password', async () => {
      const links = [link('ada', 'work', 1)]
      for (const passwordLogin of [{ ada: true }, { ada: false }]) {
        const { loginNext, anyPasswordOnly } = setup({ links, passwordLogin, passwordsOn: false })
        expect(await loginNext.next('ada')).toEqual({ providers: [work], step: 'provider' })
        expect(anyPasswordOnly).not.toHaveBeenCalled()
      }
    })

    test('without linked providers, while a password-only account exists: password', async () => {
      const { loginNext } = setup({ anyLeft: true, passwordsOn: false })
      for (const name of ['bob', 'nobody', 'passkeyonly']) {
        expect(await loginNext.next(name)).toEqual({ providers: [], step: 'password' })
      }
    })

    test('without linked providers, once no password-only account is left: no_password', async () => {
      const { loginNext } = setup({ anyLeft: false, passwordLogin: { bob: true }, passwordsOn: false })
      expect(await loginNext.next('bob')).toEqual({ step: 'no_password' })
      expect(await loginNext.next('nobody')).toEqual({ step: 'no_password' })
    })

    test('an email is looked up as with passwords on', async () => {
      const { loginNext } = setup({ anyLeft: false, passwordsOn: false })
      expect(await loginNext.next('ada@example.org')).toEqual({ step: 'no_provider' })
    })
  })
})
