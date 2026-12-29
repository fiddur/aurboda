import type { ChangePasswordBody, RemovePasswordBody } from '@aurboda/api-spec'

import { randomBytes } from 'node:crypto'

import type { Mailer } from './email.ts'

import { sessionAfter, type TokenOptions } from '../auth.ts'
import { recoveryNoticeEmail } from './email-templates.ts'
import { endSessions, type SessionEnderDeps } from './session-revocation.ts'

/** A failed-login attempt as `FailedLogins.begin` books it, before the password is checked. */
export type PasswordAttempt =
  | { allowed: false; retry_after_seconds: number }
  | { allowed: true; succeeded: () => void; inconclusive: () => void }

/** The asking session was ended while the request ran; `saved` is whether the password had been changed by then. */
export interface SignedOutMeanwhile {
  ok: false
  error: 'signed_out'
  saved: boolean
}

export type PasswordChangeResult =
  | { ok: true; token: string }
  | { ok: false; error: 'no_password' }
  | { ok: false; error: 'no_account' }
  | SignedOutMeanwhile
  | { ok: false; error: 'passwords_off' }
  | { ok: false; error: 'wrong_password' }
  | { ok: false; error: 'rate_limited'; retry_after_seconds: number }

export type PasswordChanger = (
  username: string,
  body: ChangePasswordBody,
  beginAttempt: () => PasswordAttempt,
  askingToken: string,
) => Promise<PasswordChangeResult>

export interface PasswordChangeDeps extends SessionEnderDeps {
  /** The admin's switch; off, no password is changed. */
  passwordSignIn: () => Promise<boolean>
  /** False for an account whose password nobody knows (single sign-on or passkey-only). */
  getPasswordLogin: (username: string) => Promise<boolean>
  /** Whether the account has a `user_accounts` row to store its sessions' valid-from time on. */
  hasAccountRow: (username: string) => Promise<boolean>
  /** Resolves to whether the password is the account's; rejects when it could not be checked. */
  checkPassword: (username: string, password: string) => Promise<boolean>
  setPassword: (username: string, password: string) => Promise<void>
  /** Whether the session of this token has not been ended. */
  isSignedIn: (token: string) => boolean
  createSessionToken: (username: string, issuedAt: Date) => Promise<string>
  audit: (username: string, message: string) => Promise<void>
  mailer: Pick<Mailer, 'sendAccountEmail'>
  log?: Pick<Console, 'error'>
}

const checkCurrentPassword = async (
  checkPassword: (username: string, password: string) => Promise<boolean>,
  username: string,
  password: string,
  beginAttempt: () => PasswordAttempt,
): Promise<
  | { ok: false; error: 'wrong_password' }
  | { ok: false; error: 'rate_limited'; retry_after_seconds: number }
  | null
> => {
  const attempt = beginAttempt()
  if (!attempt.allowed) {
    return { error: 'rate_limited', ok: false, retry_after_seconds: attempt.retry_after_seconds }
  }
  let right: boolean
  try {
    right = await checkPassword(username, password)
  } catch (error) {
    attempt.inconclusive()
    throw error
  }
  if (!right) return { error: 'wrong_password', ok: false }
  attempt.succeeded()
  return null
}

/**
 * Changes the password of a signed-in account and ends its other sessions. An account without a
 * password sign-in is refused, so a stolen session cannot add a password to it: its first one comes
 * through a recovery link.
 */
