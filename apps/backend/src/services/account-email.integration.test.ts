import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import format from 'pg-format'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest'

import { createAuth } from '../auth.ts'
import {
  createUserRole,
  isInvalidPasswordError,
  loginToUserDb,
  setUserPassword,
  userDbName,
} from '../db/index.ts'
import { createRolePool, type UserDb, withTransaction } from '../db/pool.ts'
import { type AccountRecoveryDeps, createAccountRecovery, hashEmailLinkToken } from './account-recovery.ts'
import { type CentralDb, createCentralDb } from './central-db.ts'
import { createPasswordChange, createPasswordRemoval, type PasswordRemovalDeps } from './password-change.ts'
import { createTokenBucketLimiter } from './rate-limit.ts'
import { createSessionConfirmations } from './session-confirmations.ts'
import { createSessionRevocation, endSessions } from './session-revocation.ts'
import { createSessionsValidFrom } from './sessions-valid-from.ts'
import { createWaysIn } from './ways-in.ts'

const CONTAINER_TIMEOUT = 120_000

const adminUri = () => {
  const uri = inject('pgAdminUri')
  if (!uri) {
    throw new Error('Test database not available: this run started without the integration global setup')
  }
  return new URL(uri)
}

const databaseUri = (database: string) => {
  const uri = adminUri()
  uri.pathname = `/${database}`
  return uri.toString()
}

const suffix = randomBytes(4).toString('hex')
const centralDatabase = `central_mail_${suffix}`
let admin: Client
let centralPool: UserDb
let centralDb: CentralDb

beforeAll(async () => {
  admin = new Client({ connectionString: adminUri().toString() })
  await admin.connect()
  await admin.query(format('CREATE DATABASE %I', centralDatabase))
  centralPool = createRolePool({ connectionString: databaseUri(centralDatabase), max: 3 })
  centralDb = createCentralDb({
    getClient: async () => centralPool,
    withTransaction: (fn) => withTransaction(centralPool, fn),
  })
  // Twice, as every start runs it: the table, index and columns are created once and kept.
  await centralDb.initializeCentralDb()
  await centralDb.initializeCentralDb()
}, CONTAINER_TIMEOUT)

afterAll(async () => {
  await centralPool?.end()
  await admin?.query(format('DROP DATABASE IF EXISTS %I WITH (FORCE)', centralDatabase)).catch(() => {})
  await admin?.end()
})

beforeEach(async () => {
  await centralPool.query('TRUNCATE TABLE account_email_tokens, session_confirmations, user_accounts')
})

const inAnHour = () => new Date(Date.now() + 3_600_000)

