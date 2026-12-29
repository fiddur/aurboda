import { createHash } from 'node:crypto'
import { describe, expect, test, vi } from 'vitest'

import type { SessionConfirmationsApi } from './central-session-confirmations.ts'
import type { UserAccount } from './central-user-accounts.ts'

import { createAuth } from '../auth.ts'
import { createMemoryConfirmationStore } from '../test/confirmations.ts'
import {
  createConfirmationWays,
  createSessionConfirmations,
  hashSessionToken,
} from './session-confirmations.ts'

const T0 = Date.UTC(2026, 11, 28, 12)
const MINUTE = 60_000
const DAY = 24 * 60 * MINUTE
const END = new Date(T0 + 30 * MINUTE)

const setup = (failing: Partial<SessionConfirmationsApi> = {}) => {
  const clock = { now: T0 }
  const auth = createAuth('test-secret-key-32-bytes-long!!!', { now: () => clock.now })
  const { rows, store } = createMemoryConfirmationStore()
  const log = { error: vi.fn() }
  const confirmations = createSessionConfirmations({
    auth,
    log,
    now: () => new Date(clock.now),
    store: { ...store, ...failing },
  })
  /** The token of a session of `username` that began to wait now. */
  const waiting = async (username = 'alice') => {
    const token = auth.createToken(username, { renewable: true })
    const row = {
      confirmed_from: new Date(clock.now + 3 * DAY),
      confirmed_until: new Date(clock.now + 6 * DAY),
      token_hash: hashSessionToken(token),
      username,
    }
    await store.startConfirmationWait(row, new Date(clock.now), async () => {})
    return token
  }
  return { auth, clock, confirmations, log, rows, store, waiting }
}

const tableMissing = async (): Promise<never> => {
  throw new Error('relation "session_confirmations" does not exist')
}

describe('signIn', () => {
  test('gives a working token, confirmed at once and until just before 30 minutes', async () => {
    const { auth, clock, confirmations } = setup()
    const token = await confirmations.signIn('alice')
    expect(auth.getUsernameFromToken(token)).toBe('alice')

    expect(await confirmations.confirmedUntil('alice', token)).toEqual(END)
    clock.now = END.getTime() - 1
    expect(await confirmations.confirmedUntil('alice', token)).toEqual(END)
    clock.now = END.getTime()
    expect(await confirmations.confirmedUntil('alice', token)).toBeNull()
  })

  test('reading does not extend it', async () => {
    const { clock, confirmations } = setup()
    const token = await confirmations.signIn('alice')
    for (let minute = 0; minute < 30; minute++) {
      clock.now = T0 + minute * MINUTE
      expect(await confirmations.confirmedUntil('alice', token)).toEqual(END)
    }
    clock.now = END.getTime()
    expect(await confirmations.confirmedUntil('alice', token)).toBeNull()
  })

  test('mints with the options it is given', async () => {
    const { auth, confirmations } = setup()
    const issuedAt = new Date(T0 - 1000)
    const token = await confirmations.signIn('alice', { issuedAt, renewable: true })
    expect(auth.readToken(token)).toEqual({
      issuedAt: issuedAt.getTime(),
      renewable: true,
      username: 'alice',
    })
  })

  test('confirms only the token it gave', async () => {
    const { auth, confirmations } = setup()
    await confirmations.signIn('alice')
    expect(await confirmations.confirmedUntil('alice', auth.createToken('alice'))).toBeNull()
  })

  test('stores the SHA-256 of the token and nothing of the token itself', async () => {
    const { confirmations, rows } = setup()
    const token = await confirmations.signIn('alice')
    const [row] = rows.values()
    expect(row.token_hash).toBe(createHash('sha256').update(token).digest('hex'))
    expect(JSON.stringify([...rows])).not.toContain(token)
  })

  test('a store that fails is logged without the token, and the token works, unconfirmed', async () => {
    const { auth, confirmations, log } = setup({ saveSessionConfirmation: tableMissing })
    const token = await confirmations.signIn('alice')
    expect(auth.getUsernameFromToken(token)).toBe('alice')
    expect(await confirmations.confirmedUntil('alice', token)).toBeNull()
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(log.error.mock.calls.flat().map(String).join(' ')).not.toContain(token)
  })
})

