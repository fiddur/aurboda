import { blankToNull } from '@aurboda/api-spec'

import type { VerificationSendResult } from './account-recovery.ts'
import type { CentralDb } from './central-db.ts'
import type { UserAccount } from './central-user-accounts.ts'
import type { EmailChangeNotice } from './email-templates.ts'

/** How long a changed address cannot recover the account, so the owner has time to react. */
export const EMAIL_RECOVERY_HOLD_MS = 3 * 24 * 60 * 60 * 1000

export const emailRecoveryHoldEnd = (now: Date): Date => new Date(now.getTime() + EMAIL_RECOVERY_HOLD_MS)

/** When the account's running recovery hold ends, or null when it has none. */
export const activeRecoveryHold = (
  account: Pick<UserAccount, 'email_recovery_from'> | null,
  now: Date,
): Date | null => {
  const from = account?.email_recovery_from
  return from && from > now ? from : null
}

export type AccountEmailDb = Pick<CentralDb, 'getUserAccount' | 'setUserEmail'>

export interface AccountEmailDeps {
  centralDb: AccountEmailDb
  emailEnabled: () => Promise<boolean>
  sendVerification: (username: string) => Promise<VerificationSendResult>
  /** Mails the address the account had before the change. */
  sendChangeNotice: (previousEmail: string, username: string, notice: EmailChangeNotice) => Promise<unknown>
  /** Writes an entry to the user's own audit log. */
  audit: (username: string, message: string) => Promise<void>
  now?: () => Date
  log?: Pick<Console, 'error'>
}

export interface AccountEmailState {
  email: string | null
  verified: boolean
  email_enabled: boolean
  /** ISO time from which the address can recover the account; null when nothing holds it back. */
  recovery_available_at: string | null
}

const currentTime = (deps: Pick<AccountEmailDeps, 'now'>): Date => (deps.now ?? (() => new Date()))()

const isVerified = (account: UserAccount | null): account is UserAccount & { email: string } =>
  !!account?.email && !!account.email_verified_at

export const ACCOUNT_NOT_SET_UP_ERROR =
  "Your account isn't fully set up yet, so the email can't be saved; try again later"

/** The user's private email address and its state. Used by both REST API and MCP tools. */
export const getAccountEmail = async (
  deps: AccountEmailDeps,
  username: string,
): Promise<AccountEmailState> => {
  const [account, emailEnabled] = await Promise.all([
    deps.centralDb.getUserAccount(username),
    deps.emailEnabled(),
  ])
  return {
    email: account?.email ?? null,
    email_enabled: emailEnabled,
    recovery_available_at: activeRecoveryHold(account, currentTime(deps))?.toISOString() ?? null,
    verified: isVerified(account),
  }
}

/**
 * Sets the user's private email address (already validated and trimmed); an empty string or null
 * clears it. A new address gets a verification link in the background, when the server sends
 * email. Replacing or clearing a verified address holds recovery by email for
 * `EMAIL_RECOVERY_HOLD_MS`, and tells the previous address and the audit log. Resolves to the state
 * as stored, or an error when the account has no `user_accounts` row yet (the startup backfill
 * gives it one). Used by both REST API and MCP tools.
 */
export const setAccountEmail = async (
  deps: AccountEmailDeps,
  username: string,
  email: string | null,
): Promise<({ ok: true } & AccountEmailState) | { ok: false; error: string }> => {
  const newEmail = blankToNull(email)
  const now = currentTime(deps)
  const recoveryFrom = emailRecoveryHoldEnd(now)
  const previous = await deps.centralDb.getUserAccount(username)
  const account = await deps.centralDb.setUserEmail(username, newEmail, recoveryFrom)
  if (!account) return { error: ACCOUNT_NOT_SET_UP_ERROR, ok: false }
  const verified = isVerified(account)
  if (account.email && !verified) startVerification(deps, username)
  if (isVerified(previous) && previous.email !== newEmail) {
    const kind = newEmail === null ? 'removed' : 'changed'
    startChangeNotice(deps, previous.email, username, { kind, recoveryFrom })
    await deps.audit(
      username,
      kind === 'removed'
        ? 'Email address removed'
        : `Email address changed; recovery by email held until ${recoveryFrom.toISOString()}`,
    )
  }
  return {
    email: account.email,
    email_enabled: await deps.emailEnabled(),
    ok: true,
    recovery_available_at: activeRecoveryHold(account, now)?.toISOString() ?? null,
    verified,
  }
}

const startChangeNotice = (
  deps: Pick<AccountEmailDeps, 'log' | 'sendChangeNotice'>,
  previousEmail: string,
  username: string,
  notice: EmailChangeNotice,
) => {
  void deps.sendChangeNotice(previousEmail, username, notice).catch(() => {
    ;(deps.log ?? console).error(`⚠️ Sending the email change notice for ${username} failed`)
  })
}

/** Sends a verification link without waiting for it; a failure is logged without the address. */
export const startVerification = (
  deps: Pick<AccountEmailDeps, 'log' | 'sendVerification'>,
  username: string,
) => {
  void deps.sendVerification(username).catch(() => {
    ;(deps.log ?? console).error(`⚠️ Sending the email verification link for ${username} failed`)
  })
}
