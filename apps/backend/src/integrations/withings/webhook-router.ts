/**
 * Receives Withings data notifications. They are unsigned, so one counts only with the token of the user it names
 * in the callback URL, and is never trusted beyond "go look": it is answered 200 at once (an unknown user, a wrong
 * token and an unreadable body too, so Withings does not retry and no caller learns which ids exist), and a mapped
 * user gets a debounced pull with their own token: at most a minute after the first of a
 * stream of notifications, and at least a minute after the last pull a notification started. A profile notice of
 * unlink or delete only makes the grant be checked with Withings.
 */

import {
  type WebhookOk,
  type WithingsNotifyBody,
  withingsNotifyBodySchema,
  type WithingsNotifyQuery,
} from '@aurboda/api-spec'

import { auditError, auditInfo } from '../../services/audit-log.ts'
import { keyedDebouncer } from '../../services/keyed-debouncer.ts'
import { type TypedRouter, typedRouter } from '../../typed-router.ts'

const DEBOUNCE_MS = 5000
const MAX_WAIT_MS = 60_000
const MIN_SYNC_INTERVAL_MS = 60_000
const PROFILE_APPLI = 46

export interface WithingsWebhookRouterDeps {
  getUsernameByWithingsUserId: (withingsUserId: string) => Promise<string | null>
  /** Whether `token` is the one in the callback URL `username` was subscribed with. */
  isValidToken: (username: string, token: string | undefined) => Promise<boolean>
  /** Whether a notification may start a sync for `username`; asked before one is announced in the audit log. */
  shouldSync: (username: string) => Promise<boolean>
  syncWithingsForUser: (username: string, notifiedWindow?: { start: Date; end: Date }) => Promise<void>
  verifyWithingsGrant: (username: string) => Promise<void>
  auditInfo?: typeof auditInfo
  auditError?: typeof auditError
  logInfo?: (message: string) => void
  debounceMs?: number
  /** The longest a stream of notifications may put a pull off. */
  maxWaitMs?: number
  /** The least time between two pulls notifications start for one user. */
  minSyncIntervalMs?: number
  now?: () => number
}

export type WithingsWebhookRouter = TypedRouter & { clearPendingWebhookSyncs: () => void }

const joinWindows = (
  a: { start: Date; end: Date } | undefined,
  b: { start: Date; end: Date } | undefined,
): { start: Date; end: Date } | undefined => {
  if (!a || !b) return a ?? b
  return {
    end: a.end > b.end ? a.end : b.end,
    start: a.start < b.start ? a.start : b.start,
  }
}

const firstString = (value: unknown): string | undefined => {
  const first: unknown = Array.isArray(value) ? value[0] : value
  return typeof first === 'string' ? first : undefined
}

export const createWithingsWebhookRouter = (deps: WithingsWebhookRouterDeps): WithingsWebhookRouter => {
  const router = typedRouter() as WithingsWebhookRouter
  const info = deps.auditInfo ?? auditInfo
  const error = deps.auditError ?? auditError
  const logInfo = deps.logInfo ?? ((message: string) => console.info(message))
  const debounceMs = deps.debounceMs ?? DEBOUNCE_MS
  const maxWaitMs = deps.maxWaitMs ?? MAX_WAIT_MS
  const minSyncIntervalMs = deps.minSyncIntervalMs ?? MIN_SYNC_INTERVAL_MS
  const now = deps.now ?? Date.now
  const syncs = keyedDebouncer<{ start: Date; end: Date } | undefined>({
    maxWaitMs,
    merge: joinWindows,
    minIntervalMs: minSyncIntervalMs,
    ms: debounceMs,
    now,
    run: (username, window) => {
      void (async () => {
        try {
          if (!(await deps.shouldSync(username))) return
          await info(username, 'sync', 'Withings notification: syncing')
          await deps.syncWithingsForUser(username, window)
        } catch (failure) {
          await error(username, 'sync', 'Notification-triggered Withings sync failed', {
            error: String(failure),
          })
        }
      })()
    },
  })

  const grantChecks = keyedDebouncer<undefined>({
    maxWaitMs,
    ms: debounceMs,
    now,
    run: (username) => {
      void deps
        .verifyWithingsGrant(username)
        .catch((failure) =>
          error(username, 'auth', 'Withings grant check failed', { error: String(failure) }),
        )
    },
  })

  router.clearPendingWebhookSyncs = (): void => {
    syncs.clear()
    grantChecks.clear()
  }

  router.get<Record<string, never>, WebhookOk>('/', (_req, res) => {
    res.status(200).end()
  })

  router.post<Record<string, never>, WebhookOk, WithingsNotifyBody, WithingsNotifyQuery>(
    '/',
    async (req, res) => {
      res.json({ status: 'ok' })

      const parsed = withingsNotifyBodySchema.safeParse(req.body)
      if (!parsed.success) {
        logInfo('Withings notification with an unreadable body ignored')
        return
      }
      const { action, appli, enddate, startdate, userid } = parsed.data
      try {
        const username = await deps.getUsernameByWithingsUserId(userid)
        if (!username) {
          logInfo(`Withings notification (appli ${appli}) for an unknown user ignored`)
          return
        }
        if (!(await deps.isValidToken(username, firstString(req.query.token)))) {
          logInfo('Withings notification with a wrong or missing token ignored')
          return
        }
        if (appli === PROFILE_APPLI) {
          if (action === 'unlink' || action === 'delete') grantChecks.schedule(username, undefined)
          return
        }
        const window =
          startdate !== undefined && enddate !== undefined && startdate <= enddate
            ? { end: new Date(enddate * 1000), start: new Date(startdate * 1000) }
            : undefined
        syncs.schedule(username, window)
      } catch (failure) {
        console.error('Withings notification could not be handled:', failure)
      }
    },
  )

  return router
}
