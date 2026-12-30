import { describe, expect, test, vi } from 'vitest'

import type { TokenOptions } from '../auth.ts'
import type { MailMessage } from './email-templates.ts'

import { createMemoryConfirmationStore, createTestConfirmations } from '../test/confirmations.ts'
import { createPasswordChange, createPasswordRemoval, type PasswordAttempt } from './password-change.ts'
import { hashSessionToken } from './session-confirmations.ts'

const NOW = new Date('2026-12-15T12:00:00Z')
const DAY_MS = 86_400_000

const setup = ({
  passwordLogin = true,
  password = 'old secret',
  accountRow = true,
  passwordsOn = true,
  otherWayIn = true,
} = {}) => {
  const steps: string[] = []
  const clock = { now: NOW }
  const { store } = createMemoryConfirmationStore()
  const confirmations = createTestConfirmations({
    auth: { createToken: (username, options) => `session-for-${username}@${options?.issuedAt?.getTime()}` },
    now: () => clock.now,
    store,
  })
  const startWait = (token: string) =>
    store.startConfirmationWait(
      {
        confirmed_from: new Date(NOW.getTime() + 3 * DAY_MS),
        confirmed_until: new Date(NOW.getTime() + 6 * DAY_MS),
        token_hash: hashSessionToken(token),
        username: 'alice',
      },
      NOW,
    )
  const sent: { username: string; message: MailMessage; kind?: string }[] = []
  const ended = new Set<string>()
  const auth = {
    getUsernameFromToken: (token: string) => {
      if (ended.has(token)) throw new Error('Session ended')
      return 'alice'
    },
  }
  const deps = {
    audit: vi.fn(async (_username: string, _message: string) => {}),
    auth,
    checkPassword: vi.fn(async (_username: string, given: string) => given === password),
    createSessionToken: vi.fn((username: string, issuedAt: Date) =>
      confirmations.signIn(username, { issuedAt }),
    ),
    getPasswordLogin: vi.fn(async (_username: string) => passwordLogin),
    hasAccountRow: vi.fn(async (_username: string) => accountRow),
    log: { error: vi.fn() },
    mailer: {
      sendAccountEmail: vi.fn(async (username: string, message: MailMessage, kind?: string) => {
        sent.push({ kind, message, username })
        return 'sent' as const
      }),
    },
    now: () => NOW,
    passwordSignIn: vi.fn(async () => passwordsOn),
    sessionsEnded: vi.fn((_username: string, _at: Date) => {
      steps.push('sessionsEnded')
    }),
    setPassword: vi.fn(async (_username: string, _password: string) => {
      steps.push('setPassword')
    }),
    setSessionsValidFrom: vi.fn(async (_username: string, _at: Date) => {
      steps.push('setSessionsValidFrom')
      return true
    }),
  }
  const attempt = { allowed: true as const, inconclusive: vi.fn(), succeeded: vi.fn() }
  const beginAttempt = vi.fn((): PasswordAttempt => attempt)
  const removalDeps = {
    ...deps,
    carryOver: vi.fn(confirmations.carryOver),
    createToken: (username: string, options: TokenOptions) =>
      `plain-for-${username}@${options.issuedAt?.getTime()}`,
    hasOtherWayIn: vi.fn(async (_username: string) => otherWayIn),
    newPassword: () => 'random password',
    setPasswordLogin: vi.fn(async (_username: string, _enabled: boolean) => {
      steps.push('setPasswordLogin')
      return true
    }),
  }
  return {
    attempt,
    beginAttempt,
    change: createPasswordChange(deps),
    clock,
    confirmations,
    deps,
    ended,
    remove: createPasswordRemoval(removalDeps),
    removalDeps,
    sent,
    startWait,
    steps,
  }
}

const body = { current_password: 'old secret', new_password: 'new secret' }

test.each(['change', 'remove'] as const)('the session a password %s starts is confirmed', async (action) => {
  const { [action]: run, beginAttempt, confirmations } = setup()
  const result = await run('alice', body, beginAttempt, 'asking')
  if (!result.ok) throw new Error(result.error)
  expect(await confirmations.confirmedUntil('alice', result.token)).toEqual(
    new Date(NOW.getTime() + 30 * 60_000),
  )
})

