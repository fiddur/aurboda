import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { getTestDbClient, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  ALTER_OIDC_CODES_COLUMNS,
  ALTER_OIDC_FLOWS_COLUMNS,
  ALTER_OIDC_PROVIDERS_COLUMNS,
  createOidcApi,
  CREATE_OIDC_CODES_TABLE,
  CREATE_OIDC_FLOWS_TABLE,
  CREATE_OIDC_INDEXES,
  CREATE_OIDC_LINKS_TABLE,
  CREATE_OIDC_PROVIDERS_TABLE,
  type OidcProviderInput,
} from './central-oidc.ts'
import {
  ALTER_USER_ACCOUNTS_LOGIN_COLUMNS,
  ALTER_USER_ACCOUNTS_PASSKEY_COLUMNS,
  ALTER_USER_ACCOUNTS_PLAN_COLUMNS,
  ALTER_USER_ACCOUNTS_PROFILE_COLUMNS,
  createUserAccountsApi,
  CREATE_USER_ACCOUNTS_TABLE,
} from './central-user-accounts.ts'

const CONTAINER_TIMEOUT = 120_000

const providerInput = (overrides: Partial<OidcProviderInput> = {}): OidcProviderInput => ({
  allow_signup: true,
  allowed_email_domains: ['example.com'],
  client_id: 'client',
  client_secret: 'secret',
  display_name: 'Google',
  enabled: true,
  id: 'google',
  issuer: 'https://accounts.google.com',
  preset: 'google',
  ...overrides,
})

