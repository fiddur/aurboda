import type { TokenOptions } from '../auth.ts'

import { sessionAfter } from '../auth.ts'

export interface SessionEnderDeps {
  setSessionsValidFrom: (username: string, at: Date) => Promise<boolean>
  /** Tells this process at once that sessions issued before `validFrom` are no longer valid. */
  sessionsEnded: (username: string, validFrom: Date) => void
  now?: () => Date
}

/** Ends every session token of an account and resolves to the time its sessions are valid from. */
export const endSessions = async (
  { setSessionsValidFrom, sessionsEnded, now = () => new Date() }: SessionEnderDeps,
  username: string,
): Promise<Date> => {
  // No await between taking the time and refusing older tokens here: a token an old session
  // mints while this runs is then issued at or before `validFrom`, and refused.
  const validFrom = now()
  sessionsEnded(username, validFrom)
  if (!(await setSessionsValidFrom(username, validFrom))) {
    throw new Error(`No account row for ${username}: its other sessions were ended in this process only`)
  }
  return validFrom
}

export type SignOutEverywhereResult =
  | { ok: true; token: string }
  | { ok: false; error: 'no_account' | 'signed_out' }

export type SignOutUserResult = { ok: true } | { ok: false; error: 'not_found' | 'no_account' }

export interface SessionRevocation {
  /**
   * Ends the account's sessions; the answer's renewable token is the one session left, confirmed as long as
   * `askingToken` was. `stillSignedIn` is whether the asking session is still valid.
   */
  signOutEverywhere: (
    username: string,
    stillSignedIn: () => boolean,
    askingToken: string,
  ) => Promise<SignOutEverywhereResult>
  /** The same for another account, asked for by an admin. */
  signOutUser: (username: string, admin: string) => Promise<SignOutUserResult>
}

export interface SessionRevocationDeps extends SessionEnderDeps {
  userExists: (username: string) => Promise<boolean>
  /** Whether the account has a `user_accounts` row to store its sessions' valid-from time on. */
  hasAccountRow: (username: string) => Promise<boolean>
  createToken: (username: string, options: TokenOptions) => string
  /** Hands the confirmation of the asking session on to the new one (`SessionConfirmations`). Never rejects. */
  carryOver: (from: string, to: string) => Promise<void>
  audit: (username: string, message: string, details?: Record<string, unknown>) => Promise<void>
}

/** API tokens, MCP sign-ins and Health Bridge devices are not sessions and keep working. */
export const createSessionRevocation = ({
  userExists,
  hasAccountRow,
  createToken,
  carryOver,
  audit,
  ...enderDeps
}: SessionRevocationDeps): SessionRevocation => ({
  signOutEverywhere: async (username, stillSignedIn, askingToken) => {
    if (!(await hasAccountRow(username))) return { error: 'no_account', ok: false }
    // No await between this and `endSessions`: another sign-out may have ended the asking session since
    // the request was authenticated, and it would otherwise get the one session left.
    if (!stillSignedIn()) return { error: 'signed_out', ok: false }
    const validFrom = await endSessions(enderDeps, username)
    await audit(username, 'Signed out everywhere; other sessions ended')
    const token = createToken(username, { issuedAt: sessionAfter(validFrom), renewable: true })
    await carryOver(askingToken, token)
    return { ok: true, token }
  },

  signOutUser: async (username, admin) => {
    if (!(await userExists(username))) return { error: 'not_found', ok: false }
    if (!(await hasAccountRow(username))) return { error: 'no_account', ok: false }
    await endSessions(enderDeps, username)
    await audit(username, 'Signed out everywhere by an admin; every session ended')
    if (admin !== username) await audit(admin, 'Signed a user out everywhere', { username })
    return { ok: true }
  },
})