test.each(['change', 'remove'] as const)('a password %s ends the waits of the account', async (action) => {
  const { [action]: run, beginAttempt, confirmations, startWait } = setup()
  await startWait('asking')
  await startWait('phone')
  const result = await run('alice', body, beginAttempt, 'asking')
  if (!result.ok) throw new Error(result.error)
  for (const token of ['asking', 'phone', result.token]) {
    expect(await confirmations.waitUntil('alice', token)).toBeNull()
  }
})

describe.each(['change', 'remove'] as const)(
  'a password %s whose asking session is ended meanwhile',
  (action) => {
    test('changes nothing when that came before the password was saved', async () => {
      const { [action]: run, beginAttempt, ended, removalDeps, sent } = setup()
      ended.add('asking')
      expect(await run('alice', body, beginAttempt, 'asking')).toEqual({
        error: 'signed_out',
        ok: false,
        saved: false,
      })
      expect(removalDeps.setPassword).not.toHaveBeenCalled()
      expect(removalDeps.setPasswordLogin).not.toHaveBeenCalled()
      expect(removalDeps.sessionsEnded).not.toHaveBeenCalled()
      expect(removalDeps.audit).not.toHaveBeenCalled()
      expect(sent).toEqual([])
    })

    test('gets no new session when that came while it was saved, and still ends the others and notifies', async () => {
      const { [action]: run, beginAttempt, deps, ended, removalDeps, sent } = setup()
      const signedOut = () => void ended.add('asking')
      if (action === 'change') deps.setPassword.mockImplementation(async () => signedOut())
      else {
        removalDeps.setPasswordLogin.mockImplementation(async () => {
          signedOut()
          return true
        })
      }
      expect(await run('alice', body, beginAttempt, 'asking')).toEqual({
        error: 'signed_out',
        ok: false,
        saved: true,
      })
      expect(deps.setSessionsValidFrom).toHaveBeenCalledWith('alice', NOW)
      expect(deps.audit).toHaveBeenCalledOnce()
      expect(deps.createSessionToken).not.toHaveBeenCalled()
      await vi.waitFor(() => expect(sent).toHaveLength(1))
    })
  },
)

