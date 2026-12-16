import { describe, expect, test, vi } from 'vitest'

import type { MailMessage } from './email-templates.ts'

import { createPasswordChange, type PasswordAttempt } from './password-change.ts'

const NOW = new Date('2026-12-15T12:00:00Z')

const setup = ({ passwordLogin = true, password = 'old secret', accountRow = true } = {}) => {
  const steps: string[] = []
  const sent: { username: string; message: MailMessage; kind?: string }[] = []
  const deps = {
    audit: vi.fn(async (_username: string, _message: string) => {}),
    checkPassword: vi.fn(async (_username: string, given: string) => given === password),
    createSessionToken: vi.fn(
      (username: string, issuedAt: Date) => `session-for-${username}@${issuedAt.getTime()}`,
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
  return { attempt, beginAttempt, change: createPasswordChange(deps), deps, sent, steps }
}

const body = { current_password: 'old secret', new_password: 'new secret' }

describe('createPasswordChange', () => {
  test('sets the password, ends other sessions and answers a token issued at that time', async () => {
    const { attempt, beginAttempt, change, deps, sent, steps } = setup()
    expect(await change('alice', body, beginAttempt)).toEqual({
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
    expect(await change('alice', body, beginAttempt)).toEqual({ error: 'no_account', ok: false })
    expect(deps.hasAccountRow).toHaveBeenCalledWith('alice')
    expect(deps.setPassword).not.toHaveBeenCalled()
    expect(deps.sessionsEnded).not.toHaveBeenCalled()
  })

  test('a row gone by the time the valid-from is stored fails loudly instead of ending sessions in memory only', async () => {
    const { beginAttempt, change, deps } = setup()
    deps.setSessionsValidFrom.mockResolvedValueOnce(false)
    await expect(change('alice', body, beginAttempt)).rejects.toThrow('No account row for alice')
  })

  test('a wrong current password changes nothing and keeps the failed login booked', async () => {
    const { attempt, beginAttempt, change, deps, sent } = setup()
    expect(await change('alice', { ...body, current_password: 'guess' }, beginAttempt)).toEqual({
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
    expect(await change('alice', body, beginAttempt)).toEqual({ error: 'no_password', ok: false })
    expect(beginAttempt).not.toHaveBeenCalled()
    expect(deps.checkPassword).not.toHaveBeenCalled()
    expect(deps.setPassword).not.toHaveBeenCalled()
  })

  test('too many failed logins are refused without checking the password', async () => {
    const { change, deps } = setup()
    const result = await change('alice', body, () => ({ allowed: false, retry_after_seconds: 30 }))
    expect(result).toEqual({ error: 'rate_limited', ok: false, retry_after_seconds: 30 })
    expect(deps.checkPassword).not.toHaveBeenCalled()
  })

  test('a check that could not reach the database takes the attempt back and throws', async () => {
    const { attempt, beginAttempt, change, deps } = setup()
    deps.checkPassword.mockRejectedValueOnce(new Error('db down'))
    await expect(change('alice', body, beginAttempt)).rejects.toThrow('db down')
    expect(attempt.inconclusive).toHaveBeenCalled()
    expect(deps.setPassword).not.toHaveBeenCalled()
  })

  test('a password that fails to save ends no sessions', async () => {
    const { beginAttempt, change, deps } = setup()
    deps.setPassword.mockRejectedValueOnce(new Error('role locked'))
    await expect(change('alice', body, beginAttempt)).rejects.toThrow('role locked')
    expect(deps.setSessionsValidFrom).not.toHaveBeenCalled()
    expect(deps.sessionsEnded).not.toHaveBeenCalled()
  })

  test('a failed notice mail does not fail the change', async () => {
    const { beginAttempt, change, deps } = setup()
    deps.mailer.sendAccountEmail.mockRejectedValueOnce(new Error('smtp down'))
    expect((await change('alice', body, beginAttempt)).ok).toBe(true)
    await vi.waitFor(() => expect(deps.log.error).toHaveBeenCalled())
  })
})
