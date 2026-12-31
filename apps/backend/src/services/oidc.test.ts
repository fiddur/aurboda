import { describe, expect, test, vi } from 'vitest'

import type { TokenOptions } from '../auth.ts'
import type { AccountSignupInput, AccountSignupResult } from './account-signup.ts'
import type { OidcCodeRecord, OidcFlowRecord, OidcLinkRecord, OidcProviderRecord } from './central-oidc.ts'

import { createTestConfirmations } from '../test/confirmations.ts'
import { createAccount as createRealAccount } from './account-signup.ts'
import { oidcClientRefusedError, type OidcIdentity } from './oidc-client.ts'
import {
  createOidcService,
  DYNAMIC_PROVIDER_UNUSED_MS,
  DYNAMIC_PROVIDERS_KEPT,
  emailDomainAllowed,
  hashOidcSecret,
  OIDC_EMAIL_IN_USE_ERROR,
  OIDC_LINK_EXPIRED_ERROR,
  OIDC_SIGNUP_UNFINISHED_ERROR,
  type OidcServiceDeps,
  trustedIdentity,
  usernameFromEmail,
} from './oidc.ts'
import { createSignupBudget } from './rate-limit.ts'

const WEB = 'https://aurboda.test'
const REDIRECT = 'https://aurboda.test/api/auth/oidc/callback'
const T0 = new Date('2026-11-16T10:00:00Z')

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

const identity = (overrides: Partial<OidcIdentity> = {}): OidcIdentity => ({
  email: 'ada.lovelace@example.com',
  email_verified: true,
  iss: 'https://accounts.google.com',
  name: 'Ada Lovelace',
  sub: 'sub-1',
  ...overrides,
})

const createMemoryStore = (providers: OidcProviderRecord[]) => {
  const flows = new Map<string, OidcFlowRecord>()
  const codes = new Map<string, OidcCodeRecord>()
  const links: OidcLinkRecord[] = []
  let signupMode: 'open' | 'invite_only' | 'closed' = 'open'
  const emails = new Map<string, { email: string; verified: boolean }>()
  const passwordLogin = new Map<string, boolean>()
  let nextId = 1

  const store = {
    deleteOidcLink: vi.fn(async (username: string, id: string) => {
      const index = links.findIndex((l) => l.id === id && l.username === username)
      if (index < 0) return false
      links.splice(index, 1)
      return true
    }),
    expireDynamicOidcRegistration: vi.fn(async (_id: string, _at: Date) => {}),
    getOidcLinkBySubject: vi.fn(
      async (issuer: string, subject: string) =>
        links.find((l) => l.issuer === issuer && l.subject === subject) ?? null,
    ),
    getOidcProvider: vi.fn(async (id: string) => providers.find((p) => p.id === id) ?? null),
    getSignupMode: vi.fn(async () => signupMode),
    insertOidcLink: vi.fn(
      async (input: {
        provider_id: string
        issuer: string
        subject: string
        username: string
        email: string | null
      }) => {
        if (links.some((l) => l.issuer === input.issuer && l.subject === input.subject)) return null
        const link: OidcLinkRecord = {
          ...input,
          created_at: T0,
          id: `00000000-0000-4000-8000-00000000000${nextId++}`,
          last_login_at: null,
          provider_display_name: providers.find((p) => p.id === input.provider_id)?.display_name ?? '',
          provider_enabled: providers.find((p) => p.id === input.provider_id)?.enabled ?? true,
        }
        links.push(link)
        return link
      },
    ),
    getAccountByVerifiedEmail: vi.fn(async (email: string) => {
      const found = [...emails].find(([, e]) => e.verified && e.email.toLowerCase() === email.toLowerCase())
      return found ? ({ username: found[0] } as never) : null
    }),
    isAdmin: vi.fn(async () => false),
    listOidcLinksForUser: vi.fn(async (username: string) => links.filter((l) => l.username === username)),
    listOidcProviders: vi.fn(async () => providers),
    markEmailVerified: vi.fn(async (username: string, email: string) => {
      emails.set(username, { email, verified: true })
      return 'verified' as const
    }),
    peekOidcCode: vi.fn(async (hash: string) => codes.get(hash) ?? null),
    pruneDynamicOidcProviders: vi.fn(async (_unusedBefore: Date, _keep: number) => 0),
    pruneOidcFlows: vi.fn(async () => {}),
    recordOidcLogin: vi.fn(async (id: string, _email: string | null, at: Date) => {
      const link = links.find((l) => l.id === id)
      if (link) link.last_login_at = at
    }),
    saveOidcCode: vi.fn(async (code: OidcCodeRecord) => {
      codes.set(code.code_hash, code)
    }),
    saveOidcFlow: vi.fn(async (flow: OidcFlowRecord) => {
      flows.set(flow.state_hash, flow)
    }),
    setPasswordLogin: vi.fn(async (username: string, enabled: boolean) => {
      passwordLogin.set(username, enabled)
      return true
    }),
    setUserEmail: vi.fn(async (username: string, email: string | null) => {
      if (email) emails.set(username, { email, verified: false })
      return {} as never
    }),
    takeOidcCode: vi.fn(async (hash: string) => {
      const code = codes.get(hash) ?? null
      codes.delete(hash)
      return code
    }),
    takeOidcFlow: vi.fn(async (hash: string) => {
      const flow = flows.get(hash) ?? null
      flows.delete(hash)
      return flow
    }),
  }
  return {
    codes,
    emails,
    flows,
    links,
    passwordLogin,
    setSignupMode: (mode: typeof signupMode) => {
      signupMode = mode
    },
    store,
  }
}

const setup = ({
  providers = [provider()],
  identityFor = () => identity(),
  loginMethods = 2,
  validInvitations = ['good-invite'],
  dynamicEnabled = true,
  vouches = (email: string) => email.toLowerCase().endsWith('@example.org'),
}: {
  providers?: OidcProviderRecord[]
  identityFor?: () => OidcIdentity
  loginMethods?: number
  validInvitations?: string[]
  dynamicEnabled?: boolean
  vouches?: (email: string) => boolean
} = {}) => {
  const memory = createMemoryStore(providers)
  let clock = T0.getTime()
  let counter = 0
  const exchange = vi.fn(async (_url: URL, _checks: { state: string; nonce: string; codeVerifier: string }) =>
    identityFor(),
  )
  const authorizationUrl = vi.fn(
    async ({ state }: { state: string }) => `https://accounts.google.com/auth?state=${state}`,
  )
  const createAccount = vi.fn(
    async (input: AccountSignupInput): Promise<AccountSignupResult> =>
      input.username === 'taken'
        ? { error: 'Username already exists', ok: false, status: 409 }
        : { is_admin: false, ok: true, token: `token-${input.username}`, username: input.username },
  )
  const wayInChanged = vi.fn<OidcServiceDeps['wayInChanged']>(async () => {})
  const startEmailVerification = vi.fn()
  const discardAccount = vi.fn(async (_username: string) => {})
  const audit = vi.fn(async (_username: string, _message: string, _details?: Record<string, unknown>) => {})
  const notifyAdminsOfSignup = vi.fn((_username: string) => {})
  const notifyAdminsOfUnfinishedSignup = vi.fn((_username: string) => {})
  const auditAdmins = vi.fn(
    async (
      _level: 'warn' | 'error',
      _message: string,
      _details: Record<string, unknown>,
      _exclude: string,
    ) => {},
  )
  const createToken = vi.fn((username: string, _options?: TokenOptions) => `session-${username}`)
  const confirmations = createTestConfirmations({ auth: { createToken }, now: () => new Date(clock) })
  const deps: OidcServiceDeps = {
    audit,
    auditAdmins,
    createAccount,
    createSessionToken: (username, issuedAt) => confirmations.signIn(username, { issuedAt }),
    discardAccount,
    discover: vi.fn(async () => ({ authorizationUrl, exchange })),
    dynamicEnabled: vi.fn(async () => dynamicEnabled),
    ensureRegistered: vi.fn(async (p: OidcProviderRecord) => p),
    invitationAuth: {
      validateInvitationToken: async (token: string) =>
        validInvitations.includes(token) ? { valid: true } : { expired: false, valid: false },
    } as never,
    log: { error: vi.fn(), warn: vi.fn() },
    loginMethods: vi.fn(async () => loginMethods),
    notifyAdminsOfSignup,
    notifyAdminsOfUnfinishedSignup,
    now: () => new Date(clock),
    randomToken: () => `random-${++counter}`,
    redirectUri: REDIRECT,
    startEmailVerification,
    store: memory.store as never,
    usernameTaken: async (username) => username === 'taken',
    vouchesFor: vi.fn(async (_provider: Pick<OidcProviderRecord, 'issuer'>, email: string) => vouches(email)),
    wayInChanged,
    webHost: WEB,
  }
  const service = createOidcService(deps)

  let lastVerifier = ''
  const startAndCallback = async (
    target: Parameters<typeof service.start>[1] = { intent: 'login' },
    extra: Record<string, string> = {},
    providerId = 'google',
  ) => {
    const started = await service.start(providerId, target)
    if (!started.ok) throw new Error('start failed')
    lastVerifier = started.verifier
    const state = new URL(started.authorization_url).searchParams.get('state')!
    return service.callback(new URLSearchParams({ code: 'provider-code', state, ...extra }))
  }

  return {
    advance: (ms: number) => {
      clock += ms
    },
    audit,
    auditAdmins,
    authorizationUrl,
    confirmations,
    createAccount,
    createToken,
    deps,
    discardAccount,
    exchange,
    memory,
    notifyAdminsOfSignup,
    notifyAdminsOfUnfinishedSignup,
    service,
    startAndCallback,
    startEmailVerification,
    verifier: () => lastVerifier,
  }
}