describe('user_accounts.email_verified_at', () => {
  test('a new or cleared address is unverified, the same one keeps its verification', async () => {
    await centralDb.ensureUserAccount('alice', { createdAt: new Date(), preExisting: false })
    expect(await centralDb.setUserEmail('alice', 'alice@example.com', inAnHour())).toMatchObject({
      email_verified_at: null,
    })

    expect(await centralDb.markEmailVerified('alice', 'alice@example.com')).toBe('verified')
    const verified = await centralDb.getUserAccount('alice')
    expect(verified?.email_verified_at).toBeInstanceOf(Date)

    expect(
      (await centralDb.setUserEmail('alice', 'alice@example.com', inAnHour()))?.email_verified_at,
    ).toEqual(verified?.email_verified_at)
    expect(
      (await centralDb.setUserEmail('alice', 'other@example.com', inAnHour()))?.email_verified_at,
    ).toBeNull()
    await centralDb.markEmailVerified('alice', 'other@example.com')
    expect((await centralDb.setUserEmail('alice', null, inAnHour()))?.email_verified_at).toBeNull()
  })

  test('replacing or clearing a verified address starts a recovery hold; anything else leaves it', async () => {
    const [first, second, third] = ['2027-01-01', '2027-01-02', '2027-01-03'].map((day) => new Date(day))
    const set = async (email: string | null, recoveryFrom: Date) =>
      (await centralDb.setUserEmail('alice', email, recoveryFrom))?.email_recovery_from
    await centralDb.ensureUserAccount('alice', { createdAt: new Date(), preExisting: false })

    expect(await set('alice@example.com', first)).toBeNull()
    expect(await set('typo@example.com', first)).toBeNull()
    await centralDb.markEmailVerified('alice', 'typo@example.com')
    expect(await set('typo@example.com', first)).toBeNull()

    expect(await set('new@example.com', first)).toEqual(first)
    expect((await centralDb.getUserAccount('alice'))?.email_recovery_from).toEqual(first)
    expect(await set('newer@example.com', second)).toEqual(first)

    await centralDb.markEmailVerified('alice', 'newer@example.com')
    expect(await set('newer@example.com', second)).toEqual(first)
    expect(await set(null, third)).toEqual(third)
    expect(await set('again@example.com', first)).toEqual(third)
  })

  test('markEmailVerified does nothing once the address changed', async () => {
    await centralDb.ensureUserAccount('alice', { createdAt: new Date(), preExisting: false })
    await centralDb.setUserEmail('alice', 'new@example.com', inAnHour())
    expect(await centralDb.markEmailVerified('alice', 'old@example.com')).toBe('changed')
    expect((await centralDb.getUserAccount('alice'))?.email_verified_at).toBeNull()
  })

  test('one account can have an address verified, compared without case', async () => {
    for (const [name, email] of [
      ['alice', 'Alice@Example.com'],
      ['bob', 'alice@example.com'],
    ] as const) {
      await centralDb.ensureUserAccount(name, { createdAt: new Date(), preExisting: false })
      await centralDb.setUserEmail(name, email, inAnHour())
    }
    expect(await centralDb.getAccountByVerifiedEmail('alice@example.com')).toBeNull()
    expect(await centralDb.markEmailVerified('alice', 'Alice@Example.com')).toBe('verified')
    expect(await centralDb.markEmailVerified('bob', 'alice@example.com')).toBe('in_use')
    expect((await centralDb.getUserAccount('bob'))?.email_verified_at).toBeNull()
    expect((await centralDb.getAccountByVerifiedEmail('ALICE@example.com'))?.username).toBe('alice')

    await centralDb.setUserEmail('alice', 'new@example.com', inAnHour())
    expect(await centralDb.markEmailVerified('bob', 'alice@example.com')).toBe('verified')
  })
})

