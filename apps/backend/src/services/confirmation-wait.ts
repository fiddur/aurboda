import { CONFIRMATION_WAIT_DAYS } from '@aurboda/api-spec'

import type { SessionConfirmationsApi } from './central-session-confirmations.ts'
import type { Mailer } from './email.ts'
import type { Notifier, RaiseNotificationInput } from './notifications.ts'
import type { createTokenBucketLimiter } from './rate-limit.ts'

import { isoMinute } from './api-token-expiry.ts'
import { confirmWaitEmail } from './email-templates.ts'
import { hashSessionToken } from './session-confirmations.ts'

const WAIT_MS = CONFIRMATION_WAIT_DAYS * 86_400_000

export type ConfirmationWaitStart = { ok: true } | { ok: false; retry_after_seconds: number }

export interface ConfirmationWait {
  /**
   * Starts the wait of a session that cannot confirm. Ok also when it waits already or is confirmed, which changes
   * nothing, and a start that joins the running one of the same session. Rejects when the account could not be told:
   * there is no wait then.
   */
  start: (username: string, token: string) => Promise<ConfirmationWaitStart>
}

export interface ConfirmationWaitDeps {
  store: Pick<SessionConfirmationsApi, 'getSessionConfirmation' | 'startConfirmationWait'>
  /** Refuses the start instead of leaving it untold: every start sends a notification, a push and a mail. */
  limiter: Pick<ReturnType<typeof createTokenBucketLimiter>, 'giveBack' | 'take'>
  raise: Notifier['raise']
  sendAccountEmail: Mailer['sendAccountEmail']
  audit: (username: string, message: string, details: Record<string, unknown>) => Promise<void>
  now?: () => Date
  log?: Pick<Console, 'error'>
}

const waitNotice = (from: Date): RaiseNotificationInput => ({
  body: `A device that is logged in to your account asked to make important changes without your password, passkey or sign-in provider. It can do so from ${isoMinute(from.toISOString())} (UTC), unless someone signs in to the account before then. If this was you, just wait. If not, choose Sign out everywhere in Settings.`,
  link: '/settings#sessions',
  title: 'Someone wants to skip "Confirm it\'s you"',
  type: 'confirm_wait',
})

export const createConfirmationWait = ({
  store,
  limiter,
  raise,
  sendAccountEmail,
  audit,
  now = () => new Date(),
  log = console,
}: ConfirmationWaitDeps): ConfirmationWait => {
  const inBackground = (what: string, username: string, run: () => Promise<unknown>): void => {
    void Promise.resolve()
      .then(run)
      .catch((error: unknown) => log.error(`⚠️ ${what} of ${username} failed:`, error))
  }

  const tell = async (username: string, from: Date): Promise<void> => {
    try {
      if (!(await raise(username, waitNotice(from)))) throw new Error('The notice of the wait was not stored')
    } catch (error) {
      limiter.giveBack(username)
      throw error
    }
  }

  const begin = async (username: string, token_hash: string): Promise<ConfirmationWaitStart> => {
    const at = now()
    const current = await store.getSessionConfirmation(token_hash)
    if (current && current.confirmed_until > at) return { ok: true }

    const taken = limiter.take(username)
    if (!taken.allowed) return { ok: false, retry_after_seconds: taken.retry_after_seconds }

    const from = new Date(at.getTime() + WAIT_MS)
    const confirmed_until = new Date(from.getTime() + WAIT_MS)
    // Told first, so that no wait runs untold. Not in one transaction: the account's own database can keep the notice
    // waiting for long, and the few central connections are everyone's.
    await tell(username, from)
    const started = await store.startConfirmationWait(
      { confirmed_from: from, confirmed_until, token_hash, username },
      at,
    )
    if (!started) return { ok: true }

    inBackground('The mail about the wait', username, () =>
      sendAccountEmail(
        username,
        confirmWaitEmail({ from: isoMinute(from.toISOString()), username }),
        'recovery_notice',
      ),
    )
    inBackground('The audit entry about the wait', username, () =>
      audit(username, 'Asked to go on without confirming', { from: from.toISOString() }),
    )
    return { ok: true }
  }

  const running = new Map<string, Promise<ConfirmationWaitStart>>()

  return {
    start: (username, token) => {
      const token_hash = hashSessionToken(token)
      const joined = running.get(token_hash)
      if (joined) return joined
      const start = begin(username, token_hash).finally(() => running.delete(token_hash))
      running.set(token_hash, start)
      return start
    },
  }
}
