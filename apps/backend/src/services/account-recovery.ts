import { createHash, randomBytes } from 'node:crypto'

import type { AccountEmailTokenPurpose, AccountsInTokenTransaction } from './central-account-email-tokens.ts'
import type { CentralDb } from './central-db.ts'
import type { UserAccount } from './central-user-accounts.ts'
import type { Mailer } from './email.ts'
import type { TokenBucketLimiter } from './rate-limit.ts'
import type { WaysIn } from './ways-in.ts'

import { sessionAfter } from '../auth.ts'
import { activeRecoveryHold } from './account-email.ts'
import {
  type RecoveryNoticeKind,
  recoveryEmail,
  recoveryLink,
  recoveryNoticeEmail,
  verificationEmail,
  verifyEmailLink,
} from './email-templates.ts'

export const VERIFY_TOKEN_TTL_MS = 24 * 60 * 60 * 1000
export const RECOVERY_TOKEN_TTL_MS = 30 * 60 * 1000

export const newEmailLinkToken = (): string => randomBytes(32).toString('base64url')

export const hashEmailLinkToken = (token: string): string => createHash('sha256').update(token).digest('hex')

export type VerificationSendResult =
  | 'sent'
  | 'already_verified'
  | 'no_email'
  | 'not_configured'
  | 'rate_limited'
  | 'failed'

export type RecoveryCompletion =
  | { ok: true; username: string; token: string; is_admin: boolean }
  | { ok: false; error: 'invalid_link' | 'passwords_off' }

export interface AccountRecovery {
  /** Sends a verification link to the account's current address, unless it is verified already. */
  sendVerification: (username: string) => Promise<VerificationSendResult>
  /** Verifies the address the token was sent to, unless another account has verified it. */
  verifyEmail: (token: string) => Promise<'verified' | 'in_use' | 'invalid_link'>
  /**
   * Sends a recovery link to the verified account the identifier names, unless its email changed
   * within the recovery hold. Never throws.
   */
  requestRecovery: (identifier: string) => Promise<void>
  completeRecovery: (token: string, newPassword?: string) => Promise<RecoveryCompletion>
}

export interface AccountRecoveryDeps {
  centralDb: Pick<
    CentralDb,
    | 'consumeAccountEmailToken'
    | 'getAccountByVerifiedEmail'
    | 'getUserAccount'
    | 'isAdmin'
    | 'issueAccountEmailToken'
    | 'markEmailVerified'
    | 'peekAccountEmailToken'
  >
  mailer: Pick<Mailer, 'isConfigured' | 'send'>
  webHost: string
  isValidUsername: (username: string) => boolean
  /**
   * Sets the account's (Postgres role's) password. Its central writes go through `accounts`, the
   * transaction holding the recovery token.
   */
  setPassword: (username: string, password: string, accounts: AccountsInTokenTransaction) => Promise<void>
  /** The admin's switch; off, a recovery link only signs in. */
  passwordSignIn: () => Promise<boolean>
  createSessionToken: (username: string, issuedAt: Date) => Promise<string>
  /** Tells this process at once that sessions issued before `validFrom` are no longer valid. */
  sessionsEnded: (username: string, validFrom: Date) => void
  clearFailedLogins: (username: string) => void
  verificationLimiter: TokenBucketLimiter
  recoveryLimiter: TokenBucketLimiter
  /** Writes an entry to the user's own audit log. */
  audit: (username: string, message: string) => Promise<void>
  /** Trims the user's audit log to its retention, as every sign-in does. */
  pruneAuditLog: (username: string) => Promise<unknown>
  waysIn: Pick<WaysIn, 'change'>
  now?: () => Date
  newToken?: () => string
  log?: Pick<Console, 'error'>
}

const isVerified = (account: UserAccount | null): account is UserAccount & { email: string } =>
  !!account?.email && !!account.email_verified_at

/** Whether a recovery link may go to the account's address at `at`: verified, and not held after a change. */
export const isRecoverable = (
  account: UserAccount | null,
  at: Date,
): account is UserAccount & { email: string } => isVerified(account) && !activeRecoveryHold(account, at)

