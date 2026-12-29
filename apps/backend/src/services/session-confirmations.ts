import { CONFIRMATION_MINUTES, type ConfirmationResponse } from '@aurboda/api-spec'
import { createHash } from 'node:crypto'

import type { Auth, TokenOptions } from '../auth.ts'
import type { CentralDb } from './central-db.ts'
import type { SessionConfirmationsApi } from './central-session-confirmations.ts'

import { isRecoverable } from './account-recovery.ts'
import { enabledLinkedProviders } from './linked-providers.ts'

const CONFIRMATION_MS = CONFIRMATION_MINUTES * 60_000

export const hashSessionToken = (token: string): string => createHash('sha256').update(token).digest('hex')

export interface SessionConfirmations {
  /**
   * A new session token for someone who just proved who they are, confirmed from now. It ends the waits of the
   * account, since whoever can sign in can confirm. A failure of either is logged and never fails the sign-in: its
   * session is then not confirmed, or a wait goes on.
   */
  signIn: (username: string, options?: TokenOptions) => Promise<string>
  /** Gives a token that replaces another what is left of that one's confirmation, with the same end. Never rejects. */
  carryOver: (from: string, to: string) => Promise<void>
  /** Until when this token of `username` is confirmed, or null when it is not now. */
  confirmedUntil: (username: string, token: string) => Promise<Date | null>
  /** When the wait of this token of `username` ends and it counts as confirmed, or null when none runs. */
  waitUntil: (username: string, token: string) => Promise<Date | null>
}

export interface SessionConfirmationsDeps {
  auth: Pick<Auth, 'createToken'>
  store: SessionConfirmationsApi
  now?: () => Date
  log?: Pick<Console, 'error'>
}

export const createSessionConfirmations = ({
  auth,
  store,
  now = () => new Date(),
  log = console,
}: SessionConfirmationsDeps): SessionConfirmations => ({
  carryOver: async (from, to) => {
    try {
      await store.copySessionConfirmation(hashSessionToken(from), hashSessionToken(to), now())
    } catch (error) {
      log.error('⚠️ Carrying a confirmation over to a new session token failed:', error)
    }
  },

  confirmedUntil: async (username, token) => {
    const row = await store.getSessionConfirmation(hashSessionToken(token))
    if (row?.username !== username) return null
    const at = now()
    return row.confirmed_from <= at && at < row.confirmed_until ? row.confirmed_until : null
  },

  signIn: async (username, options) => {
    const token = auth.createToken(username, options)
    try {
      await store.endConfirmationWaits(username)
    } catch (error) {
      log.error(`⚠️ Ending the waits of ${username} at a sign-in failed:`, error)
    }
    try {
      const at = now()
      await store.saveSessionConfirmation(
        {
          confirmed_from: at,
          confirmed_until: new Date(at.getTime() + CONFIRMATION_MS),
          token_hash: hashSessionToken(token),
          username,
        },
        at,
      )
    } catch (error) {
      log.error(`⚠️ Recording the sign-in of ${username} or dropping ended records failed:`, error)
    }
    return token
  },

  waitUntil: async (username, token) => {
    const row = await store.getSessionConfirmation(hashSessionToken(token))
    return row?.username === username && now() < row.confirmed_from ? row.confirmed_from : null
  },
})

export type ConfirmationWays = Pick<
  ConfirmationResponse,
  'passkey' | 'password' | 'providers' | 'recovery_email'
>

export interface ConfirmationWaysDeps {
  store: Pick<CentralDb, 'getOidcProvider' | 'getPasswordLogin' | 'getUserAccount' | 'listOidcLinksForUser'>
  countPasskeys: (username: string) => Promise<number>
  /** The admin's switch; off, a password signs in only an account with no other way in. */
  passwordSignIn: () => Promise<boolean>
  emailConfigured: () => Promise<boolean>
  /** Recovery refuses an account whose name today's rule does not allow. */
  isValidUsername: (username: string) => boolean
  now?: () => Date
}

/** The ways an account has to confirm: those that would sign it in now, and whether it can be sent a recovery link. */
export const createConfirmationWays =
  ({
    store,
    countPasskeys,
    passwordSignIn,
    emailConfigured,
    isValidUsername,
    now = () => new Date(),
  }: ConfirmationWaysDeps) =>
  async (username: string): Promise<ConfirmationWays> => {
    const [passwordLogin, passwordsOn, passkeys, linked, account, canSendMail] = await Promise.all([
      store.getPasswordLogin(username),
      passwordSignIn(),
      countPasskeys(username),
      enabledLinkedProviders(store, username),
      store.getUserAccount(username),
      emailConfigured(),
    ])
    const passkey = passkeys > 0
    const otherWayIn = passkey || linked.length > 0
    return {
      passkey,
      password: passwordLogin && (passwordsOn || !otherWayIn),
      providers: linked.map(({ email, provider }) => ({
        display_name: provider.display_name,
        id: provider.id,
        login_hint: email,
      })),
      recovery_email: canSendMail && isValidUsername(username) && isRecoverable(account, now()),
    }
  }
