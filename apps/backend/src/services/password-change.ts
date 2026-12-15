import type { ChangePasswordBody } from '@aurboda/api-spec'

import type { Mailer } from './email.ts'

import { recoveryNoticeEmail } from './email-templates.ts'

/** A failed-login attempt as `FailedLogins.begin` books it, before the password is checked. */
export type PasswordAttempt =
  | { allowed: false; retry_after_seconds: number }
  | { allowed: true; succeeded: () => void; inconclusive: () => void }

export type PasswordChangeResult =
  | { ok: true; token: string }
  | { ok: false; error: 'no_password' }
  | { ok: false; error: 'wrong_password' }
  | { ok: false; error: 'rate_limited'; retry_after_seconds: number }

export type PasswordChanger = (
  username: string,
  body: ChangePasswordBody,
  beginAttempt: () => PasswordAttempt,
) => Promise<PasswordChangeResult>

export interface PasswordChangeDeps {
  /** False for an account whose password nobody knows (single sign-on or passkey-only). */
  getPasswordLogin: (username: string) => Promise<boolean>
  /** Resolves to whether the password is the account's; rejects when it could not be checked. */
  checkPassword: (username: string, password: string) => Promise<boolean>
  setPassword: (username: string, password: string) => Promise<void>
  setSessionsValidFrom: (username: string, at: Date) => Promise<boolean>
  /** Tells this process at once that sessions issued before `validFrom` are no longer valid. */
  sessionsEnded: (username: string, validFrom: Date) => void
  createSessionToken: (username: string, issuedAt: Date) => string
  audit: (username: string, message: string) => Promise<void>
  mailer: Pick<Mailer, 'sendAccountEmail'>
  now?: () => Date
  log?: Pick<Console, 'error'>
}

/**
 * Changes the password of a signed-in account and ends its other sessions. An account without a
 * password sign-in is refused, so a stolen session cannot add a password to it: its first one comes
 * through a recovery link.
 */
export const createPasswordChange =
  ({
    getPasswordLogin,
    checkPassword,
    setPassword,
    setSessionsValidFrom,
    sessionsEnded,
    createSessionToken,
    audit,
    mailer,
    now = () => new Date(),
    log = console,
  }: PasswordChangeDeps): PasswordChanger =>
  async (username, { current_password, new_password }, beginAttempt) => {
    if (!(await getPasswordLogin(username))) return { error: 'no_password', ok: false }

    const attempt = beginAttempt()
    if (!attempt.allowed) {
      return { error: 'rate_limited', ok: false, retry_after_seconds: attempt.retry_after_seconds }
    }
    let right: boolean
    try {
      right = await checkPassword(username, current_password)
    } catch (error) {
      attempt.inconclusive()
      throw error
    }
    if (!right) return { error: 'wrong_password', ok: false }
    attempt.succeeded()

    const validFrom = now()
    await setPassword(username, new_password)
    await setSessionsValidFrom(username, validFrom)
    sessionsEnded(username, validFrom)
    await audit(username, 'Password changed in Settings; other sessions signed out')
    void mailer
      .sendAccountEmail(
        username,
        recoveryNoticeEmail({ kind: 'password_changed', username }),
        'recovery_notice',
      )
      .catch(() => log.error('⚠️ Password change notice mail failed'))
    return { ok: true, token: createSessionToken(username, validFrom) }
  }