describe('central OIDC store', () => {
  beforeAll(async () => {
    await startTestDb()
    const client = getTestDbClient()
    for (const stmt of [
      CREATE_OIDC_PROVIDERS_TABLE,
      ...ALTER_OIDC_PROVIDERS_COLUMNS,
      CREATE_OIDC_LINKS_TABLE,
      CREATE_OIDC_FLOWS_TABLE,
      ...ALTER_OIDC_FLOWS_COLUMNS,
      CREATE_OIDC_CODES_TABLE,
      ...ALTER_OIDC_CODES_COLUMNS,
      ...CREATE_OIDC_INDEXES,
      CREATE_USER_ACCOUNTS_TABLE,
      ...ALTER_USER_ACCOUNTS_PLAN_COLUMNS,
      ...ALTER_USER_ACCOUNTS_PROFILE_COLUMNS,
      ...ALTER_USER_ACCOUNTS_LOGIN_COLUMNS,
      ...ALTER_USER_ACCOUNTS_PASSKEY_COLUMNS,
    ]) {
      await client.query(stmt)
    }
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await getTestDbClient().query(
      'TRUNCATE TABLE oidc_codes, oidc_flows, oidc_links, oidc_providers, user_accounts',
    )
  })

  const api = () =>
    createOidcApi(
      async () => getTestDbClient(),
      async (fn) => {
        const client = getTestDbClient()
        await client.query('BEGIN')
        try {
          const result = await fn(client)
          await client.query('COMMIT')
          return result
        } catch (error) {
          await client.query('ROLLBACK')
          throw error
        }
      },
    )

  test('providers: insert once, get, list, update keeps omitted fields', async () => {
    const a = api()
    const inserted = await a.insertOidcProvider(providerInput())
    expect(inserted).toMatchObject({ allowed_email_domains: ['example.com'], id: 'google', preset: 'google' })
    expect(inserted?.created_at).toBeInstanceOf(Date)
    expect(await a.insertOidcProvider(providerInput())).toBeNull()
    await a.insertOidcProvider(providerInput({ id: 'keycloak', preset: null }))

    expect((await a.getOidcProvider('google'))?.client_secret).toBe('secret')
    expect(await a.getOidcProvider('nope')).toBeNull()
    expect((await a.listOidcProviders()).map((p) => p.id)).toEqual(['google', 'keycloak'])

    const updated = await a.updateOidcProvider('google', { allowed_email_domains: [], display_name: 'G' })
    expect(updated).toMatchObject({ allowed_email_domains: [], client_secret: 'secret', display_name: 'G' })
    expect(updated!.updated_at.getTime()).toBeGreaterThanOrEqual(inserted!.updated_at.getTime())
    expect(await a.updateOidcProvider('nope', { display_name: 'x' })).toBeNull()
  })

  test('links: unique per (issuer, subject), listed with the provider name, counted and deleted per user', async () => {
    const a = api()
    await a.insertOidcProvider(providerInput())
    const link = await a.insertOidcLink({
      email: 'ada@example.com',
      issuer: 'https://accounts.google.com',
      provider_id: 'google',
      subject: 's1',
      username: 'ada',
    })
    expect(link).toMatchObject({ provider_display_name: 'Google', subject: 's1', username: 'ada' })
    expect(
      await a.insertOidcLink({
        email: null,
        issuer: 'https://accounts.google.com',
        provider_id: 'google',
        subject: 's1',
        username: 'bob',
      }),
    ).toBeNull()

    expect((await a.getOidcLinkBySubject('https://accounts.google.com', 's1'))?.id).toBe(link!.id)
    expect(await a.getOidcLinkBySubject('https://other', 's1')).toBeNull()
    expect((await a.listOidcLinksForUser('ada')).map((l) => l.id)).toEqual([link!.id])
    expect((await a.listOidcLinksForProvider('google')).map((l) => l.username)).toEqual(['ada'])
    expect(await a.countEnabledOidcLinks('ada')).toBe(1)
    expect(await a.countEnabledOidcLinks('bob')).toBe(0)

    await a.updateOidcProvider('google', { enabled: false })
    expect(await a.countEnabledOidcLinks('ada')).toBe(0)
    expect(await a.listOidcLinksForUser('ada')).toMatchObject([{ provider_enabled: false }])
    await a.updateOidcProvider('google', { enabled: true })
    expect(await a.listOidcLinksForUser('ada')).toMatchObject([{ provider_enabled: true }])

    const at = new Date('2026-11-16T10:00:00Z')
    await a.recordOidcLogin(link!.id, null, at)
    expect(await a.getOidcLinkBySubject('https://accounts.google.com', 's1')).toMatchObject({
      email: 'ada@example.com',
      last_login_at: at,
    })
    await a.recordOidcLogin(link!.id, 'ada@new.example.com', at)
    expect((await a.listOidcLinksForUser('ada'))[0].email).toBe('ada@new.example.com')

    expect(await a.deleteOidcLink('bob', link!.id)).toBe(false)
    expect(await a.deleteOidcLink('ada', link!.id)).toBe(true)
    expect(await a.countEnabledOidcLinks('ada')).toBe(0)
  })

  test('deleting a provider deletes its links, flows and codes', async () => {
    const a = api()
    await a.insertOidcProvider(providerInput())
    for (const subject of ['s1', 's2']) {
      await a.insertOidcLink({ email: null, issuer: 'i', provider_id: 'google', subject, username: subject })
    }
    const now = new Date()
    await a.saveOidcFlow({
      client: null,
      code_verifier: 'v',
      created_at: now,
      intent: 'login',
      invitation: null,
      nonce: 'n',
      provider_id: 'google',
      state_hash: 'h',
      username: null,
      verifier_hash: 'vh',
    })
    expect(await a.deleteOidcProvider('google')).toBe(2)
    expect(await a.deleteOidcProvider('google')).toBeNull()
    expect(await a.countEnabledOidcLinks('s1')).toBe(0)
    expect(await a.takeOidcFlow('h')).toBeNull()
  })

  test('flows and codes are single use, codes can be peeked, and old ones are pruned', async () => {
    const a = api()
    await a.insertOidcProvider(providerInput())
    const old = new Date('2026-11-16T09:00:00Z')
    const fresh = new Date('2026-11-16T10:00:00Z')
    const flow = {
      client: null,
      code_verifier: 'v',
      created_at: fresh,
      intent: 'link' as const,
      invitation: null,
      nonce: 'n',
      provider_id: 'google',
      state_hash: 'h1',
      username: 'ada',
      verifier_hash: 'vh',
    }
    await a.saveOidcFlow(flow)
    await a.saveOidcFlow({ ...flow, created_at: old, state_hash: 'h2' })
    const appFlow = {
      ...flow,
      client: 'app' as const,
      intent: 'login' as const,
      state_hash: 'h3',
      username: null,
    }
    await a.saveOidcFlow(appFlow)
    const code = {
      answered_at: new Date('2026-11-16T09:59:57Z'),
      code_hash: 'c1',
      created_at: fresh,
      email: 'ada@example.com',
      email_verified: true,
      invitation: 'inv',
      issuer: 'i',
      kind: 'signup' as const,
      name: 'Ada',
      provider_id: 'google',
      subject: 's',
      username: null,
      verifier_hash: 'vh',
    }
    await a.saveOidcCode(code)
    await a.saveOidcCode({ ...code, code_hash: 'c2', created_at: old })
    await a.saveOidcCode({ ...code, answered_at: null, code_hash: 'c3' })

    expect(await a.peekOidcCode('c1')).toEqual(code)
    expect(await a.takeOidcCode('c1')).toEqual(code)
    expect(await a.takeOidcCode('c1')).toBeNull()
    expect(await a.takeOidcCode('c3')).toMatchObject({ answered_at: null })
    expect(await a.takeOidcFlow('h1')).toEqual(flow)
    expect(await a.takeOidcFlow('h1')).toBeNull()
    expect(await a.takeOidcFlow('h3')).toEqual(appFlow)

    await a.pruneOidcFlows(new Date('2026-11-16T09:30:00Z'), new Date('2026-11-16T09:30:00Z'))
    expect(await a.takeOidcFlow('h2')).toBeNull()
    expect(await a.peekOidcCode('c2')).toBeNull()
  })

  describe('dynamic providers', () => {
    const ISSUER = 'https://idp.example.org'
    const dynamicInput = (overrides: Partial<OidcProviderInput> = {}) =>
      providerInput({
        allowed_email_domains: [],
        client_secret_expires_at: new Date('2026-12-01T00:00:00Z'),
        discovered_domains: ['example.org'],
        display_name: 'idp.example.org',
        dynamic: true,
        id: 'dyn-aaaaaaaaaaaaaaaaaaaaaaaa',
        issuer: ISSUER,
        preset: null,
        token_endpoint_auth_method: 'client_secret_basic',
        ...overrides,
      })

    test('a configured provider reads as not dynamic, with no registration fields', async () => {
      const a = api()
      expect(await a.insertOidcProvider(providerInput())).toMatchObject({
        client_secret_expires_at: null,
        discovered_domains: [],
        dynamic: false,
        last_used_at: null,
        token_endpoint_auth_method: null,
      })
    })

    test('one dynamic row per issuer, found by its issuer; a configured provider with the issuer is not', async () => {
      const a = api()
      await a.insertOidcProvider(providerInput({ id: 'configured', issuer: ISSUER }))
      expect(await a.getDynamicOidcProviderByIssuer(ISSUER)).toBeNull()
      const inserted = await a.insertOidcProvider(dynamicInput())
      expect(inserted).toMatchObject({
        discovered_domains: ['example.org'],
        dynamic: true,
        token_endpoint_auth_method: 'client_secret_basic',
      })
      expect(await a.insertOidcProvider(dynamicInput({ id: 'dyn-bbbbbbbbbbbbbbbbbbbbbbbb' }))).toBeNull()
      expect((await a.getDynamicOidcProviderByIssuer(ISSUER))?.id).toBe('dyn-aaaaaaaaaaaaaaaaaaaaaaaa')
    })

    test('a new registration replaces the client and bumps updated_at; expiring marks the secret', async () => {
      const a = api()
      const inserted = await a.insertOidcProvider(dynamicInput())
      const updated = await a.updateDynamicOidcRegistration(inserted!.id, {
        client_id: 'new-client',
        client_secret: '',
        client_secret_expires_at: null,
        token_endpoint_auth_method: 'none',
      })
      expect(updated).toMatchObject({
        client_id: 'new-client',
        client_secret: '',
        client_secret_expires_at: null,
        token_endpoint_auth_method: 'none',
      })
      expect(updated!.updated_at.getTime()).toBeGreaterThan(inserted!.updated_at.getTime())
      await a.insertOidcProvider(providerInput())
      expect(
        await a.updateDynamicOidcRegistration('google', {
          client_id: 'x',
          client_secret: 'y',
          client_secret_expires_at: null,
          token_endpoint_auth_method: 'none',
        }),
      ).toBeNull()

      const at = new Date('2026-11-20T10:00:00Z')
      await a.expireDynamicOidcRegistration(inserted!.id, at)
      expect((await a.getOidcProvider(inserted!.id))?.client_secret_expires_at).toEqual(at)
      await a.expireDynamicOidcRegistration('google', at)
      expect((await a.getOidcProvider('google'))?.client_secret_expires_at).toBeNull()
    })

    test('noting a discovery sets last_used_at and adds a new domain once, up to 50', async () => {
      const a = api()
      const { id } = (await a.insertOidcProvider(dynamicInput()))!
      const at = new Date('2026-11-20T10:00:00Z')
      await a.noteOidcDiscovery(id, 'example.org', at)
      await a.noteOidcDiscovery(id, 'other.example', at)
      await a.noteOidcDiscovery(id, 'other.example', at)
      expect(await a.getOidcProvider(id)).toMatchObject({
        discovered_domains: ['example.org', 'other.example'],
        last_used_at: at,
      })
      for (let i = 0; i < 60; i++) await a.noteOidcDiscovery(id, `d${i}.example`, at)
      expect((await a.getOidcProvider(id))?.discovered_domains).toHaveLength(50)
    })

    test('pruning deletes unlinked rows unused for long and beyond the newest kept, never a linked one', async () => {
      const a = api()
      const old = new Date('2026-11-01T00:00:00Z')
      const recent = new Date('2026-11-20T00:00:00Z')
      const id = (n: number) => `dyn-${String(n).padStart(24, '0')}`
      for (let n = 1; n <= 5; n++) {
        await a.insertOidcProvider(
          dynamicInput({
            id: id(n),
            issuer: `https://idp${n}.example`,
            last_used_at: n <= 2 ? old : new Date(recent.getTime() + n * 1000),
          }),
        )
      }
      await a.insertOidcProvider(providerInput({ id: 'configured' }))
      await a.insertOidcLink({
        email: null,
        issuer: 'https://idp1.example',
        provider_id: id(1),
        subject: 's',
        username: 'ada',
      })

      expect(await a.pruneDynamicOidcProviders(new Date('2026-11-10T00:00:00Z'), 2)).toBe(2)
      expect((await a.listOidcProviders()).map((p) => p.id).sort()).toEqual(
        ['configured', id(1), id(4), id(5)].sort(),
      )
      expect(await a.pruneDynamicOidcProviders(new Date('2026-11-10T00:00:00Z'), 2)).toBe(0)
    })

    test('pruning keeps a row over the cap that a sign-in under way still needs', async () => {
      const a = api()
      const recent = new Date('2026-11-20T00:00:00Z')
      const id = (n: number) => `dyn-${String(n).padStart(24, '0')}`
      for (let n = 1; n <= 3; n++) {
        await a.insertOidcProvider(
          dynamicInput({
            id: id(n),
            issuer: `https://idp${n}.example`,
            last_used_at: new Date(recent.getTime() + n * 1000),
          }),
        )
      }
      await a.saveOidcFlow({
        client: null,
        code_verifier: 'v',
        created_at: recent,
        intent: 'login',
        invitation: null,
        nonce: 'n',
        provider_id: id(1),
        state_hash: 'pending',
        username: null,
        verifier_hash: 'vh',
      })

      expect(await a.pruneDynamicOidcProviders(new Date('2026-11-10T00:00:00Z'), 1)).toBe(1)
      expect((await a.listOidcProviders()).map((p) => p.id).sort()).toEqual([id(1), id(3)])
    })

    test('pruning leaves a row the admin shows on the login page, and does not count it among the kept', async () => {
      const a = api()
      const old = new Date('2026-11-01T00:00:00Z')
      const recent = new Date('2026-11-20T00:00:00Z')
      const id = (n: number) => `dyn-${String(n).padStart(24, '0')}`
      await a.insertOidcProvider(
        dynamicInput({ id: id(1), issuer: 'https://shown.example', last_used_at: old }),
      )
      await a.updateOidcProvider(id(1), { show_on_login: true })
      await a.insertOidcProvider(
        dynamicInput({ id: id(2), issuer: 'https://idp2.example', last_used_at: recent }),
      )

      expect(await a.pruneDynamicOidcProviders(new Date('2026-11-10T00:00:00Z'), 1)).toBe(0)
      expect((await a.listOidcProviders()).map((p) => p.id).sort()).toEqual([id(1), id(2)])
      expect(await a.getOidcProvider(id(1))).toMatchObject({ show_on_login: true })
    })

    test('pruning leaves a disabled row, however old, and does not count it among the kept', async () => {
      const a = api()
      const old = new Date('2026-11-01T00:00:00Z')
      const recent = new Date('2026-11-20T00:00:00Z')
      const id = (n: number) => `dyn-${String(n).padStart(24, '0')}`
      await a.insertOidcProvider(
        dynamicInput({ enabled: false, id: id(1), issuer: 'https://blocked.example', last_used_at: old }),
      )
      await a.insertOidcProvider(
        dynamicInput({ enabled: false, id: id(2), issuer: 'https://blocked2.example', last_used_at: recent }),
      )
      await a.insertOidcProvider(
        dynamicInput({ id: id(3), issuer: 'https://idp3.example', last_used_at: recent }),
      )

      expect(await a.pruneDynamicOidcProviders(new Date('2026-11-10T00:00:00Z'), 1)).toBe(0)
      expect((await a.listOidcProviders()).map((p) => p.id).sort()).toEqual([id(1), id(2), id(3)])
      expect(await a.getDynamicOidcProviderByIssuer('https://blocked.example')).toMatchObject({
        enabled: false,
      })
    })
  })

  test('a new provider is not shown on the login page by default', async () => {
    expect(await api().insertOidcProvider(providerInput())).toMatchObject({ show_on_login: false })
  })

  describe('password-only accounts', () => {
    const accounts = () => createUserAccountsApi(async () => getTestDbClient())
    const row = (username: string) =>
      accounts().ensureUserAccount(username, { createdAt: new Date(), preExisting: false })

    test('passkey counts start uncounted and are stored on an existing row only', async () => {
      const a = accounts()
      await row('ada')
      await row('bob')
      expect(await a.listUncountedPasskeyAccounts()).toEqual(['ada', 'bob'])
      expect(await a.setPasskeyCount('ada', 2)).toBe(true)
      expect(await a.setPasskeyCount('nobody', 1)).toBe(false)
      expect(await a.listUncountedPasskeyAccounts()).toEqual(['bob'])
    })

    test('a count written back to null is listed as uncounted again', async () => {
      const a = accounts()
      await row('ada')
      await a.setPasskeyCount('ada', 1)
      expect(await a.listUncountedPasskeyAccounts()).toEqual([])
      expect(await a.setPasskeyCount('ada', null)).toBe(true)
      expect(await a.listUncountedPasskeyAccounts()).toEqual(['ada'])
    })

    test('counts a password with no passkey and no enabled link, a missing row and an uncounted one alike', async () => {
      const a = accounts()
      const o = api()
      for (const name of ['plain', 'uncounted', 'keyed', 'zero', 'linked', 'stale', 'sso']) await row(name)
      await a.setPasskeyCount('plain', 0)
      await a.setPasskeyCount('keyed', 1)
      await a.setPasskeyCount('zero', 0)
      await a.setPasswordLogin('sso', false)
      await o.insertOidcProvider(providerInput({ enabled: true, id: 'on' }))
      await o.insertOidcProvider(providerInput({ enabled: false, id: 'off', issuer: 'https://off.example' }))
      await o.insertOidcLink({
        email: null,
        issuer: 'https://accounts.google.com',
        provider_id: 'on',
        subject: '1',
        username: 'linked',
      })
      await o.insertOidcLink({
        email: null,
        issuer: 'https://off.example',
        provider_id: 'off',
        subject: '2',
        username: 'stale',
      })

      expect(
        await a.countPasswordOnlyAccounts([
          'plain',
          'uncounted',
          'keyed',
          'zero',
          'linked',
          'stale',
          'sso',
          'norow',
        ]),
      ).toBe(5)
      expect(await a.countPasswordOnlyAccounts(['keyed', 'linked', 'sso'])).toBe(0)
      expect(await a.countPasswordOnlyAccounts([])).toBe(0)
    })
  })

  test('password_login defaults to true and can be turned off on an existing row only', async () => {
    const accounts = createUserAccountsApi(async () => getTestDbClient())
    expect(await accounts.getPasswordLogin('ada')).toBe(true)
    expect(await accounts.setPasswordLogin('ada', false)).toBe(false)
    await accounts.ensureUserAccount('ada', { createdAt: new Date(), preExisting: false })
    expect(await accounts.getPasswordLogin('ada')).toBe(true)
    expect(await accounts.setPasswordLogin('ada', false)).toBe(true)
    expect(await accounts.getPasswordLogin('ada')).toBe(false)
    await accounts.setPasswordLogin('ada', true)
    expect(await accounts.getPasswordLogin('ada')).toBe(true)
  })
})
