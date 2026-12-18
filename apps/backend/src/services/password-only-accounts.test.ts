import { describe, expect, test, vi } from 'vitest'

import type { OidcLinkRecord, OidcProviderRecord } from './central-oidc.ts'

import { ANY_PASSWORD_ONLY_TTL_MS, createPasswordOnlyAccounts } from './password-only-accounts.ts'

const link = (username: string, providerId: string): OidcLinkRecord => ({
  created_at: new Date(0),
  email: null,
  id: `${username}-${providerId}`,
  issuer: `https://${providerId}.example`,
  last_login_at: null,
  provider_display_name: providerId,
  provider_id: providerId,
  subject: username,
  username,
})

const setup = ({
  passkeys = {} as Record<string, number>,
  links = [] as OidcLinkRecord[],
  enabled = { on: true, off: false } as Record<string, boolean>,
  passwordLogin = {} as Record<string, boolean>,
  uncounted = [] as string[],
  passwordOnlyCount = 2,
  failing = [] as string[],
} = {}) => {
  let clock = 0
  const stored = new Map<string, number>()
  const store = {
    countPasswordOnlyAccounts: vi.fn(async (_usernames: string[]) => passwordOnlyCount),
    getOidcProvider: vi.fn(async (id: string) =>
      id in enabled ? ({ enabled: enabled[id], id } as OidcProviderRecord) : null,
    ),
    getPasswordLogin: vi.fn(async (username: string) => passwordLogin[username] ?? true),
    listOidcLinksForUser: vi.fn(async (username: string) => links.filter((l) => l.username === username)),
    listUncountedPasskeyAccounts: vi.fn(async () => [...uncounted]),
    setPasskeyCount: vi.fn(async (username: string, count: number) => {
      stored.set(username, count)
      return true
    }),
  }
  const countPasskeys = vi.fn(async (username: string) => {
    if (failing.includes(username)) throw new Error('database gone')
    return passkeys[username] ?? 0
  })
  const log = { warn: vi.fn() }
  const accounts = createPasswordOnlyAccounts({
    countPasskeys,
    listUsers: async () => ['ada', 'bob'],
    log,
    now: () => clock,
    store,
  })
  return {
    accounts,
    advance: (ms: number) => {
      clock += ms
    },
    countPasskeys,
    log,
    store,
    stored,
  }
}

describe('createPasswordOnlyAccounts', () => {
  test('counts over every account the server has', async () => {
    const { accounts, store } = setup({ passwordOnlyCount: 4 })
    expect(await accounts.countPasswordOnly()).toBe(4)
    expect(store.countPasswordOnlyAccounts).toHaveBeenCalledWith(['ada', 'bob'])
  })

  test('another way in is a passkey or an enabled linked provider, not a disabled one', async () => {
    const { accounts } = setup({
      links: [link('linked', 'on'), link('stale', 'off'), link('gone', 'missing')],
      passkeys: { keyed: 1 },
    })
    expect(await accounts.hasOtherWayIn('keyed')).toBe(true)
    expect(await accounts.hasOtherWayIn('linked')).toBe(true)
    expect(await accounts.hasOtherWayIn('stale')).toBe(false)
    expect(await accounts.hasOtherWayIn('gone')).toBe(false)
    expect(await accounts.hasOtherWayIn('plain')).toBe(false)
  })

  test('password-only is a known password and no other way in', async () => {
    const { accounts } = setup({ passkeys: { keyed: 2 }, passwordLogin: { sso: false } })
    expect(await accounts.isPasswordOnly('plain')).toBe(true)
    expect(await accounts.isPasswordOnly('keyed')).toBe(false)
    expect(await accounts.isPasswordOnly('sso')).toBe(false)
  })

  test('recording stores the live count', async () => {
    const { accounts, stored } = setup({ passkeys: { ada: 3 } })
    await accounts.recordPasskeyCount('ada')
    expect(stored.get('ada')).toBe(3)
  })

  test('refresh counts every uncounted account, leaving one that fails uncounted', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `user${i}`)
    const { accounts, stored, log } = setup({
      failing: ['user3'],
      passkeys: { user1: 1 },
      uncounted: names,
    })
    await accounts.refreshPasskeyCounts()
    expect(stored.size).toBe(11)
    expect(stored.get('user1')).toBe(1)
    expect(stored.has('user3')).toBe(false)
    expect(log.warn).toHaveBeenCalledTimes(1)
  })

  test('refresh reads at most five databases at a time', async () => {
    const names = Array.from({ length: 12 }, (_, i) => `user${i}`)
    const { accounts, countPasskeys } = setup({ uncounted: names })
    let running = 0
    let most = 0
    countPasskeys.mockImplementation(async () => {
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 1))
      running -= 1
      return 0
    })
    await accounts.refreshPasskeyCounts()
    expect(most).toBe(5)
    expect(countPasskeys).toHaveBeenCalledTimes(12)
  })

  test('whether any is left is remembered for a minute, and forgotten when a passkey changes', async () => {
    const { accounts, advance, store } = setup()
    expect(await accounts.anyPasswordOnly()).toBe(true)
    store.countPasswordOnlyAccounts.mockResolvedValue(0)
    advance(ANY_PASSWORD_ONLY_TTL_MS - 1)
    expect(await accounts.anyPasswordOnly()).toBe(true)
    advance(1)
    expect(await accounts.anyPasswordOnly()).toBe(false)
    store.countPasswordOnlyAccounts.mockResolvedValue(1)
    await accounts.recordPasskeyCount('ada')
    expect(await accounts.anyPasswordOnly()).toBe(true)
  })

  test('a fresh count, as the admin settings take, replaces what was remembered', async () => {
    const { accounts, store } = setup()
    expect(await accounts.anyPasswordOnly()).toBe(true)
    store.countPasswordOnlyAccounts.mockResolvedValue(0)
    expect(await accounts.countPasswordOnly()).toBe(0)
    expect(await accounts.anyPasswordOnly()).toBe(false)
  })
})