describe('createPasswordChange', () => {
  test('sets the password, ends other sessions and answers a token issued at that time', async () => {
    const { attempt, beginAttempt, change, deps, sent, steps } = setup()
    expect(await change('alice', body, beginAttempt, 'asking')).toEqual({
      ok: true,
      token: `session-for-alice@${NOW.getTime() + 1}`,
    })
    expect(deps.checkPassword).toHaveBeenCalledWith('alice', 'old secret')
    expect(deps.setPassword).toHaveBeenCalledWith('alice', 'new secret')
    expect(deps.setSessionsValidFrom).toHaveBeenCalledWith('alice', NOW)
    expect(deps.sessionsEnded).toHaveBeenCalledWith('alice', NOW)
    expect(steps).toEqual(['setPassword', 'sessionsEnded', 'setSessionsValidFrom'])
    expect(deps.createSessionToken).toHaveBeenCalledWith('alice', new Date(NOW.getTime() + 1))
    expect(attempt.succeeded).toHaveBeenCalled()
    expect(deps.audit).toHaveBeenCalledWith(
      'alice',
      'Password changed in Settings; other sessions signed out',
    )
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0]).toMatchObject({ kind: 'recovery_notice', username: 'alice' })
    expect(sent[0].message.subject).toBe('Your Aurboda password was changed')
  })

  test('an account without a row is refused before the password is set', async () => {
    const { beginAttempt, change, deps } = setup({ accountRow: false })
    expect(await change('alice', body, beginAttempt, 'asking')).toEqual({ error: 'no_account', ok: false })
    expect(deps.hasAccountRow).toHaveBeenCalledWith('alice')
    expect(deps.setPassword).not.toHaveBeenCalled()
    expect(deps.sessionsEnded).not.toHaveBeenCalled()
  })

  test('a row gone by the time the valid-from is stored fails loudly instead of ending sessions in memory only', async () => {
    const { beginAttempt, change, deps } = setup()
    deps.setSessionsValidFrom.mockResolvedValueOnce(false)
    await expect(change('alice', body, beginAttempt, 'asking')).rejects.toThrow('No account row for alice')
  })

  test('a wrong current password changes nothing and keeps the failed login booked', async () => {
    const { attempt, beginAttempt, change, deps, sent } = setup()
    expect(await change('alice', { ...body, current_password: 'guess' }, beginAttempt, 'asking')).toEqual({
      error: 'wrong_password',
      ok: false,
    })
    expect(deps.setPassword).not.toHaveBeenCalled()
    expect(deps.setSessionsValidFrom).not.toHaveBeenCalled()
    expect(deps.sessionsEnded).not.toHaveBeenCalled()
    expect(attempt.succeeded).not.toHaveBeenCalled()
    expect(attempt.inconclusive).not.toHaveBeenCalled()
    expect(sent).toEqual([])
  })

  test('an account without a password sign-in is refused before any password is checked', async () => {
    const { beginAttempt, change, deps } = setup({ passwordLogin: false })
    expect(await change('alice', body, beginAttempt, 'asking')).toEqual({ error: 'no_password', ok: false })
    expect(beginAttempt).not.toHaveBeenCalled()
    expect(deps.checkPassword).not.toHaveBeenCalled()
    expect(deps.setPassword).not.toHaveBeenCalled()
  })

  test('too many failed logins are refused without checking the password', async () => {
    const { change, deps } = setup()
    const result = await change('alice', body, () => ({ allowed: false, retry_after_seconds: 30 }), 'asking')
    expect(result).toEqual({ error: 'rate_limited', ok: false, retry_after_seconds: 30 })
    expect(deps.checkPassword).not.toHaveBeenCalled()
  })

  test('a check that could not reach the database takes the attempt back and throws', async () => {
    const { attempt, beginAttempt, change, deps } = setup()
    deps.checkPassword.mockRejectedValueOnce(new Error('db down'))
    await expect(change('alice', body, beginAttempt, 'asking')).rejects.toThrow('db down')
    expect(attempt.inconclusive).toHaveBeenCalled()
    expect(deps.setPassword).not.toHaveBeenCalled()
  })

  test('a password that fails to save ends no sessions', async () => {
    const { beginAttempt, change, deps } = setup()
    deps.setPassword.mockRejectedValueOnce(new Error('role locked'))
    await expect(change('alice', body, beginAttempt, 'asking')).rejects.toThrow('role locked')
    expect(deps.setSessionsValidFrom).not.toHaveBeenCalled()
    expect(deps.sessionsEnded).not.toHaveBeenCalled()
  })

  test('a failed notice mail does not fail the change', async () => {
    const { beginAttempt, change, deps } = setup()
    deps.mailer.sendAccountEmail.mockRejectedValueOnce(new Error('smtp down'))
    expect((await change('alice', body, beginAttempt, 'asking')).ok).toBe(true)
    await vi.waitFor(() => expect(deps.log.error).toHaveBeenCalled())
  })
})

describe('createPasswordChange with password sign-in off', () => {
  test('is refused before the password is checked', async () => {
    const { beginAttempt, change, deps } = setup({ passwordsOn: false })
    expect(await change('alice', body, beginAttempt, 'asking')).toEqual({ error: 'passwords_off', ok: false })
    expect(beginAttempt).not.toHaveBeenCalled()
    expect(deps.checkPassword).not.toHaveBeenCalled()
    expect(deps.setPassword).not.toHaveBeenCalled()
  })
})