describe('signIn and the waits of the account', () => {
  test('ends them all, also one that is over, and leaves the confirmations of other sessions', async () => {
    const { clock, confirmations, waiting } = setup()
    const over = await waiting()
    clock.now = T0 + 4 * DAY
    const running = await waiting()
    clock.now += MINUTE
    const bobs = await waiting('bob')
    const other = await confirmations.signIn('carol')
    expect(await confirmations.confirmedUntil('alice', over)).not.toBeNull()
    expect(await confirmations.waitUntil('alice', running)).not.toBeNull()

    const first = await confirmations.signIn('alice')
    const second = await confirmations.signIn('alice')
    expect(await confirmations.confirmedUntil('alice', over)).toBeNull()
    expect(await confirmations.waitUntil('alice', running)).toBeNull()
    expect(await confirmations.waitUntil('bob', bobs)).not.toBeNull()
    for (const token of [first, second]) {
      expect(await confirmations.confirmedUntil('alice', token)).not.toBeNull()
    }
    expect(await confirmations.confirmedUntil('carol', other)).not.toBeNull()
  })

  test('ends them also when the sign-in could not be recorded', async () => {
    const { confirmations, log, waiting } = setup({ saveSessionConfirmation: tableMissing })
    const token = await waiting()
    await confirmations.signIn('alice')
    expect(await confirmations.waitUntil('alice', token)).toBeNull()
    expect(log.error).toHaveBeenCalledTimes(1)
  })

  test('confirms the new session also when they could not be ended, which is logged without the token', async () => {
    const { confirmations, log } = setup({ endConfirmationWaits: tableMissing })
    const token = await confirmations.signIn('alice')
    expect(await confirmations.confirmedUntil('alice', token)).toEqual(END)
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(log.error.mock.calls.flat().map(String).join(' ')).not.toContain(token)
  })
})

describe('a wait', () => {
  test('counts for nothing until just before three days, and then as confirmed until just before six', async () => {
    const { clock, confirmations, waiting } = setup()
    const token = await waiting()
    const [from, until] = [new Date(T0 + 3 * DAY), new Date(T0 + 6 * DAY)]
    const both = () =>
      Promise.all([confirmations.waitUntil('alice', token), confirmations.confirmedUntil('alice', token)])

    expect(await both()).toEqual([from, null])
    clock.now = from.getTime() - 1
    expect(await both()).toEqual([from, null])
    clock.now = from.getTime()
    expect(await both()).toEqual([null, until])
    clock.now = until.getTime() - 1
    expect(await both()).toEqual([null, until])
    clock.now = until.getTime()
    expect(await both()).toEqual([null, null])
  })

  test('is only of its own token and account', async () => {
    const { auth, confirmations, waiting } = setup()
    const token = await waiting()
    expect(await confirmations.waitUntil('bob', token)).toBeNull()
    expect(await confirmations.waitUntil('alice', auth.createToken('alice'))).toBeNull()
  })

  test('goes over to a renewed session with the same times, and stays with the old one', async () => {
    const { auth, clock, confirmations, waiting } = setup()
    const old = await waiting()
    clock.now += DAY
    const renewed = auth.createToken('alice', { renewable: true })
    await confirmations.carryOver(old, renewed)
    for (const token of [old, renewed]) {
      expect(await confirmations.waitUntil('alice', token)).toEqual(new Date(T0 + 3 * DAY))
    }
  })

  test('is not what a sign-in gives', async () => {
    const { confirmations } = setup()
    expect(await confirmations.waitUntil('alice', await confirmations.signIn('alice'))).toBeNull()
  })
})

describe('confirmedUntil', () => {
  test("another account's row does not count", async () => {
    const { confirmations } = setup()
    const token = await confirmations.signIn('alice')
    expect(await confirmations.confirmedUntil('bob', token)).toBeNull()
  })

  test('a row that has not begun does not count', async () => {
    const { clock, confirmations } = setup()
    const token = await confirmations.signIn('alice')
    clock.now = T0 - 1
    expect(await confirmations.confirmedUntil('alice', token)).toBeNull()
  })
})