const fragmentCode = (location: string) => decodeURIComponent(new URL(location).hash.replace('#code=', ''))

describe('usernameFromEmail', () => {
  test.each([
    ['ada.lovelace@example.com', 'ada_lovelace'],
    ['Ada+Tag@example.com', 'ada_tag'],
    ['42ada@example.com', 'ada'],
    ['ab@example.com', ''],
    ['admin@example.com', ''],
    [null, ''],
    [`${'x'.repeat(40)}@example.com`, 'x'.repeat(31)],
  ])('%s → %s', (email, expected) => {
    expect(usernameFromEmail(email)).toBe(expected)
  })
})

describe('emailDomainAllowed', () => {
  test('any identity when the provider lists no domain', () => {
    expect(emailDomainAllowed({ allowed_email_domains: [] }, identity({ email_verified: false }))).toBe(true)
  })

  test('needs a verified email in a listed domain', () => {
    const p = { allowed_email_domains: ['example.com'] }
    expect(emailDomainAllowed(p, identity())).toBe(true)
    expect(emailDomainAllowed(p, identity({ email: 'ada@EXAMPLE.com' }))).toBe(true)
    expect(emailDomainAllowed(p, identity({ email_verified: false }))).toBe(false)
    expect(emailDomainAllowed(p, identity({ email: 'ada@evil.com' }))).toBe(false)
    expect(emailDomainAllowed(p, identity({ email: undefined }))).toBe(false)
    expect(emailDomainAllowed(p, identity({ email: 'ada@sub.example.com' }))).toBe(false)
  })
})