describe('separating the accounts that share a verified address', () => {
  const insert = async (
    username: string,
    email: string,
    { createdAt, verified = true }: { createdAt: string | null; verified?: boolean },
  ) =>
    centralPool.query(
      `INSERT INTO user_accounts (username, email, created_at, email_verified_at) VALUES ($1, $2, $3, $4)`,
      [username, email, createdAt, verified ? '2026-12-20T00:00:00Z' : null],
    )

  const verifiedUsernames = async () =>
    (
      await centralPool.query<{ username: string }>(
        'SELECT username FROM user_accounts WHERE email_verified_at IS NOT NULL ORDER BY username',
      )
    ).rows.map(({ username }) => username)

  beforeEach(async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    await centralPool.query('DROP INDEX IF EXISTS user_accounts_verified_email')
    await centralPool.query(`DELETE FROM server_settings WHERE key = 'withdrawn_email_verifications'`)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('the oldest keeps it, the others keep the address unverified and are listed', async () => {
    await insert('newer', 'shared@example.com', { createdAt: '2026-11-02T00:00:00Z' })
    await insert('older', 'Shared@Example.com', { createdAt: '2026-11-01T00:00:00Z' })
    await insert('newest', 'shared@example.com', { createdAt: '2026-12-01T00:00:00Z' })
    await insert('claimed', 'shared@example.com', { createdAt: '2026-01-01T00:00:00Z', verified: false })
    await insert('dated', 'family@example.com', { createdAt: '2026-01-01T00:00:00Z' })
    await insert('undated', 'family@example.com', { createdAt: null })
    await insert('alone', 'alone@example.com', { createdAt: '2026-11-05T00:00:00Z' })

    await centralDb.initializeCentralDb()

    expect(await verifiedUsernames()).toEqual(['alone', 'older', 'undated'])
    expect((await centralDb.getUserAccount('newer'))?.email).toBe('shared@example.com')
    expect(await centralDb.getServerSetting('withdrawn_email_verifications')).toEqual([
      'dated',
      'newer',
      'newest',
    ])

    await centralDb.setServerSetting('withdrawn_email_verifications', [])
    await centralDb.initializeCentralDb()
    expect(await centralDb.getServerSetting('withdrawn_email_verifications')).toEqual([])
    expect(await verifiedUsernames()).toEqual(['alone', 'older', 'undated'])
  })

  test('lists nobody when no address is shared', async () => {
    await insert('alice', 'alice@example.com', { createdAt: '2026-11-01T00:00:00Z' })
    await insert('bob', 'bob@example.com', { createdAt: '2026-11-01T00:00:00Z' })
    await centralDb.initializeCentralDb()
    expect(await verifiedUsernames()).toEqual(['alice', 'bob'])
    expect(await centralDb.getServerSetting('withdrawn_email_verifications')).toBeNull()
  })
})

describe('account_email_tokens', () => {
  const issue = (token_hash: string, purpose: 'verify' | 'reset' = 'reset', expires_at = inAnHour()) =>
    centralDb.issueAccountEmailToken({
      email: 'alice@example.com',
      expires_at,
      purpose,
      token_hash,
      username: 'alice',
    })

  test('a token is consumed once, for its own purpose only', async () => {
    await issue('h1')
    expect(await centralDb.consumeAccountEmailToken('h1', 'verify')).toBeNull()
    expect(await centralDb.consumeAccountEmailToken('h1', 'reset')).toEqual({
      email: 'alice@example.com',
      username: 'alice',
    })
    expect(await centralDb.consumeAccountEmailToken('h1', 'reset')).toBeNull()
    expect(await centralDb.consumeAccountEmailToken('unknown', 'reset')).toBeNull()
  })

  test('a peek names the account of a usable token and leaves it usable', async () => {
    await issue('h1')
    await issue('v1', 'verify')
    const named = { email: 'alice@example.com', username: 'alice' }
    expect(await centralDb.peekAccountEmailToken('h1', 'reset')).toEqual(named)
    expect(await centralDb.peekAccountEmailToken('h1', 'reset')).toEqual(named)
    expect(await centralDb.peekAccountEmailToken('h1', 'verify')).toBeNull()
    expect(await centralDb.peekAccountEmailToken('unknown', 'reset')).toBeNull()

    expect(await centralDb.consumeAccountEmailToken('h1', 'reset')).toEqual(named)
    expect(await centralDb.peekAccountEmailToken('h1', 'reset')).toBeNull()

    await issue('old', 'reset', new Date(Date.now() - 1000))
    expect(await centralDb.peekAccountEmailToken('old', 'reset')).toBeNull()
  })

  test('a use that fails leaves the token unused', async () => {
    await issue('h2')
    await expect(
      centralDb.consumeAccountEmailToken('h2', 'reset', async () => {
        throw new Error('password not saved')
      }),
    ).rejects.toThrow('password not saved')
    expect(await centralDb.consumeAccountEmailToken('h2', 'reset')).not.toBeNull()
  })

  test('the use reads and writes accounts on the transaction holding the token', async () => {
    await centralDb.ensureUserAccount('alice', { createdAt: new Date(), preExisting: false })
    await centralDb.setPasswordLogin('alice', false)
    await issue('h4')
    const seen: { outside?: boolean; username?: string } = {}
    await centralDb.consumeAccountEmailToken('h4', 'reset', async (consumed, accounts) => {
      seen.username = (await accounts.getUserAccount(consumed.username))?.username
      await accounts.setPasswordLogin(consumed.username, true)
      seen.outside = await centralDb.getPasswordLogin(consumed.username)
    })
    expect(seen).toEqual({ outside: false, username: 'alice' })
    expect(await centralDb.getPasswordLogin('alice')).toBe(true)
  })

  test('a use that fails after an account write rolls the write back', async () => {
    await centralDb.ensureUserAccount('alice', { createdAt: new Date(), preExisting: false })
    await centralDb.setPasswordLogin('alice', false)
    await issue('h5')
    await expect(
      centralDb.consumeAccountEmailToken('h5', 'reset', async (consumed, accounts) => {
        await accounts.setPasswordLogin(consumed.username, true)
        throw new Error('role locked')
      }),
    ).rejects.toThrow('role locked')
    expect(await centralDb.getPasswordLogin('alice')).toBe(false)
    expect(await centralDb.consumeAccountEmailToken('h5', 'reset')).not.toBeNull()
  })

  test('two concurrent uses of one token: only one runs and succeeds', async () => {
    await issue('h3')
    let uses = 0
    const use = async () => {
      uses++
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    const results = await Promise.all([
      centralDb.consumeAccountEmailToken('h3', 'reset', use),
      centralDb.consumeAccountEmailToken('h3', 'reset', use),
    ])
    expect(results.filter((r) => r !== null)).toHaveLength(1)
    expect(uses).toBe(1)
  })

  test('an expired token is refused and pruned at the next issue', async () => {
    await issue('old', 'verify', new Date(Date.now() - 1000))
    expect(await centralDb.consumeAccountEmailToken('old', 'verify')).toBeNull()
    await centralDb.issueAccountEmailToken({
      email: 'bob@example.com',
      expires_at: inAnHour(),
      purpose: 'reset',
      token_hash: 'bob1',
      username: 'bob',
    })
    const rows = await centralPool.query('SELECT token_hash FROM account_email_tokens ORDER BY token_hash')
    expect(rows.rows.map((r) => r.token_hash)).toEqual(['bob1'])
  })

  test("issuing a token drops the user's earlier unused ones of that purpose only", async () => {
    await issue('v1', 'verify')
    await issue('r1', 'reset')
    await issue('r2', 'reset')
    expect(await centralDb.consumeAccountEmailToken('r1', 'reset')).toBeNull()
    expect(await centralDb.consumeAccountEmailToken('v1', 'verify')).not.toBeNull()
    expect(await centralDb.consumeAccountEmailToken('r2', 'reset')).not.toBeNull()
  })

  test('deleteAllCentralUserData removes the tokens', async () => {
    await issue('h1')
    expect((await centralDb.deleteAllCentralUserData('alice')).account_email_tokens).toBe(1)
  })
})

describe('user_accounts.sessions_valid_from', () => {
  const at = (iso: string) => new Date(iso)

  test('is set, never lowered, and false for an account without a row', async () => {
    await centralDb.ensureUserAccount('alice', { createdAt: new Date(), preExisting: false })
    expect(await centralDb.setSessionsValidFrom('alice', at('2026-12-15T12:00:00.123Z'))).toBe(true)
    expect(await centralDb.setSessionsValidFrom('alice', at('2026-12-15T11:00:00Z'))).toBe(true)
    expect(await centralDb.listSessionsValidFrom()).toEqual([
      { sessions_valid_from: at('2026-12-15T12:00:00.123Z'), username: 'alice' },
    ])
    expect(await centralDb.setSessionsValidFrom('alice', at('2026-12-15T13:00:00Z'))).toBe(true)
    expect((await centralDb.listSessionsValidFrom())[0].sessions_valid_from).toEqual(
      at('2026-12-15T13:00:00Z'),
    )
    expect(await centralDb.setSessionsValidFrom('nobody', at('2026-12-15T12:00:00Z'))).toBe(false)
  })

  test('lists only the accounts that have one', async () => {
    await centralDb.ensureUserAccount('alice', { createdAt: new Date(), preExisting: false })
    await centralDb.ensureUserAccount('bob', { createdAt: new Date(), preExisting: false })
    await centralDb.setSessionsValidFrom('bob', at('2026-12-15T12:00:00Z'))
    expect((await centralDb.listSessionsValidFrom()).map((row) => row.username)).toEqual(['bob'])
  })

  const issueReset = (token_hash: string) =>
    centralDb.issueAccountEmailToken({
      email: 'alice@example.com',
      expires_at: inAnHour(),
      purpose: 'reset',
      token_hash,
      username: 'alice',
    })

  test('a write in a token use commits with the token, and rolls back when the use fails', async () => {
    await centralDb.ensureUserAccount('alice', { createdAt: new Date(), preExisting: false })
    await issueReset('s1')
    await expect(
      centralDb.consumeAccountEmailToken('s1', 'reset', async (consumed, accounts) => {
        await accounts.setSessionsValidFrom(consumed.username, at('2026-12-15T12:00:00Z'))
        throw new Error('role locked')
      }),
    ).rejects.toThrow('role locked')
    expect(await centralDb.listSessionsValidFrom()).toEqual([])

    await centralDb.consumeAccountEmailToken('s1', 'reset', async (consumed, accounts) => {
      await accounts.setSessionsValidFrom(consumed.username, at('2026-12-15T12:00:00Z'))
    })
    expect(await centralDb.listSessionsValidFrom()).toHaveLength(1)
  })

  const SECRET = 'test-secret-key-32-bytes-long!!!'

  const signedInAlice = async () => {
    await centralDb.ensureUserAccount('alice', { createdAt: new Date(), preExisting: false })
    await centralDb.setUserEmail('alice', 'alice@example.com', inAnHour())
    await centralDb.markEmailVerified('alice', 'alice@example.com')
    const cache = createSessionsValidFrom({ list: centralDb.listSessionsValidFrom })
    await cache.refresh()
    const auth = createAuth(SECRET, { sessionsValidFrom: cache.get })
    const confirmations = createSessionConfirmations({ auth, store: centralDb })
    const oldSession = auth.createToken('alice', { issuedAt: new Date(Date.now() - 1000) })
    expect(auth.getUsernameFromToken(oldSession)).toBe('alice')
    return { auth, cache, confirmations, oldSession }
  }

  const attempt = () => ({ allowed: true as const, inconclusive: () => {}, succeeded: () => {} })

  const freshAuth = async () => {
    const cache = createSessionsValidFrom({ list: centralDb.listSessionsValidFrom })
    await cache.refresh()
    return createAuth(SECRET, { sessionsValidFrom: cache.get })
  }

  type SignedInAlice = Awaited<ReturnType<typeof signedInAlice>>

  const resetRecovery = (
    { auth, cache, confirmations }: SignedInAlice,
    overrides: Partial<AccountRecoveryDeps> = {},
  ) =>
    createAccountRecovery({
      audit: async () => {},
      centralDb,
      clearFailedLogins: () => {},
      createSessionToken: (username, issuedAt) => confirmations.signIn(username, { issuedAt }),
      isValidUsername: () => true,
      mailer: { isConfigured: async () => true, send: async () => ({ ok: true }) },
      newToken: () => 'reset-token',
      passwordSignIn: async () => true,
      pruneAuditLog: async () => {},
      recoveryLimiter: createTokenBucketLimiter({ capacity: 5, refill_per_second: 0 }, Date.now),
      sessionsEnded: cache.set,
      setPassword: async (username, _password, accounts) => {
        await accounts.setPasswordLogin(username, true)
      },
      verificationLimiter: createTokenBucketLimiter({ capacity: 5, refill_per_second: 0 }, Date.now),
      waysIn: createWaysIn({ auth }),
      webHost: 'https://aurboda.example',
      ...overrides,
    })

  test('a password reset refuses the older sessions, here and in another process, and the new one works', async () => {
    const alice = await signedInAlice()
    const { auth, confirmations, oldSession } = alice
    const recovery = resetRecovery(alice)
    await recovery.requestRecovery('alice')
    expect(
      (
        await centralPool.query('SELECT 1 FROM account_email_tokens WHERE token_hash = $1', [
          hashEmailLinkToken('reset-token'),
        ])
      ).rowCount,
    ).toBe(1)

    const completed = await recovery.completeRecovery('reset-token', 'new password')
    if (!completed.ok) throw new Error('recovery failed')
    expect(() => auth.getUsernameFromToken(oldSession)).toThrow('unauthenticated')
    expect(auth.getUsernameFromToken(completed.token)).toBe('alice')
    expect(await confirmations.confirmedUntil('alice', completed.token)).toBeInstanceOf(Date)

    const elsewhere = await freshAuth()
    expect(() => elsewhere.getUsernameFromToken(oldSession)).toThrow('unauthenticated')
    expect(elsewhere.getUsernameFromToken(completed.token)).toBe('alice')
  })

  test('a password change refuses the older sessions, here and in another process, and the new one works', async () => {
    const { auth, cache, confirmations, oldSession } = await signedInAlice()
    const change = createPasswordChange({
      audit: async () => {},
      checkPassword: async (_username, password) => password === 'old password',
      createSessionToken: (username, issuedAt) => confirmations.signIn(username, { issuedAt }),
      getPasswordLogin: centralDb.getPasswordLogin,
      hasAccountRow: async (username) => (await centralDb.getUserAccount(username)) !== null,
      auth,
      mailer: { sendAccountEmail: async () => 'sent' },
      passwordSignIn: async () => true,
      sessionsEnded: cache.set,
      setPassword: async () => {},
      setSessionsValidFrom: centralDb.setSessionsValidFrom,
    })

    const body = { current_password: 'old password', new_password: 'new' }
    const result = await change('alice', body, attempt, oldSession)
    if (!result.ok) throw new Error(`change failed: ${result.error}`)
    expect(() => auth.getUsernameFromToken(oldSession)).toThrow('unauthenticated')
    expect(auth.getUsernameFromToken(result.token)).toBe('alice')
    expect(await confirmations.confirmedUntil('alice', result.token)).toBeInstanceOf(Date)

    const elsewhere = await freshAuth()
    expect(() => elsewhere.getUsernameFromToken(oldSession)).toThrow('unauthenticated')
    expect(elsewhere.getUsernameFromToken(result.token)).toBe('alice')
  })

  test('a password change whose session is signed out while the password is saved leaves no session to it', async () => {
    const { auth, cache, confirmations, oldSession } = await signedInAlice()
    const ending = { sessionsEnded: cache.set, setSessionsValidFrom: centralDb.setSessionsValidFrom }
    const createSessionToken = vi.fn((username: string, issuedAt: Date) =>
      confirmations.signIn(username, { issuedAt }),
    )
    const change = createPasswordChange({
      ...ending,
      audit: async () => {},
      checkPassword: async () => true,
      createSessionToken,
      getPasswordLogin: centralDb.getPasswordLogin,
      hasAccountRow: async () => true,
      auth,
      mailer: { sendAccountEmail: async () => 'sent' },
      passwordSignIn: async () => true,
      setPassword: async () => void (await endSessions(ending, 'alice')),
    })

    const body = { current_password: 'old password', new_password: 'new' }
    expect(await change('alice', body, attempt, oldSession)).toEqual({
      error: 'signed_out',
      ok: false,
      saved: true,
    })
    expect(createSessionToken).not.toHaveBeenCalled()
    expect(() => auth.getUsernameFromToken(oldSession)).toThrow('unauthenticated')
  })

  test('signing out everywhere refuses the older sessions, here and in another process, and keeps the end of the confirmation', async () => {
    const { auth, cache, confirmations, oldSession } = await signedInAlice()
    const { signOutEverywhere } = createSessionRevocation({
      audit: async () => {},
      carryOver: confirmations.carryOver,
      createToken: auth.createToken,
      hasAccountRow: async (username) => (await centralDb.getUserAccount(username)) !== null,
      sessionsEnded: cache.set,
      setSessionsValidFrom: centralDb.setSessionsValidFrom,
      userExists: async () => true,
    })

    const asking = await confirmations.signIn('alice')
    const confirmedUntil = await confirmations.confirmedUntil('alice', asking)
    expect(confirmedUntil).toBeInstanceOf(Date)

    const result = await signOutEverywhere('alice', () => true, asking)
    if (!result.ok) throw new Error(`sign out failed: ${result.error}`)
    expect(() => auth.getUsernameFromToken(oldSession)).toThrow('unauthenticated')
    expect(await confirmations.confirmedUntil('alice', result.token)).toEqual(confirmedUntil)

    const elsewhere = await freshAuth()
    expect(() => elsewhere.getUsernameFromToken(oldSession)).toThrow('unauthenticated')
    expect(elsewhere.readToken(result.token)).toMatchObject({ renewable: true, username: 'alice' })
  })

  const passwordRemoval = (
    { auth, cache, confirmations }: SignedInAlice,
    setPassword: PasswordRemovalDeps['setPassword'],
  ) =>
    createPasswordRemoval({
      audit: async () => {},
      auth,
      carryOver: confirmations.carryOver,
      checkPassword: async (_username, password) => password === 'old password',
      createSessionToken: (username, issuedAt) => confirmations.signIn(username, { issuedAt }),
      createToken: auth.createToken,
      getPasswordLogin: centralDb.getPasswordLogin,
      hasAccountRow: async (username) => (await centralDb.getUserAccount(username)) !== null,
      hasOtherWayIn: async () => true,
      mailer: { sendAccountEmail: async () => 'sent' },
      newPassword: () => 'random',
      passwordSignIn: async () => true,
      sessionsEnded: cache.set,
      setPassword,
      setPasswordLogin: centralDb.setPasswordLogin,
      setSessionsValidFrom: centralDb.setSessionsValidFrom,
    })

  test('removing the password marks it unused and refuses the older sessions', async () => {
    const alice = await signedInAlice()
    const { auth, confirmations, oldSession } = alice
    const setPassword = vi.fn(async () => {})
    const remove = passwordRemoval(alice, setPassword)

    const result = await remove('alice', { current_password: 'old password' }, attempt, oldSession)
    if (!result.ok) throw new Error(`removal failed: ${result.error}`)
    expect(setPassword).toHaveBeenCalledWith('alice', 'random')
    expect(await centralDb.getPasswordLogin('alice')).toBe(false)
    expect(() => auth.getUsernameFromToken(oldSession)).toThrow('unauthenticated')
    expect(auth.getUsernameFromToken(result.token)).toBe('alice')
    expect(await confirmations.confirmedUntil('alice', result.token)).toBeInstanceOf(Date)
  })

  test('resets that wait for a running change hold no central connection, and one link still works once', async () => {
    const alice = await signedInAlice()
    const waysIn = createWaysIn({ auth: alice.auth })
    const change = vi.spyOn(waysIn, 'change')
    const recovery = resetRecovery(alice, { waysIn })
    await recovery.requestRecovery('alice')

    const gate = Promise.withResolvers<void>()
    const running = waysIn.changeSignedIn('alice', alice.oldSession, () => gate.promise)
    const resets = ['a', 'b', 'c', 'd'].map((password) => recovery.completeRecovery('reset-token', password))
    try {
      await vi.waitFor(() => expect(change).toHaveBeenCalledTimes(4))
      expect((await centralDb.getUserAccount('alice'))?.username).toBe('alice')
    } finally {
      gate.resolve()
    }

    await running
    const results = await Promise.all(resets)
    expect(results.filter((result) => result.ok)).toHaveLength(1)
    expect(results.filter((result) => !result.ok)).toEqual(
      Array.from({ length: 3 }, () => ({ error: 'invalid_link', ok: false })),
    )
  })

  test('a reset during a removal comes after it: its password and its session are the ones left', async () => {
    const alice = await signedInAlice()
    const { auth, oldSession } = alice
    const waysIn = createWaysIn({ auth })
    const passwords: string[] = []
    const atWrite = Promise.withResolvers<void>()
    const gate = Promise.withResolvers<void>()
    const remove = passwordRemoval(alice, async (_username, password) => {
      atWrite.resolve()
      await gate.promise
      passwords.push(password)
    })
    const asked = Promise.withResolvers<void>()
    const recovery = resetRecovery(alice, {
      setPassword: async (username, password, accounts) => {
        passwords.push(password)
        await accounts.setPasswordLogin(username, true)
      },
      waysIn: {
        change: (username, run) => {
          const turn = waysIn.change(username, run)
          asked.resolve()
          return turn
        },
      },
    })
    await recovery.requestRecovery('alice')

    const removed = waysIn.changeSignedIn('alice', oldSession, () =>
      remove('alice', { current_password: 'old password' }, attempt, oldSession),
    )
    await atWrite.promise
    const completed = recovery.completeRecovery('reset-token', 'new password')
    await Promise.race([asked.promise, completed])
    gate.resolve()

    expect((await removed).ok).toBe(true)
    const reset = await completed
    if (!reset.ok) throw new Error(`reset failed: ${reset.error}`)
    expect(passwords).toEqual(['random', 'new password'])
    expect(await centralDb.getPasswordLogin('alice')).toBe(true)
    expect(auth.getUsernameFromToken(reset.token)).toBe('alice')
    expect(() => auth.getUsernameFromToken(oldSession)).toThrow('unauthenticated')
  })

  test('an account without a password sign-in cannot change one', async () => {
    const { auth, cache, confirmations, oldSession } = await signedInAlice()
    await centralDb.setPasswordLogin('alice', false)
    const change = createPasswordChange({
      audit: async () => {},
      checkPassword: async () => true,
      createSessionToken: (username, issuedAt) => confirmations.signIn(username, { issuedAt }),
      getPasswordLogin: centralDb.getPasswordLogin,
      hasAccountRow: async (username) => (await centralDb.getUserAccount(username)) !== null,
      auth,
      mailer: { sendAccountEmail: async () => 'sent' },
      passwordSignIn: async () => true,
      sessionsEnded: cache.set,
      setPassword: async () => {},
      setSessionsValidFrom: centralDb.setSessionsValidFrom,
    })
    expect(await change('alice', { current_password: 'x', new_password: 'y' }, attempt, oldSession)).toEqual({
      error: 'no_password',
      ok: false,
    })
    expect(auth.getUsernameFromToken(oldSession)).toBe('alice')
  })
})

describe('createUserRole and setUserPassword', () => {
  const user = `pw_${suffix}`

  beforeAll(async () => {
    await createUserRole(admin, user, 'old password')
    await admin.query(format('CREATE DATABASE %I OWNER %I', userDbName(user), user))
  })

  afterAll(async () => {
    await admin.query(format('DROP DATABASE IF EXISTS %I WITH (FORCE)', userDbName(user))).catch(() => {})
    await admin.query(format('DROP USER IF EXISTS %I', user)).catch(() => {})
  })

  /** `loginToUserDb` connects by the PG* environment, as the server does. */
  const withServerEnv = async <T>(fn: () => Promise<T>): Promise<T> => {
    const uri = adminUri()
    const saved = { PGHOST: process.env.PGHOST, PGPORT: process.env.PGPORT }
    process.env.PGHOST = uri.hostname
    process.env.PGPORT = uri.port
    try {
      return await fn()
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
    }
  }

  const loginError = (password: string) =>
    withServerEnv(() =>
      loginToUserDb(user, password).then(
        () => null,
        (error: unknown) => error,
      ),
    )

  const storedPassword = async () =>
    (
      await admin.query<{ rolpassword: string }>('SELECT rolpassword FROM pg_authid WHERE rolname = $1', [
        user,
      ])
    ).rows[0].rolpassword

  test('the server stores SCRAM verifiers, which the role is created with', async () => {
    const { rows } = await admin.query<{ password_encryption: string }>('SHOW password_encryption')
    expect(rows[0].password_encryption).toBe('scram-sha-256')
    expect(await storedPassword()).toMatch(/^SCRAM-SHA-256\$4096:/)
    expect(await loginError('old password')).toBeNull()
  })

  test('after a reset, the new password signs in and the old one does not', async () => {
    expect(await loginError('old password')).toBeNull()
    await setUserPassword(admin, user, "new 'password'")
    expect(await loginError("new 'password'")).toBeNull()
    expect(isInvalidPasswordError(await loginError('old password'))).toBe(true)
    expect(await storedPassword()).toMatch(/^SCRAM-SHA-256\$4096:/)
  })

  test('a non-ASCII password signs in', async () => {
    await setUserPassword(admin, user, 'lösenord ✓')
    expect(await loginError('lösenord ✓')).toBeNull()
    await setUserPassword(admin, user, 'old password')
  })

  test('a password that NFKC changes signs in as typed and in its NFKC form', async () => {
    await setUserPassword(admin, user, 'Ｐａｓｓword-ﬁx')
    expect(await loginError('Ｐａｓｓword-ﬁx')).toBeNull()
    expect(await loginError('Password-fix')).toBeNull()
    expect(isInvalidPasswordError(await loginError('Ｐａｓｓword-ﬁy'))).toBe(true)
    await setUserPassword(admin, user, 'old password')
  })

  test('a password whose verifier Postgres computed itself still signs in as typed', async () => {
    await admin.query(format('ALTER USER %I WITH PASSWORD %L', user, 'ﬁsh 🙂'))
    expect(await loginError('ﬁsh 🙂')).toBeNull()
    await setUserPassword(admin, user, 'old password')
  })

  test('refuses an empty password', async () => {
    await expect(setUserPassword(admin, user, '')).rejects.toThrow('must not be empty')
  })
})