describe('createPasswordRemoval', () => {
  const removal = { current_password: 'old secret' }

  test('replaces the password with a random one, marks it unused, ends other sessions and notifies', async () => {
    const { attempt, beginAttempt, remove, removalDeps, sent, steps } = setup()
    expect(await remove('alice', removal, beginAttempt, 'asking')).toEqual({
      ok: true,
      token: `session-for-alice@${NOW.getTime() + 1}`,
    })
    expect(removalDeps.setPassword).toHaveBeenCalledWith('alice', 'random password')
    expect(removalDeps.setPasswordLogin).toHaveBeenCalledWith('alice', false)
    expect(steps).toEqual(['setPassword', 'setPasswordLogin', 'sessionsEnded', 'setSessionsValidFrom'])
    expect(attempt.succeeded).toHaveBeenCalled()
    expect(removalDeps.audit).toHaveBeenCalledWith('alice', 'Password removed; other sessions signed out')
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    expect(sent[0].message.subject).toBe('Your Aurboda password was removed')
  })

  describe('with password sign-in off', () => {
    const TOKEN = `plain-for-alice@${NOW.getTime() + 1}`

    test('works, but does not confirm the session', async () => {
      const { beginAttempt, confirmations, remove } = setup({ passwordsOn: false })
      expect(await remove('alice', removal, beginAttempt, 'asking')).toEqual({ ok: true, token: TOKEN })
      expect(await confirmations.confirmedUntil('alice', TOKEN)).toBeNull()
    })

    test('keeps the end of a confirmation the asking session has', async () => {
      const { beginAttempt, clock, confirmations, remove } = setup({ passwordsOn: false })
      const asking = await confirmations.signIn('alice', { issuedAt: NOW })
      const end = await confirmations.confirmedUntil('alice', asking)
      clock.now = new Date(NOW.getTime() + 10 * 60_000)
      const result = await remove('alice', removal, beginAttempt, asking)
      if (!result.ok) throw new Error(result.error)
      expect(await confirmations.confirmedUntil('alice', result.token)).toEqual(end)
    })

    test('carries the wait of the asking session over with the same times', async () => {
      const { beginAttempt, clock, confirmations, remove, startWait } = setup({ passwordsOn: false })
      await startWait('asking')
      clock.now = new Date(NOW.getTime() + DAY_MS)
      const result = await remove('alice', removal, beginAttempt, 'asking')
      if (!result.ok) throw new Error(result.error)
      expect(await confirmations.waitUntil('alice', result.token)).toEqual(
        new Date(NOW.getTime() + 3 * DAY_MS),
      )
      expect(await confirmations.confirmedUntil('alice', result.token)).toBeNull()
    })
  })

  test('a wrong password is a failed attempt and changes nothing', async () => {
    const { attempt, beginAttempt, remove, removalDeps } = setup()
    expect(await remove('alice', { current_password: 'guess' }, beginAttempt, 'asking')).toEqual({
      error: 'wrong_password',
      ok: false,
    })
    expect(attempt.succeeded).not.toHaveBeenCalled()
    expect(removalDeps.hasOtherWayIn).not.toHaveBeenCalled()
    expect(removalDeps.setPassword).not.toHaveBeenCalled()
  })

  test('is rate-limited like a login', async () => {
    const { remove } = setup()
    const limited = vi.fn((): PasswordAttempt => ({ allowed: false, retry_after_seconds: 30 }))
    expect(await remove('alice', removal, limited, 'asking')).toEqual({
      error: 'rate_limited',
      ok: false,
      retry_after_seconds: 30,
    })
  })

  test('is refused when the password is the only way in', async () => {
    const { beginAttempt, remove, removalDeps } = setup({ otherWayIn: false })
    expect(await remove('alice', removal, beginAttempt, 'asking')).toEqual({
      error: 'only_way_in',
      ok: false,
    })
    expect(removalDeps.setPassword).not.toHaveBeenCalled()
    expect(removalDeps.setPasswordLogin).not.toHaveBeenCalled()
  })

  test('is refused for an account with no password, before it is checked', async () => {
    const { beginAttempt, remove } = setup({ passwordLogin: false })
    expect(await remove('alice', removal, beginAttempt, 'asking')).toEqual({
      error: 'no_password',
      ok: false,
    })
    expect(beginAttempt).not.toHaveBeenCalled()
  })
})