export const createPasswordChange =
  ({
    passwordSignIn,
    getPasswordLogin,
    hasAccountRow,
    checkPassword,
    setPassword,
    isSignedIn,
    createSessionToken,
    audit,
    mailer,
    log = console,
    ...enderDeps
  }: PasswordChangeDeps): PasswordChanger =>
  async (username, { current_password, new_password }, beginAttempt, askingToken) => {
    if (!(await passwordSignIn())) return { error: 'passwords_off', ok: false }
    if (!(await getPasswordLogin(username))) return { error: 'no_password', ok: false }

    const checked = await checkCurrentPassword(checkPassword, username, current_password, beginAttempt)
    if (checked) return checked

    if (!(await hasAccountRow(username))) return { error: 'no_account', ok: false }
    if (!isSignedIn(askingToken)) return { error: 'signed_out', ok: false, saved: false }
    await setPassword(username, new_password)
    // No await between this and `endSessions`, as in `signOutEverywhere`.
    const goesOn = isSignedIn(askingToken)
    const validFrom = await endSessions(enderDeps, username)
    await audit(username, 'Password changed in Settings; other sessions signed out')
    void mailer
      .sendAccountEmail(
        username,
        recoveryNoticeEmail({ kind: 'password_changed', username }),
        'recovery_notice',
      )
      .catch(() => log.error('⚠️ Password change notice mail failed'))
    if (!goesOn) return { error: 'signed_out', ok: false, saved: true }
    return { ok: true, token: await createSessionToken(username, sessionAfter(validFrom)) }
  }

export type PasswordRemovalResult =
  | { ok: true; token: string }
  | { ok: false; error: 'no_password' }
  | { ok: false; error: 'no_account' }
  | SignedOutMeanwhile
  | { ok: false; error: 'only_way_in' }
  | { ok: false; error: 'wrong_password' }
  | { ok: false; error: 'rate_limited'; retry_after_seconds: number }

export type PasswordRemover = (
  username: string,
  body: RemovePasswordBody,
  beginAttempt: () => PasswordAttempt,
  askingToken: string,
) => Promise<PasswordRemovalResult>

export interface PasswordRemovalDeps extends PasswordChangeDeps {
  /** Whether the account has a passkey or an enabled linked provider. */
  hasOtherWayIn: (username: string) => Promise<boolean>
  setPasswordLogin: (username: string, enabled: boolean) => Promise<boolean>
  /** With `carryOver`, the new session while passwords are off: confirmed only as long as the asking one was. */
  createToken: (username: string, options: TokenOptions) => string
  carryOver: (from: string, to: string) => Promise<void>
  newPassword?: () => string
}

/**
 * Removes the password of a signed-in account that has another way in: the role gets a random
 * password nobody knows, as a passkey signup makes, and its other sessions end. While password sign-in
 * is off, knowing the password does not confirm the new session.
 */
export const createPasswordRemoval =
  ({
    getPasswordLogin,
    hasAccountRow,
    checkPassword,
    hasOtherWayIn,
    setPassword,
    setPasswordLogin,
    passwordSignIn,
    isSignedIn,
    createSessionToken,
    createToken,
    carryOver,
    audit,
    mailer,
    newPassword = () => randomBytes(32).toString('base64url'),
    log = console,
    ...enderDeps
  }: PasswordRemovalDeps): PasswordRemover =>
  async (username, { current_password }, beginAttempt, askingToken) => {
    if (!(await getPasswordLogin(username))) return { error: 'no_password', ok: false }

    const checked = await checkCurrentPassword(checkPassword, username, current_password, beginAttempt)
    if (checked) return checked

    if (!(await hasAccountRow(username))) return { error: 'no_account', ok: false }
    if (!(await hasOtherWayIn(username))) return { error: 'only_way_in', ok: false }
    const passwordConfirms = await passwordSignIn()
    if (!isSignedIn(askingToken)) return { error: 'signed_out', ok: false, saved: false }
    await setPassword(username, newPassword())
    await setPasswordLogin(username, false)
    // No await between this and `endSessions`, as in `signOutEverywhere`.
    const goesOn = isSignedIn(askingToken)
    const validFrom = await endSessions(enderDeps, username)
    await audit(username, 'Password removed; other sessions signed out')
    void mailer
      .sendAccountEmail(
        username,
        recoveryNoticeEmail({ kind: 'password_removed', username }),
        'recovery_notice',
      )
      .catch(() => log.error('⚠️ Password removal notice mail failed'))
    if (!goesOn) return { error: 'signed_out', ok: false, saved: true }
    const issuedAt = sessionAfter(validFrom)
    if (passwordConfirms) return { ok: true, token: await createSessionToken(username, issuedAt) }
    const token = createToken(username, { issuedAt })
    await carryOver(askingToken, token)
    return { ok: true, token }
  }