describe('OIDC flow service', () => {
  test('lists only enabled providers, without their configuration', async () => {
    const { service } = setup({ providers: [provider(), provider({ enabled: false, id: 'other' })] })
    expect(await service.listPublicProviders()).toEqual([
      { allow_signup: false, display_name: 'Google', id: 'google', preset: 'google' },
    ])
  })

  test('start keeps the state, nonce and PKCE verifier server-side, and hands out a verifier kept only as a hash', async () => {
    const { service, memory, authorizationUrl } = setup()
    const result = await service.start('google', { intent: 'login', invitation: 'inv' })
    expect(result).toEqual({
      authorization_url: 'https://accounts.google.com/auth?state=random-1',
      ok: true,
      verifier: 'random-4',
    })
    expect(authorizationUrl).toHaveBeenCalledWith({
      codeVerifier: 'random-3',
      nonce: 'random-2',
      redirectUri: REDIRECT,
      state: 'random-1',
    })
    expect([...memory.flows.values()]).toEqual([
      {
        client: null,
        code_verifier: 'random-3',
        created_at: T0,
        intent: 'login',
        invitation: 'inv',
        nonce: 'random-2',
        provider_id: 'google',
        state_hash: hashOidcSecret('random-1'),
        username: null,
        verifier_hash: hashOidcSecret('random-4'),
      },
    ])
    expect(JSON.stringify([...memory.flows.values()])).not.toContain('"random-4"')
  })

  test('start refuses an unknown or disabled provider', async () => {
    const { service } = setup({ providers: [provider({ enabled: false })] })
    expect(await service.start('google', { intent: 'login' })).toMatchObject({ ok: false, status: 404 })
    expect(await service.start('nope', { intent: 'login' })).toMatchObject({ ok: false, status: 404 })
  })

  test('start answers 502 when discovery fails', async () => {
    const { service, deps } = setup()
    vi.mocked(deps.discover).mockRejectedValueOnce(new Error('down'))
    expect(await service.start('google', { intent: 'login' })).toMatchObject({ ok: false, status: 502 })
  })

  test('the callback hands the provider its redirect URI with every query parameter and the stored checks', async () => {
    const { startAndCallback, exchange } = setup()
    await startAndCallback({ intent: 'login' }, { iss: 'https://accounts.google.com' })
    const [url, checks] = exchange.mock.lastCall!
    expect(url.origin + url.pathname).toBe(REDIRECT)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      code: 'provider-code',
      iss: 'https://accounts.google.com',
      state: 'random-1',
    })
    expect(checks).toEqual({ codeVerifier: 'random-3', nonce: 'random-2', state: 'random-1' })
  })

  describe('login', () => {
    test('a linked identity gets a login code that trades once for a session', async () => {
      const { confirmations, service, memory, startAndCallback, verifier } = setup()
      await memory.store.insertOidcLink({
        email: null,
        issuer: 'https://accounts.google.com',
        provider_id: 'google',
        subject: 'sub-1',
        username: 'ada',
      })
      const location = await startAndCallback()
      expect(location).toMatch(new RegExp(`^${WEB}/login/oidc#code=`))
      expect(memory.links[0].last_login_at).toEqual(T0)

      const code = fragmentCode(location)
      expect(await service.exchange(code, verifier())).toEqual({
        is_admin: false,
        ok: true,
        token: 'session-ada',
        username: 'ada',
      })
      expect(await confirmations.confirmedUntil('ada', 'session-ada')).toEqual(
        new Date(T0.getTime() + 30 * 60_000),
      )
      expect(await service.exchange(code, verifier())).toEqual({ ok: false })
    })

    test('a login code with a wrong verifier fails and is used up', async () => {
      const { service, memory, startAndCallback, verifier } = setup()
      await memory.store.insertOidcLink({
        email: null,
        issuer: 'https://accounts.google.com',
        provider_id: 'google',
        subject: 'sub-1',
        username: 'ada',
      })
      const code = fragmentCode(await startAndCallback())
      expect(await service.exchange(code, 'not-the-verifier')).toEqual({ ok: false })
      expect(await service.exchange(code, verifier())).toEqual({ ok: false })
    })

    test('a login code is good for 60 seconds', async () => {
      const { service, memory, startAndCallback, advance, verifier } = setup()
      await memory.store.insertOidcLink({
        email: null,
        issuer: 'https://accounts.google.com',
        provider_id: 'google',
        subject: 'sub-1',
        username: 'ada',
      })
      const code = fragmentCode(await startAndCallback())
      advance(61_000)
      expect(await service.exchange(code, verifier())).toEqual({ ok: false })
    })

    describe('with a provider that takes 5 s to confirm its answer', () => {
      const slow = async () => {
        const s = setup()
        await s.memory.store.insertOidcLink({
          email: null,
          issuer: 'https://accounts.google.com',
          provider_id: 'google',
          subject: 'sub-1',
          username: 'ada',
        })
        s.exchange.mockImplementationOnce(async () => {
          s.advance(5000)
          return identity()
        })
        const code = fragmentCode(await s.startAndCallback())
        return { ...s, code, trade: () => s.service.exchange(code, s.verifier()) }
      }

      test('the session counts from when the answer arrived', async () => {
        const { advance, createToken, trade } = await slow()
        advance(30_000)
        expect(await trade()).toMatchObject({ ok: true })
        expect(createToken).toHaveBeenCalledExactlyOnceWith('ada', { issuedAt: T0 })
      })

      test('the code is good for its whole 60 seconds', async () => {
        const { advance, trade } = await slow()
        advance(60_000)
        expect(await trade()).toMatchObject({ ok: true })
      })

      test('a code of an older version counts from when it was made', async () => {
        const { code, createToken, memory, trade } = await slow()
        memory.codes.get(hashOidcSecret(code))!.answered_at = null
        expect(await trade()).toMatchObject({ ok: true })
        expect(createToken).toHaveBeenCalledExactlyOnceWith('ada', {
          issuedAt: new Date(T0.getTime() + 5000),
        })
      })
    })

    test('a signup code cannot be traded for a session', async () => {
      const { service, startAndCallback, verifier } = setup({ providers: [provider({ allow_signup: true })] })
      const code = fragmentCode(await startAndCallback())
      expect(await service.exchange(code, verifier())).toEqual({ ok: false })
    })

    test('an unlinked identity is not_linked when the provider allows no signup', async () => {
      const { startAndCallback } = setup()
      expect(await startAndCallback()).toBe(`${WEB}/login?oidc_error=not_linked`)
    })

    test('an unlinked identity whose email matches an account is still not_linked', async () => {
      const { startAndCallback, memory } = setup()
      memory.emails.set('ada', { email: 'ada.lovelace@example.com', verified: true })
      expect(await startAndCallback()).toBe(`${WEB}/login?oidc_error=not_linked`)
    })

    test('the provider refusing is failed', async () => {
      const { startAndCallback, exchange } = setup()
      expect(await startAndCallback({ intent: 'login' }, { error: 'access_denied' })).toBe(
        `${WEB}/login?oidc_error=failed`,
      )
      expect(exchange).not.toHaveBeenCalled()
    })

    test('an ID token that does not validate is failed', async () => {
      const { startAndCallback, exchange } = setup()
      exchange.mockRejectedValueOnce(new Error('nonce mismatch'))
      expect(await startAndCallback()).toBe(`${WEB}/login?oidc_error=failed`)
    })

    test('an email outside the allowed domains is domain_not_allowed', async () => {
      const { startAndCallback } = setup({
        identityFor: () => identity({ email: 'ada@evil.com' }),
        providers: [provider({ allowed_email_domains: ['example.com'] })],
      })
      expect(await startAndCallback()).toBe(`${WEB}/login?oidc_error=domain_not_allowed`)
    })
  })

  describe('state', () => {
    test('an unknown or missing state is expired', async () => {
      const { service } = setup()
      expect(await service.callback(new URLSearchParams({ code: 'c', state: 'forged' }))).toBe(
        `${WEB}/login?oidc_error=expired`,
      )
      expect(await service.callback(new URLSearchParams({ code: 'c' }))).toBe(
        `${WEB}/login?oidc_error=expired`,
      )
    })

    test('a state is used once', async () => {
      const { service } = setup()
      const started = await service.start('google', { intent: 'login' })
      const state = new URL((started as { authorization_url: string }).authorization_url).searchParams.get(
        'state',
      )!
      await service.callback(new URLSearchParams({ code: 'c', state }))
      expect(await service.callback(new URLSearchParams({ code: 'c', state }))).toBe(
        `${WEB}/login?oidc_error=expired`,
      )
    })

    test('a state older than 10 minutes is expired', async () => {
      const { service, advance, exchange } = setup()
      const started = await service.start('google', { intent: 'login' })
      const state = new URL((started as { authorization_url: string }).authorization_url).searchParams.get(
        'state',
      )!
      advance(10 * 60 * 1000 + 1)
      expect(await service.callback(new URLSearchParams({ code: 'c', state }))).toBe(
        `${WEB}/login?oidc_error=expired`,
      )
      expect(exchange).not.toHaveBeenCalled()
    })
  })

  describe('signup', () => {
    const signupSetup = (mode: 'open' | 'invite_only' | 'closed' = 'open', overrides = {}) => {
      const s = setup({ providers: [provider({ allow_signup: true, ...overrides })] })
      s.memory.setSignupMode(mode)
      return s
    }

    test('an unlinked identity on an open server gets a signup code, and its details', async () => {
      const { service, startAndCallback } = signupSetup()
      const location = await startAndCallback()
      expect(location).toMatch(new RegExp(`^${WEB}/signup/oidc#code=`))
      const code = fragmentCode(location)
      expect(await service.signupInfo(code)).toEqual({
        info: {
          display_name: 'Ada Lovelace',
          email: 'ada.lovelace@example.com',
          provider_display_name: 'Google',
          suggested_username: 'ada_lovelace',
        },
        ok: true,
      })
      expect(await service.signupInfo(code)).toMatchObject({ ok: true })
    })

    test('suggests no username when it is taken', async () => {
      const { service, startAndCallback } = setup({
        identityFor: () => identity({ email: 'taken@example.com' }),
        providers: [provider({ allow_signup: true })],
      })
      const code = fragmentCode(await startAndCallback())
      expect(await service.signupInfo(code)).toMatchObject({ info: { suggested_username: '' }, ok: true })
    })

    test('signup creates the account through createAccount, links the identity and keeps the verified email', async () => {
      const { deps, service, startAndCallback, createAccount, memory, startEmailVerification, verifier } =
        signupSetup()
      const code = fragmentCode(await startAndCallback())

      expect(
        await service.signup({ code, display_name: 'Ada', username: 'ada', verifier: verifier() }),
      ).toEqual({
        is_admin: false,
        ok: true,
        token: 'token-ada',
        username: 'ada',
      })
      expect(createAccount).toHaveBeenCalledWith({
        display_name: 'Ada',
        invitation: undefined,
        notify_admins: false,
        password: expect.any(String),
        username: 'ada',
      })
      expect(memory.passwordLogin.get('ada')).toBe(false)
      expect(memory.links).toMatchObject([
        { issuer: 'https://accounts.google.com', subject: 'sub-1', username: 'ada' },
      ])
      expect(memory.emails.get('ada')).toEqual({ email: 'ada.lovelace@example.com', verified: true })
      expect(startEmailVerification).not.toHaveBeenCalled()
      expect(deps.wayInChanged).not.toHaveBeenCalled()
      expect(await service.signup({ code, username: 'ada2', verifier: verifier() })).toMatchObject({
        ok: false,
        status: 400,
      })
    })

    test('confirms the session it starts, the one createAccount made', async () => {
      const { confirmations, createAccount, service, startAndCallback, verifier } = signupSetup()
      createAccount.mockImplementation((input) =>
        createRealAccount(
          {
            centralDb: {
              addAdmin: async () => {},
              ensureUserAccount: async () => true,
              getAdminCount: async () => 1,
              getServerSetting: async () => null,
              getSignupMode: async () => 'open',
              isUsernameDeleted: async () => false,
            },
            createToken: confirmations.signIn,
            invitationAuth: { validateInvitationToken: async () => ({ valid: true }) },
            makeNewUserDb: async () => {},
            notifyAdmins: () => {},
            roleExists: async () => false,
            signupBudget: createSignupBudget(() => 0),
            signupProfile: { setDisplayName: async () => {}, setEmail: async () => {} },
          },
          input,
        ),
      )
      const code = fragmentCode(await startAndCallback())
      const signup = await service.signup({ code, username: 'ada', verifier: verifier() })
      if (!signup.ok) throw new Error(signup.error)
      expect(await confirmations.confirmedUntil('ada', signup.token)).toEqual(
        new Date(T0.getTime() + 30 * 60_000),
      )
    })

    describe('no second account on a verified email (email_in_use)', () => {
      test('a verified provider email that an account has verified is refused at the callback, with no code', async () => {
        const { startAndCallback, memory } = signupSetup()
        memory.emails.set('ada', { email: 'Ada.Lovelace@example.com', verified: true })
        expect(await startAndCallback()).toBe(`${WEB}/login?oidc_error=email_in_use`)
        expect(memory.codes.size).toBe(0)
      })

      test('the app gets the code on its scheme', async () => {
        const { startAndCallback, memory } = signupSetup()
        memory.emails.set('ada', { email: 'ada.lovelace@example.com', verified: true })
        expect(await startAndCallback({ client: 'app', intent: 'login' })).toBe(
          'net.aurboda.oidc://callback?error=email_in_use',
        )
      })

      test('an unverified provider email does not trigger it', async () => {
        const { startAndCallback, memory } = setup({
          identityFor: () => identity({ email_verified: false }),
          providers: [provider({ allow_signup: true })],
        })
        memory.emails.set('ada', { email: 'ada.lovelace@example.com', verified: true })
        expect(await startAndCallback()).toMatch(new RegExp(`^${WEB}/signup/oidc#code=`))
      })

      test('an unverified email on the existing account does not trigger it', async () => {
        const { startAndCallback, memory } = signupSetup()
        memory.emails.set('ada', { email: 'ada.lovelace@example.com', verified: false })
        expect(await startAndCallback()).toMatch(new RegExp(`^${WEB}/signup/oidc#code=`))
      })

      test('an identity linked already still logs in', async () => {
        const { startAndCallback, memory } = signupSetup()
        memory.emails.set('ada', { email: 'ada.lovelace@example.com', verified: true })
        await memory.store.insertOidcLink({
          email: null,
          issuer: 'https://accounts.google.com',
          provider_id: 'google',
          subject: 'sub-1',
          username: 'ada',
        })
        expect(await startAndCallback()).toMatch(new RegExp(`^${WEB}/login/oidc#code=`))
      })

      test('signup refuses with 409 when the email was verified by another account after the code was issued', async () => {
        const { service, startAndCallback, createAccount, memory, verifier } = signupSetup()
        const code = fragmentCode(await startAndCallback())
        memory.emails.set('bob', { email: 'ada.lovelace@example.com', verified: true })
        expect(await service.signup({ code, username: 'ada', verifier: verifier() })).toEqual({
          error: OIDC_EMAIL_IN_USE_ERROR,
          ok: false,
          status: 409,
        })
        expect(createAccount).not.toHaveBeenCalled()
      })
    })

    test('a wrong verifier is refused like an expired code, and the code is used up', async () => {
      const { service, startAndCallback, createAccount, verifier } = signupSetup()
      const code = fragmentCode(await startAndCallback())
      const wrong = await service.signup({ code, username: 'ada', verifier: 'not-the-verifier' })
      expect(wrong).toEqual({
        error: 'This sign-up link has expired; start again from the sign-up page',
        ok: false,
        status: 400,
      })
      expect(await service.signup({ code, username: 'ada', verifier: verifier() })).toEqual(wrong)
      expect(createAccount).not.toHaveBeenCalled()
    })

    test('an unverified email is saved and sent a verification link', async () => {
      const { service, memory, startEmailVerification } = setup({
        identityFor: () => identity({ email_verified: false }),
        providers: [provider({ allow_signup: true })],
      })
      const started = await service.start('google', { intent: 'login' })
      if (!started.ok) throw new Error('start failed')
      const state = new URL(started.authorization_url).searchParams.get('state')!
      const code = fragmentCode(await service.callback(new URLSearchParams({ code: 'c', state })))
      await service.signup({ code, username: 'ada', verifier: started.verifier })
      expect(memory.emails.get('ada')).toEqual({ email: 'ada.lovelace@example.com', verified: false })
      expect(startEmailVerification).toHaveBeenCalledWith('ada')
    })

    test('a link insert that finds the identity taken rolls the new account back and keeps the code', async () => {
      const { service, startAndCallback, memory, discardAccount, audit, verifier } = signupSetup()
      const code = fragmentCode(await startAndCallback())
      memory.store.insertOidcLink.mockImplementationOnce(async () => null)

      expect(await service.signup({ code, username: 'ada', verifier: verifier() })).toEqual({
        error: OIDC_SIGNUP_UNFINISHED_ERROR,
        ok: false,
        status: 500,
      })
      expect(discardAccount).toHaveBeenCalledWith('ada')
      expect(audit).not.toHaveBeenCalled()
      expect(memory.emails.has('ada')).toBe(false)
      expect(await service.signup({ code, username: 'ada', verifier: verifier() })).toMatchObject({
        ok: true,
      })
    })

    test("a rolled-back sign-up writes to the admins' audit logs, naming the provider", async () => {
      const { auditAdmins, service, startAndCallback, memory, verifier } = signupSetup()
      const code = fragmentCode(await startAndCallback())
      memory.store.insertOidcLink.mockImplementationOnce(async () => null)
      await service.signup({ code, username: 'ada', verifier: verifier() })
      expect(auditAdmins).toHaveBeenCalledTimes(1)
      const [level, message, details, exclude] = auditAdmins.mock.calls[0]
      expect(level).toBe('warn')
      expect(message).toContain('through Google')
      expect(message).toContain('rolled back')
      expect(details).toEqual({ provider_id: 'google', username: 'ada' })
      expect(exclude).toBe('ada')
    })

    test('a linked sign-up notifies the admins once', async () => {
      const {
        auditAdmins,
        service,
        startAndCallback,
        notifyAdminsOfSignup,
        notifyAdminsOfUnfinishedSignup,
        verifier,
      } = signupSetup()
      const code = fragmentCode(await startAndCallback())
      await service.signup({ code, username: 'ada', verifier: verifier() })
      expect(auditAdmins).not.toHaveBeenCalled()
      expect(notifyAdminsOfSignup).toHaveBeenCalledTimes(1)
      expect(notifyAdminsOfSignup).toHaveBeenCalledWith('ada')
      expect(notifyAdminsOfUnfinishedSignup).not.toHaveBeenCalled()
    })

    test('a rolled-back sign-up notifies nobody', async () => {
      const {
        service,
        startAndCallback,
        memory,
        notifyAdminsOfSignup,
        notifyAdminsOfUnfinishedSignup,
        verifier,
      } = signupSetup()
      const code = fragmentCode(await startAndCallback())
      memory.store.insertOidcLink.mockImplementationOnce(async () => null)
      await service.signup({ code, username: 'ada', verifier: verifier() })
      expect(notifyAdminsOfSignup).not.toHaveBeenCalled()
      expect(notifyAdminsOfUnfinishedSignup).not.toHaveBeenCalled()
    })

    test('a link insert that throws rolls the new account back', async () => {
      const { service, startAndCallback, memory, discardAccount, verifier } = signupSetup()
      const code = fragmentCode(await startAndCallback())
      memory.store.insertOidcLink.mockRejectedValueOnce(new Error('connection reset'))

      expect(await service.signup({ code, username: 'ada', verifier: verifier() })).toMatchObject({
        error: OIDC_SIGNUP_UNFINISHED_ERROR,
        ok: false,
      })
      expect(discardAccount).toHaveBeenCalledWith('ada')
    })

    test('a failed rollback keeps the account, audits it, tells the admins and still refuses the sign-up', async () => {
      const {
        service,
        startAndCallback,
        memory,
        discardAccount,
        audit,
        auditAdmins,
        notifyAdminsOfSignup,
        notifyAdminsOfUnfinishedSignup,
        verifier,
      } = signupSetup()
      const code = fragmentCode(await startAndCallback())
      memory.store.insertOidcLink.mockImplementationOnce(async () => null)
      discardAccount.mockRejectedValueOnce(new Error('drop failed'))

      expect(await service.signup({ code, username: 'ada', verifier: verifier() })).toEqual({
        error: OIDC_SIGNUP_UNFINISHED_ERROR,
        ok: false,
        status: 500,
      })
      expect(audit).toHaveBeenCalledWith('ada', expect.stringContaining('could not link'), {
        provider_id: 'google',
      })
      expect(notifyAdminsOfUnfinishedSignup).toHaveBeenCalledTimes(1)
      expect(notifyAdminsOfUnfinishedSignup).toHaveBeenCalledWith('ada')
      expect(notifyAdminsOfSignup).not.toHaveBeenCalled()
      expect(auditAdmins).toHaveBeenCalledWith(
        'error',
        expect.stringMatching(/through Google.*the account was kept/),
        { provider_id: 'google', username: 'ada' },
        'ada',
      )
      expect(await service.signup({ code, username: 'ada2', verifier: verifier() })).toMatchObject({
        ok: false,
        status: 400,
      })
    })

    test('a refused username keeps the code for another try', async () => {
      const { service, startAndCallback, verifier } = signupSetup()
      const code = fragmentCode(await startAndCallback())
      expect(await service.signup({ code, username: 'taken', verifier: verifier() })).toEqual({
        error: 'Username already exists',
        ok: false,
        status: 409,
      })
      expect(await service.signup({ code, username: 'ada', verifier: verifier() })).toMatchObject({
        ok: true,
      })
    })

    test('a signup code is good for 5 minutes', async () => {
      const { service, startAndCallback, advance, verifier } = signupSetup()
      const code = fragmentCode(await startAndCallback())
      advance(5 * 60 * 1000 + 1)
      expect(await service.signupInfo(code)).toEqual({ ok: false })
      expect(await service.signup({ code, username: 'ada', verifier: verifier() })).toMatchObject({
        ok: false,
        status: 400,
      })
    })

    test('a closed server is signup_closed', async () => {
      const { startAndCallback } = signupSetup('closed')
      expect(await startAndCallback()).toBe(`${WEB}/login?oidc_error=signup_closed`)
    })

    test('an invite-only server needs a valid invitation carried from start, and passes it on', async () => {
      const { startAndCallback, service, createAccount, verifier } = signupSetup('invite_only')
      expect(await startAndCallback()).toBe(`${WEB}/login?oidc_error=signup_closed`)
      expect(await startAndCallback({ intent: 'login', invitation: 'bad' })).toBe(
        `${WEB}/login?oidc_error=signup_closed`,
      )
      const code = fragmentCode(await startAndCallback({ intent: 'login', invitation: 'good-invite' }))
      await service.signup({ code, username: 'ada', verifier: verifier() })
      expect(createAccount).toHaveBeenCalledWith(expect.objectContaining({ invitation: 'good-invite' }))
    })

    test('the domain rule applies to signup', async () => {
      const { startAndCallback } = setup({
        identityFor: () => identity({ email_verified: false }),
        providers: [provider({ allow_signup: true, allowed_email_domains: ['example.com'] })],
      })
      expect(await startAndCallback()).toBe(`${WEB}/login?oidc_error=domain_not_allowed`)
    })
  })

  describe('link', () => {
    const linkCode = async (s: ReturnType<typeof setup>, username = 'ada') => {
      const location = await s.startAndCallback({ intent: 'link', username })
      expect(location).toMatch(new RegExp(`^${WEB}/settings/oidc-link#code=`))
      return fragmentCode(location)
    }

    test('the callback links nothing: it issues a link code for the settings page', async () => {
      const s = setup()
      await linkCode(s)
      expect(s.memory.links).toEqual([])
      expect([...s.memory.codes.values()]).toMatchObject([
        { kind: 'link', subject: 'sub-1', username: 'ada', verifier_hash: hashOidcSecret(s.verifier()) },
      ])
    })

    test('the user who started it completes it with the verifier', async () => {
      const s = setup()
      const code = await linkCode(s)
      expect(await s.service.completeLink('ada', code, s.verifier())).toEqual({ ok: true })
      expect(s.memory.links).toMatchObject([{ provider_id: 'google', subject: 'sub-1', username: 'ada' }])
      expect(await s.service.completeLink('ada', code, s.verifier())).toMatchObject({
        ok: false,
        status: 400,
      })
      expect(s.deps.wayInChanged).toHaveBeenCalledExactlyOnceWith('ada', 'provider_linked', 'Google')
    })

    test("another account's session cannot complete it, and the code is used up", async () => {
      const s = setup()
      const code = await linkCode(s, 'mallory')
      expect(await s.service.completeLink('ada', code, s.verifier())).toEqual({
        error: OIDC_LINK_EXPIRED_ERROR,
        ok: false,
        status: 400,
      })
      expect(s.memory.links).toEqual([])
      expect(await s.service.completeLink('mallory', code, s.verifier())).toMatchObject({ ok: false })
    })

    test('a wrong verifier is refused', async () => {
      const s = setup()
      const code = await linkCode(s)
      expect(await s.service.completeLink('ada', code, 'not-the-verifier')).toMatchObject({
        ok: false,
        status: 400,
      })
      expect(s.memory.links).toEqual([])
    })

    test('a link code is good for 5 minutes', async () => {
      const s = setup()
      const code = await linkCode(s)
      s.advance(5 * 60 * 1000 + 1)
      expect(await s.service.completeLink('ada', code, s.verifier())).toMatchObject({
        ok: false,
        status: 400,
      })
    })

    test('a login or signup code does not complete a link', async () => {
      const s = setup({ providers: [provider({ allow_signup: true })] })
      const code = fragmentCode(await s.startAndCallback())
      expect(await s.service.completeLink('ada', code, s.verifier())).toMatchObject({
        ok: false,
        status: 400,
      })
    })

    test('an identity that another account links at the same moment is 409, and tells nobody', async () => {
      const s = setup()
      const code = await linkCode(s)
      s.memory.store.insertOidcLink.mockResolvedValueOnce(null)
      expect(await s.service.completeLink('ada', code, s.verifier())).toMatchObject({
        ok: false,
        status: 409,
      })
      expect(s.deps.wayInChanged).not.toHaveBeenCalled()
    })

    test('an identity linked to another user is 409, and to this user already is a success', async () => {
      const s = setup()
      await s.memory.store.insertOidcLink({
        email: null,
        issuer: 'https://accounts.google.com',
        provider_id: 'google',
        subject: 'sub-1',
        username: 'bob',
      })
      expect(await s.service.completeLink('ada', await linkCode(s), s.verifier())).toEqual({
        error: 'This sign-in is linked to another account already',
        ok: false,
        status: 409,
      })
      expect(await s.service.completeLink('bob', await linkCode(s, 'bob'), s.verifier())).toEqual({
        ok: true,
      })
      expect(s.memory.links).toHaveLength(1)
      expect(s.deps.wayInChanged).not.toHaveBeenCalled()
    })

    test('the domain rule applies to linking', async () => {
      const { startAndCallback } = setup({
        identityFor: () => identity({ email: 'ada@evil.com' }),
        providers: [provider({ allowed_email_domains: ['example.com'] })],
      })
      expect(await startAndCallback({ intent: 'link', username: 'ada' })).toBe(
        `${WEB}/settings?oidc_error=domain_not_allowed#sign-in-providers`,
      )
    })
  })

  describe('the app', () => {
    const APP = 'net.aurboda.oidc://callback'
    const appStart = { client: 'app', intent: 'login' } as const
    const linkAda = (memory: ReturnType<typeof setup>['memory']) =>
      memory.store.insertOidcLink({
        email: null,
        issuer: 'https://accounts.google.com',
        provider_id: 'google',
        subject: 'sub-1',
        username: 'ada',
      })
    const queryCode = (location: string) => new URL(location).searchParams.get('code')!

    test('start keeps the client on the flow', async () => {
      const { service, memory } = setup()
      await service.start('google', appStart)
      expect([...memory.flows.values()]).toMatchObject([{ client: 'app', intent: 'login' }])
    })

    test('a linked identity goes back to the app with a code that trades for a session with the verifier', async () => {
      const { service, memory, startAndCallback, verifier } = setup()
      await linkAda(memory)
      const location = await startAndCallback(appStart)
      expect(location).toMatch(new RegExp(`^${APP}\\?code=`))
      const code = queryCode(location)
      expect(await service.exchange(code, 'not-the-verifier')).toEqual({ ok: false })

      const again = queryCode(await startAndCallback(appStart))
      expect(await service.exchange(again, verifier())).toEqual({
        is_admin: false,
        ok: true,
        token: 'session-ada',
        username: 'ada',
      })
    })

    test.each([
      ['the provider refusing', 'failed', {}, { error: 'access_denied' }],
      [
        'an email outside the allowed domains',
        'domain_not_allowed',
        { allowed_email_domains: ['example.org'] },
        {},
      ],
    ])('%s goes back to the app with ?error=%s', async (_name, error, providerOverrides, extra) => {
      const { startAndCallback } = setup({ providers: [provider(providerOverrides)] })
      expect(await startAndCallback(appStart, extra)).toBe(`${APP}?error=${error}`)
    })

    test('an ID token that does not validate goes back to the app as failed', async () => {
      const { startAndCallback, exchange } = setup()
      exchange.mockRejectedValueOnce(new Error('nonce mismatch'))
      expect(await startAndCallback(appStart)).toBe(`${APP}?error=failed`)
    })

    const querySignupCode = (location: string) => new URL(location).searchParams.get('signup_code')!
    const appSignupSetup = (mode: 'open' | 'invite_only' | 'closed') => {
      const s = setup({ providers: [provider({ allow_signup: true })] })
      s.memory.setSignupMode(mode)
      return s
    }

    test('an unlinked identity on a provider without signup is not_linked, with no code', async () => {
      const { startAndCallback, memory } = setup()
      memory.setSignupMode('open')
      expect(await startAndCallback(appStart)).toBe(`${APP}?error=not_linked`)
      expect(memory.codes.size).toBe(0)
      expect(memory.store.saveOidcCode).not.toHaveBeenCalled()
    })

    test('an unlinked identity on a closed server is signup_closed, with no code', async () => {
      const { startAndCallback, memory } = appSignupSetup('closed')
      expect(await startAndCallback(appStart)).toBe(`${APP}?error=signup_closed`)
      expect(memory.codes.size).toBe(0)
    })

    test('an unlinked identity on an open server gets a signup code that signs up only with the verifier', async () => {
      const { service, startAndCallback, createAccount, verifier } = appSignupSetup('open')
      const location = await startAndCallback(appStart)
      expect(location).toMatch(new RegExp(`^${APP}\\?signup_code=`))
      const code = querySignupCode(location)
      expect(await service.signupInfo(code)).toMatchObject({
        info: { provider_display_name: 'Google', suggested_username: 'ada_lovelace' },
        ok: true,
      })
      expect(await service.signup({ code, username: 'ada', verifier: 'not-the-verifier' })).toMatchObject({
        ok: false,
        status: 400,
      })
      expect(createAccount).not.toHaveBeenCalled()

      const again = querySignupCode(await startAndCallback(appStart))
      expect(await service.signup({ code: again, username: 'ada', verifier: verifier() })).toEqual({
        is_admin: false,
        ok: true,
        token: 'token-ada',
        username: 'ada',
      })
    })

    test('an invite-only server gives the app a signup code only with a valid invitation from the start', async () => {
      const { startAndCallback, service, createAccount, verifier } = appSignupSetup('invite_only')
      expect(await startAndCallback(appStart)).toBe(`${APP}?error=signup_closed`)
      const location = await startAndCallback({ ...appStart, invitation: 'good-invite' })
      expect(location).toMatch(new RegExp(`^${APP}\\?signup_code=`))
      await service.signup({ code: querySignupCode(location), username: 'ada', verifier: verifier() })
      expect(createAccount).toHaveBeenCalledWith(expect.objectContaining({ invitation: 'good-invite' }))
    })

    describe('linking', () => {
      const appLink = { client: 'app', intent: 'link', username: 'ada' } as const
      const queryLinkCode = (location: string) => new URL(location).searchParams.get('link_code')!

      test('start keeps the client on a link flow', async () => {
        const { service, memory } = setup()
        await service.start('google', appLink)
        expect([...memory.flows.values()]).toMatchObject([{ client: 'app', intent: 'link', username: 'ada' }])
      })

      test('the callback sends a link code to the app that only the starting user and verifier complete', async () => {
        const s = setup()
        const location = await s.startAndCallback(appLink)
        expect(location).toMatch(new RegExp(`^${APP}\\?link_code=`))
        const code = queryLinkCode(location)
        expect(await s.service.completeLink('ada', code, 'not-the-verifier')).toMatchObject({ ok: false })

        const other = queryLinkCode(await s.startAndCallback(appLink))
        expect(await s.service.completeLink('mallory', other, s.verifier())).toMatchObject({ ok: false })

        const good = queryLinkCode(await s.startAndCallback(appLink))
        expect(await s.service.completeLink('ada', good, s.verifier())).toEqual({ ok: true })
        expect(s.memory.links).toMatchObject([{ provider_id: 'google', subject: 'sub-1', username: 'ada' }])
      })

      test('a provider refusal on an app link goes back to the app as failed', async () => {
        const { startAndCallback } = setup()
        expect(await startAndCallback(appLink, { error: 'access_denied' })).toBe(`${APP}?error=failed`)
      })

      test('a web link still goes to the settings page', async () => {
        const { startAndCallback } = setup()
        expect(await startAndCallback({ intent: 'link', username: 'ada' })).toMatch(
          new RegExp(`^${WEB}/settings/oidc-link#code=`),
        )
      })
    })

    test('an expired app flow has no client to read and goes to the web login page', async () => {
      const { service, advance } = setup()
      const started = await service.start('google', appStart)
      const state = new URL((started as { authorization_url: string }).authorization_url).searchParams.get(
        'state',
      )!
      advance(10 * 60 * 1000 + 1)
      expect(await service.callback(new URLSearchParams({ code: 'c', state }))).toBe(
        `${WEB}/login?oidc_error=expired`,
      )
    })

    test('a web flow is untouched', async () => {
      const { startAndCallback, memory } = setup()
      await linkAda(memory)
      expect(await startAndCallback()).toMatch(new RegExp(`^${WEB}/login/oidc#code=`))
    })
  })

  describe('confirming it is you', () => {
    const CONFIRM = `${WEB}/confirm/oidc`
    const confirmStart = { confirm: true, intent: 'login' } as const
    const appConfirmStart = { ...confirmStart, client: 'app' } as const
    const linkAda = (memory: ReturnType<typeof setup>['memory']) =>
      memory.store.insertOidcLink({
        email: null,
        issuer: 'https://accounts.google.com',
        provider_id: 'google',
        subject: 'sub-1',
        username: 'ada',
      })

    test.each([
      ['the web', confirmStart, 'confirm'],
      ['the app', appConfirmStart, 'app_confirm'],
    ])(
      '%s asks the provider to check again and keeps on the flow what it is for',
      async (_n, start, client) => {
        const { authorizationUrl, memory, service } = setup()
        await service.start('google', start)
        expect(authorizationUrl).toHaveBeenCalledWith(expect.objectContaining({ maxAgeSeconds: 60 }))
        expect([...memory.flows.values()]).toMatchObject([{ client, intent: 'login' }])
      },
    )

    test.each([
      ['a login', { intent: 'login' }, null],
      ['a login of the app', { client: 'app', intent: 'login' }, 'app'],
      ['a link', { intent: 'link', username: 'ada' }, null],
    ] as const)('%s does not', async (_name, start, client) => {
      const { authorizationUrl, memory, service } = setup()
      await service.start('google', start)
      expect(authorizationUrl.mock.lastCall![0]).toMatchObject({ maxAgeSeconds: undefined })
      expect([...memory.flows.values()]).toMatchObject([{ client }])
    })

    test('a linked identity comes back to the confirm page with a code that trades for a confirmed session', async () => {
      const { confirmations, memory, service, startAndCallback, verifier } = setup()
      await linkAda(memory)
      const location = await startAndCallback(confirmStart)
      expect(location).toMatch(new RegExp(`^${CONFIRM}#code=`))
      expect(await service.exchange(fragmentCode(location), verifier())).toMatchObject({
        ok: true,
        username: 'ada',
      })
      expect(await confirmations.confirmedUntil('ada', 'session-ada')).toEqual(
        new Date(T0.getTime() + 30 * 60_000),
      )
    })

    test.each([
      ['the web', confirmStart, `${CONFIRM}?oidc_error=not_linked`],
      ['the app', appConfirmStart, 'net.aurboda.oidc://callback?error=not_linked'],
    ])('an identity that is not linked never leads to a new account (%s)', async (_name, start, expected) => {
      const { memory, startAndCallback } = setup({ providers: [provider({ allow_signup: true })] })
      memory.setSignupMode('open')
      expect(await startAndCallback(start)).toBe(expected)
      memory.setSignupMode('closed')
      expect(await startAndCallback(start)).toBe(expected)
      expect(memory.store.saveOidcCode).not.toHaveBeenCalled()
    })

    test('the app gets the code of a linked identity as after a login', async () => {
      const { memory, startAndCallback } = setup()
      await linkAda(memory)
      expect(await startAndCallback(appConfirmStart)).toMatch(/^net\.aurboda\.oidc:\/\/callback\?code=/)
    })

    test.each([
      ['the provider refusing', 'failed', {}, { error: 'access_denied' }],
      [
        'an email outside the allowed domains',
        'domain_not_allowed',
        { allowed_email_domains: ['example.org'] },
        {},
      ],
    ])('%s ends on the confirm page as %s', async (_name, error, providerOverrides, extra) => {
      const { startAndCallback } = setup({ providers: [provider(providerOverrides)] })
      expect(await startAndCallback(confirmStart, extra)).toBe(`${CONFIRM}?oidc_error=${error}`)
    })

    test('a sign-in that took too long ends on the confirm page as expired', async () => {
      const { advance, authorizationUrl, service } = setup()
      await service.start('google', confirmStart)
      const { state } = authorizationUrl.mock.lastCall![0]
      advance(10 * 60 * 1000 + 1)
      expect(await service.callback(new URLSearchParams({ code: 'c', state }))).toBe(
        `${CONFIRM}?oidc_error=expired`,
      )
    })

    test('a server of the previous version, during a deploy, takes either flow for a login of the web', async () => {
      const { memory, service } = setup()
      await service.start('google', confirmStart)
      await service.start('google', appConfirmStart)
      for (const { client, intent } of memory.flows.values()) {
        expect(intent).toBe('login')
        expect(client).not.toBe('app')
      }
    })
  })

  describe('links', () => {
    const linked = async (loginMethods: number) => {
      const s = setup({ loginMethods })
      const link = await s.memory.store.insertOidcLink({
        email: 'ada@example.com',
        issuer: 'https://accounts.google.com',
        provider_id: 'google',
        subject: 'sub-1',
        username: 'ada',
      })
      return { ...s, link: link! }
    }

    test('lists the links with the login method count', async () => {
      const { service, link } = await linked(2)
      expect(await service.listLinks('ada')).toEqual({
        links: [
          {
            created_at: T0.toISOString(),
            email: 'ada@example.com',
            id: link.id,
            last_login_at: null,
            provider_display_name: 'Google',
            provider_enabled: true,
            provider_id: 'google',
          },
        ],
        login_methods: 2,
      })
    })

    test('says of each link whether its provider is on', async () => {
      const { service, link } = await linked(1)
      link.provider_enabled = false
      expect((await service.listLinks('ada')).links).toMatchObject([{ provider_enabled: false }])
    })

    test('unlinks when another login method is left', async () => {
      const { deps, service, link, memory } = await linked(2)
      expect(await service.unlink('ada', link.id)).toEqual({ ok: true })
      expect(memory.links).toEqual([])
      expect(deps.wayInChanged).toHaveBeenCalledExactlyOnceWith('ada', 'provider_unlinked', 'Google')
    })

    test('refuses to unlink the last login method', async () => {
      const { deps, service, link, memory } = await linked(1)
      expect(await service.unlink('ada', link.id)).toMatchObject({ ok: false, status: 409 })
      expect(memory.links).toHaveLength(1)
      expect(deps.wayInChanged).not.toHaveBeenCalled()
    })

    test('unlinks a provider that is turned off while another login method is left', async () => {
      const off = await linked(1)
      off.link.provider_enabled = false
      expect(await off.service.unlink('ada', off.link.id)).toEqual({ ok: true })

      const nothingElse = await linked(0)
      nothingElse.link.provider_enabled = false
      expect(await nothingElse.service.unlink('ada', nothingElse.link.id)).toMatchObject({
        ok: false,
        status: 409,
      })
    })

    test("cannot unlink someone else's link", async () => {
      const { service, link } = await linked(2)
      expect(await service.unlink('bob', link.id)).toMatchObject({ ok: false, status: 404 })
    })
  })

  describe('providers found from an email (dynamic)', () => {
    const DYN_ISSUER = 'https://idp.example.org'
    const dynamicProvider = (overrides: Partial<OidcProviderRecord> = {}) =>
      provider({
        allow_signup: true,
        discovered_domains: ['example.org'],
        display_name: 'idp.example.org',
        dynamic: true,
        id: 'dyn-1',
        issuer: DYN_ISSUER,
        preset: null,
        ...overrides,
      })
    const dynIdentity = (overrides: Partial<OidcIdentity> = {}) =>
      identity({ email: 'ada@example.org', iss: DYN_ISSUER, ...overrides })

    test("trustedIdentity keeps a dynamic provider's email_verified only when the address's own discovery leads to it", async () => {
      const dyn = dynamicProvider()
      const vouchesFor = vi.fn(
        async (_p: Pick<OidcProviderRecord, 'issuer'>, email: string) => email === 'ada@example.org',
      )
      expect((await trustedIdentity(dyn, dynIdentity(), vouchesFor)).email_verified).toBe(true)
      expect(vouchesFor).toHaveBeenCalledWith(dyn, 'ada@example.org')
      expect(
        (await trustedIdentity(dyn, dynIdentity({ email: 'mallory@example.org' }), vouchesFor))
          .email_verified,
      ).toBe(false)
      expect((await trustedIdentity(dyn, dynIdentity({ email: undefined }), vouchesFor)).email_verified).toBe(
        false,
      )
      const failing = vi.fn(async () => {
        throw new Error('lookup failed')
      })
      expect((await trustedIdentity(dyn, dynIdentity(), failing)).email_verified).toBe(false)
      vouchesFor.mockClear()
      expect(
        (await trustedIdentity(dyn, dynIdentity({ email_verified: false }), vouchesFor)).email_verified,
      ).toBe(false)
      const configured = provider()
      expect(
        (await trustedIdentity(configured, identity({ email: 'ada@gmail.com' }), vouchesFor)).email_verified,
      ).toBe(true)
      expect(vouchesFor).not.toHaveBeenCalled()
    })

    test('a dynamic provider is not vouched for an address whose discovery leads elsewhere: no email_in_use', async () => {
      const { memory, startAndCallback } = setup({
        identityFor: () => dynIdentity({ email: 'mallory@example.org' }),
        providers: [dynamicProvider()],
        vouches: () => false,
      })
      memory.emails.set('ada', { email: 'mallory@example.org', verified: true })
      expect(await startAndCallback({ intent: 'login' }, {}, 'dyn-1')).toMatch(
        new RegExp(`^${WEB}/signup/oidc#code=`),
      )
    })

    test('the public list leaves dynamic providers out, unless the admin shows them on the login page', async () => {
      const { service } = setup({
        providers: [
          provider(),
          dynamicProvider(),
          dynamicProvider({ id: 'dyn-2', issuer: 'https://shown.example', show_on_login: true }),
          dynamicProvider({
            enabled: false,
            id: 'dyn-3',
            issuer: 'https://off.example',
            show_on_login: true,
          }),
        ],
      })
      expect((await service.listPublicProviders()).map((p) => p.id)).toEqual(['google', 'dyn-2'])
    })

    test('start passes the typed login_hint on, and only that', async () => {
      const { service, authorizationUrl } = setup({ providers: [dynamicProvider()] })
      await service.start('dyn-1', { intent: 'login', login_hint: 'ada@example.org' })
      expect(authorizationUrl).toHaveBeenCalledWith(expect.objectContaining({ loginHint: 'ada@example.org' }))
      await service.start('dyn-1', { intent: 'link', username: 'ada' })
      expect(authorizationUrl.mock.lastCall![0]).toMatchObject({ loginHint: undefined })
    })

    test('start registers an expired provider again first, and answers 502 when that fails', async () => {
      const { service, deps, memory } = setup({ providers: [dynamicProvider()] })
      const renewed = dynamicProvider({ client_id: 'renewed' })
      vi.mocked(deps.ensureRegistered).mockResolvedValueOnce(renewed)
      expect(await service.start('dyn-1', { intent: 'login' })).toMatchObject({ ok: true })
      expect(deps.discover).toHaveBeenCalledWith(renewed)
      vi.mocked(deps.ensureRegistered).mockRejectedValueOnce(new Error('refused'))
      expect(await service.start('dyn-1', { intent: 'login' })).toMatchObject({ ok: false, status: 502 })
      expect(memory.flows.size).toBe(1)
    })

    test('start answers 502, and saves no flow, when the authorization URL is refused', async () => {
      const { service, authorizationUrl, memory } = setup({ providers: [dynamicProvider()] })
      authorizationUrl.mockRejectedValueOnce(new Error('not an https URL'))
      expect(await service.start('dyn-1', { intent: 'login' })).toMatchObject({ ok: false, status: 502 })
      expect(memory.flows.size).toBe(0)
    })

    test('an ID token from another issuer is failed', async () => {
      const { startAndCallback } = setup({
        identityFor: () => dynIdentity({ iss: 'https://evil.example' }),
        providers: [dynamicProvider()],
      })
      expect(await startAndCallback({ intent: 'login' }, {}, 'dyn-1')).toBe(`${WEB}/login?oidc_error=failed`)
    })

    test('a sign-up through a domain that pointed at the issuer keeps the email verified', async () => {
      const { service, startAndCallback, memory, startEmailVerification, verifier } = setup({
        identityFor: () => dynIdentity(),
        providers: [dynamicProvider()],
      })
      const code = fragmentCode(await startAndCallback({ intent: 'login' }, {}, 'dyn-1'))
      await service.signup({ code, username: 'ada', verifier: verifier() })
      expect(memory.emails.get('ada')).toEqual({ email: 'ada@example.org', verified: true })
      expect(startEmailVerification).not.toHaveBeenCalled()
    })

    test('an email in another domain is not taken as verified: the sign-up sends the confirmation link', async () => {
      const { service, startAndCallback, memory, startEmailVerification, verifier } = setup({
        identityFor: () => dynIdentity({ email: 'victim@gmail.com' }),
        providers: [dynamicProvider()],
      })
      const code = fragmentCode(await startAndCallback({ intent: 'login' }, {}, 'dyn-1'))
      expect([...memory.codes.values()]).toMatchObject([{ email_verified: false }])
      await service.signup({ code, username: 'ada', verifier: verifier() })
      expect(memory.emails.get('ada')).toEqual({ email: 'victim@gmail.com', verified: false })
      expect(startEmailVerification).toHaveBeenCalledWith('ada')
    })

    test('the token endpoint refusing the client marks the registration expired', async () => {
      const { startAndCallback, exchange, memory } = setup({ providers: [dynamicProvider()] })
      exchange.mockRejectedValueOnce(oidcClientRefusedError(new Error('invalid_client')))
      expect(await startAndCallback({ intent: 'login' }, {}, 'dyn-1')).toBe(`${WEB}/login?oidc_error=failed`)
      expect(memory.store.expireDynamicOidcRegistration).toHaveBeenCalledWith('dyn-1', T0)
    })

    test('a configured provider refusing the client is not marked', async () => {
      const { startAndCallback, exchange, memory } = setup()
      exchange.mockRejectedValueOnce(oidcClientRefusedError(new Error('invalid_client')))
      await startAndCallback()
      expect(memory.store.expireDynamicOidcRegistration).not.toHaveBeenCalled()
    })

    describe('with the admin switch off', () => {
      const offSetup = () =>
        setup({ dynamicEnabled: false, identityFor: () => dynIdentity(), providers: [dynamicProvider()] })

      test('an account linked already keeps signing in', async () => {
        const { service, memory, startAndCallback, verifier } = offSetup()
        await memory.store.insertOidcLink({
          email: null,
          issuer: DYN_ISSUER,
          provider_id: 'dyn-1',
          subject: 'sub-1',
          username: 'ada',
        })
        const code = fragmentCode(await startAndCallback({ intent: 'login' }, {}, 'dyn-1'))
        expect(await service.exchange(code, verifier())).toMatchObject({ ok: true, username: 'ada' })
      })

      test('an unlinked identity is not_linked, with no signup code', async () => {
        const { startAndCallback, memory } = offSetup()
        expect(await startAndCallback({ intent: 'login' }, {}, 'dyn-1')).toBe(
          `${WEB}/login?oidc_error=not_linked`,
        )
        expect(memory.codes.size).toBe(0)
      })

      test('a link cannot start', async () => {
        const { service } = offSetup()
        expect(await service.start('dyn-1', { intent: 'link', username: 'ada' })).toMatchObject({
          ok: false,
          status: 404,
        })
      })

      test('a signup or link code issued before the switch went off is refused as expired', async () => {
        const s = setup({ identityFor: () => dynIdentity(), providers: [dynamicProvider()] })
        const signupCode = fragmentCode(await s.startAndCallback({ intent: 'login' }, {}, 'dyn-1'))
        const signupVerifier = s.verifier()
        const linkCode = fragmentCode(
          await s.startAndCallback({ intent: 'link', username: 'bob' }, {}, 'dyn-1'),
        )
        vi.mocked(s.deps.dynamicEnabled).mockResolvedValue(false)
        expect(
          await s.service.signup({ code: signupCode, username: 'ada', verifier: signupVerifier }),
        ).toMatchObject({ ok: false, status: 400 })
        expect(await s.service.completeLink('bob', linkCode, s.verifier())).toEqual({
          error: OIDC_LINK_EXPIRED_ERROR,
          ok: false,
          status: 400,
        })
        expect(s.createAccount).not.toHaveBeenCalled()
        expect(s.memory.links).toEqual([])
      })

      test('a configured provider is not affected', async () => {
        const { service } = setup({ dynamicEnabled: false })
        expect(await service.start('google', { intent: 'link', username: 'ada' })).toMatchObject({ ok: true })
      })

      test('a provider the admin shows on the login page takes links and signups as a configured one', async () => {
        const { service, startAndCallback } = setup({
          dynamicEnabled: false,
          identityFor: () => dynIdentity(),
          providers: [dynamicProvider({ show_on_login: true })],
        })
        expect(await service.start('dyn-1', { intent: 'link', username: 'ada' })).toMatchObject({ ok: true })
        expect(await startAndCallback({ intent: 'login' }, {}, 'dyn-1')).toMatch(
          new RegExp(`^${WEB}/signup/oidc#code=`),
        )
      })
    })

    test('start also prunes unused dynamic providers', async () => {
      const { service, memory } = setup()
      await service.start('google', { intent: 'login' })
      expect(memory.store.pruneDynamicOidcProviders).toHaveBeenCalledWith(
        new Date(T0.getTime() - DYNAMIC_PROVIDER_UNUSED_MS),
        DYNAMIC_PROVIDERS_KEPT,
      )
    })
  })
})