export const createAccountRecovery = ({
  centralDb,
  mailer,
  webHost,
  isValidUsername,
  setPassword,
  passwordSignIn,
  createSessionToken,
  sessionsEnded,
  clearFailedLogins,
  verificationLimiter,
  recoveryLimiter,
  audit,
  pruneAuditLog,
  waysIn,
  now = () => new Date(),
  newToken = newEmailLinkToken,
  log = console,
}: AccountRecoveryDeps): AccountRecovery => {
  const issue = async (
    username: string,
    purpose: AccountEmailTokenPurpose,
    email: string,
    ttlMs: number,
  ): Promise<string> => {
    const token = newToken()
    await centralDb.issueAccountEmailToken({
      email,
      expires_at: new Date(now().getTime() + ttlMs),
      purpose,
      token_hash: hashEmailLinkToken(token),
      username,
    })
    return token
  }

  const sendRecoveryLink = async (account: UserAccount & { email: string }) => {
    if (!recoveryLimiter.take(account.username).allowed) return
    const token = await issue(account.username, 'reset', account.email, RECOVERY_TOKEN_TTL_MS)
    const link = recoveryLink(webHost, token)
    await mailer.send(account.email, recoveryEmail({ link, username: account.username }), 'recovery')
  }

  const findAccount = async (identifier: string): Promise<UserAccount | null> => {
    const trimmed = identifier.trim()
    if (trimmed.includes('@')) return centralDb.getAccountByVerifiedEmail(trimmed)
    const username = trimmed.toLowerCase()
    return isValidUsername(username) ? centralDb.getUserAccount(username) : null
  }

  const sendNotice = (email: string, username: string, kind: RecoveryNoticeKind) => {
    void mailer
      .send(email, recoveryNoticeEmail({ kind, username }), 'recovery_notice')
      .catch(() => log.error('⚠️ Recovery notice mail failed'))
  }

  const complete = async (token: string, newPassword?: string): Promise<RecoveryCompletion> => {
    if (newPassword !== undefined && !(await passwordSignIn())) return { error: 'passwords_off', ok: false }
    const checkedFrom = now()
    const recovered: { account?: UserAccount & { email: string }; validFrom?: Date } = {}
    await centralDb.consumeAccountEmailToken(
      hashEmailLinkToken(token),
      'reset',
      async (consumed, accounts) => {
        if (!isValidUsername(consumed.username)) return
        const found = await accounts.getUserAccount(consumed.username)
        if (!isRecoverable(found, now()) || found.email !== consumed.email) return
        if (newPassword !== undefined) {
          await setPassword(found.username, newPassword, accounts)
          // As in a password change: no await between the time and refusing older tokens here.
          // Should the transaction roll back after this, this process has ended the sessions anyway.
          const validFrom = now()
          sessionsEnded(found.username, validFrom)
          await accounts.setSessionsValidFrom(found.username, validFrom)
          recovered.validFrom = validFrom
        }
        recovered.account = found
      },
    )
    const { account } = recovered
    if (!account) return { error: 'invalid_link', ok: false }
    const { username } = account
    const reset = newPassword !== undefined
    if (reset) clearFailedLogins(username)
    const kind: RecoveryNoticeKind = reset ? 'password_reset' : 'recovery_sign_in'
    await audit(username, reset ? 'Password reset by email; other sessions signed out' : 'Recovery sign-in')
    sendNotice(account.email, username, kind)
    void pruneAuditLog(username).catch(() => log.error(`⚠️ Pruning the audit log of ${username} failed`))
    return {
      is_admin: await centralDb.isAdmin(username),
      ok: true,
      token: await createSessionToken(
        username,
        recovered.validFrom ? sessionAfter(recovered.validFrom) : checkedFrom,
      ),
      username,
    }
  }

  return {
    completeRecovery: async (token, newPassword) => {
      if (newPassword === undefined) return complete(token)
      if (!(await passwordSignIn())) return { error: 'passwords_off', ok: false }
      const named = await centralDb.peekAccountEmailToken(hashEmailLinkToken(token), 'reset')
      if (!named) return { error: 'invalid_link', ok: false }
      // Before the transaction: a reset that waits must not hold a connection the running change needs.
      return waysIn.change(named.username, () => complete(token, newPassword))
    },

    requestRecovery: async (identifier) => {
      try {
        if (!(await mailer.isConfigured())) return
        const account = await findAccount(identifier)
        if (isRecoverable(account, now())) await sendRecoveryLink(account)
      } catch {
        log.error('⚠️ An account recovery request failed')
      }
    },

    sendVerification: async (username) => {
      const account = await centralDb.getUserAccount(username)
      if (!account?.email) return 'no_email'
      if (account.email_verified_at) return 'already_verified'
      if (!(await mailer.isConfigured())) return 'not_configured'
      if (!verificationLimiter.take(username).allowed) return 'rate_limited'
      const token = await issue(username, 'verify', account.email, VERIFY_TOKEN_TTL_MS)
      const result = await mailer.send(
        account.email,
        verificationEmail({ link: verifyEmailLink(webHost, token), username }),
        'verification',
      )
      return result.ok ? 'sent' : result.reason === 'failed' ? 'failed' : 'not_configured'
    },

    verifyEmail: async (token) => {
      const consumed = await centralDb.consumeAccountEmailToken(hashEmailLinkToken(token), 'verify')
      if (!consumed) return 'invalid_link'
      const outcome = await centralDb.markEmailVerified(consumed.username, consumed.email)
      return outcome === 'changed' ? 'invalid_link' : outcome
    },
  }
}