describe('carryOver', () => {
  test('gives the new token what is left, with the same end, however often it is carried', async () => {
    const { auth, clock, confirmations } = setup()
    let token = await confirmations.signIn('alice')
    for (const minutes of [10, 20, 29]) {
      clock.now = T0 + minutes * MINUTE
      const next = auth.createToken('alice', { renewable: true })
      await confirmations.carryOver(token, next)
      expect(await confirmations.confirmedUntil('alice', next)).toEqual(END)
      token = next
    }
    clock.now = END.getTime()
    expect(await confirmations.confirmedUntil('alice', token)).toBeNull()
  })

  test('an ended confirmation and a token without one give nothing', async () => {
    const { auth, clock, confirmations, rows } = setup()
    const ended = await confirmations.signIn('alice')
    clock.now = END.getTime()
    for (const from of [ended, auth.createToken('alice')]) {
      const next = auth.createToken('alice')
      await confirmations.carryOver(from, next)
      expect(await confirmations.confirmedUntil('alice', next)).toBeNull()
    }
    expect(rows.size).toBe(1)
  })

  test('a store that fails is logged without a token, and does not reject', async () => {
    const { confirmations, log } = setup({ copySessionConfirmation: tableMissing })
    await expect(confirmations.carryOver('old-token', 'new-token')).resolves.toBeUndefined()
    expect(log.error).toHaveBeenCalledTimes(1)
    expect(log.error.mock.calls.flat().map(String).join(' ')).not.toMatch(/old-token|new-token/)
  })
})

describe('createConfirmationWays', () => {
  const NOW = new Date(T0)

  const ways = ({
    passwordLogin = false,
    passwordsOn = true,
    passkeys = 0,
    links = [] as { provider_id: string; email: string | null }[],
    disabled = [] as string[],
    account = null as Partial<UserAccount> | null,
    emailConfigured = true,
    nameAllowed = true,
  } = {}) =>
    createConfirmationWays({
      countPasskeys: async () => passkeys,
      emailConfigured: async () => emailConfigured,
      isValidUsername: () => nameAllowed,
      now: () => NOW,
      passwordSignIn: async () => passwordsOn,
      store: {
        getOidcProvider: async (id: string) => ({
          display_name: `The ${id}`,
          enabled: !disabled.includes(id),
          id,
        }),
        getPasswordLogin: async () => passwordLogin,
        getUserAccount: async () => account,
        listOidcLinksForUser: async () => links,
      } as never,
    })('alice')

  const nothing = { passkey: false, password: false, providers: [], recovery_email: false }
  const google = { email: 'alice@example.com', provider_id: 'google' }
  const viaGoogle = { display_name: 'The google', id: 'google', login_hint: 'alice@example.com' }

  test('an account with nothing', async () => {
    expect(await ways()).toEqual(nothing)
  })

  test('only a password', async () => {
    expect(await ways({ passwordLogin: true })).toEqual({ ...nothing, password: true })
  })

  test('only a passkey', async () => {
    expect(await ways({ passkeys: 2 })).toEqual({ ...nothing, passkey: true })
  })

  test('only a provider, with the email of its link', async () => {
    expect(await ways({ links: [google] })).toEqual({ ...nothing, providers: [viaGoogle] })
  })

  test('a disabled provider is no way', async () => {
    expect(await ways({ disabled: ['google'], links: [google] })).toEqual(nothing)
  })

  test('two links at one provider are one way, with the first email there is', async () => {
    const links = [{ email: null, provider_id: 'google' }, google, { ...google, email: 'b@example.com' }]
    expect(await ways({ links })).toEqual({ ...nothing, providers: [viaGoogle] })
  })

  test('a link without an email gives no hint', async () => {
    const { providers } = await ways({ links: [{ ...google, email: null }] })
    expect(providers).toEqual([{ ...viaGoogle, login_hint: null }])
  })

  describe('with password sign-in off, as POST /login takes the password', () => {
    const off = { passwordLogin: true, passwordsOn: false }

    test.each([
      ['no other way', {}, true],
      ['only a disabled provider besides', { disabled: ['google'], links: [google] }, true],
      ['a passkey', { passkeys: 1 }, false],
      ['a provider', { links: [google] }, false],
    ])('%s', async (_name, other, password) => {
      expect((await ways({ ...off, ...other })).password).toBe(password)
    })
  })

  describe('recovery by email', () => {
    const verified = {
      email: 'alice@example.com',
      email_recovery_from: null,
      email_verified_at: new Date(T0 - 1),
    }

    test.each([
      ['a verified address', { account: verified }, true],
      ['a hold that is over', { account: { ...verified, email_recovery_from: new Date(T0) } }, true],
      ['a hold', { account: { ...verified, email_recovery_from: new Date(T0 + 1) } }, false],
      ['an address that is not verified', { account: { ...verified, email_verified_at: null } }, false],
      ['no address', { account: { ...verified, email: null } }, false],
      ['a server that sends no email', { account: verified, emailConfigured: false }, false],
      ['a name recovery refuses', { account: verified, nameAllowed: false }, false],
    ])('%s', async (_name, options, recovery_email) => {
      expect(await ways(options)).toEqual({ ...nothing, recovery_email })
    })
  })
})
