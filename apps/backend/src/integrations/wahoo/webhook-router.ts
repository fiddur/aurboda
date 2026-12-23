/**
 * Receives Wahoo webhook events. Each carries the webhook token an admin typed into the Wahoo app's
 * settings: without a token configured here, or with another, the event is refused 401. A
 * `workout_summary` for a mapped user is answered 200 at once and its file imported after; every other
 * event, and one for an unknown user, is answered 200 and ignored, since Wahoo retries anything else
 * for days. See docs/wahoo.md.
 */
import type { BaseResponse, WahooWebhookBody, WebhookOk } from '@aurboda/api-spec'
import type { z } from 'zod'

import { wahooWebhookBodySchema } from '@aurboda/api-spec'

import type { WahooWebhookImportOutcome, WahooWebhookWorkout } from './sync.ts'

import { auditInfo, auditWarn } from '../../services/audit-log.ts'
import { constantTimeEqual } from '../../services/constant-time.ts'
import { type TypedRouter, typedRouter } from '../../typed-router.ts'

const WORKOUT_SUMMARY = 'workout_summary'

export interface WahooWebhookRouterDeps {
  /** The `wahoo_webhook_token` server setting, or null when none is set. */
  getWebhookToken: () => Promise<string | null>
  getUsernameByWahooUserId: (wahooUserId: string) => Promise<string | null>
  importWorkout: (
    username: string,
    workout: WahooWebhookWorkout,
  ) => Promise<WahooWebhookImportOutcome | 'ignored'>
  auditInfo?: typeof auditInfo
  auditWarn?: typeof auditWarn
  /** Events no user can be named for go to the server log. */
  logWarn?: (message: string) => void
}

export const wahooTokensMatch = (given: unknown, expected: string): boolean =>
  typeof given === 'string' && constantTimeEqual(given, expected)

const tokenOf = (body: unknown): unknown =>
  body && typeof body === 'object' ? (body as { webhook_token?: unknown }).webhook_token : undefined

const workoutOf = (
  summary: z.output<typeof wahooWebhookBodySchema>['workout_summary'],
): WahooWebhookWorkout | null => {
  const id = summary?.workout_id ?? summary?.workout?.id
  return id === undefined ? null : { fileUrl: summary?.file?.url, id, name: summary?.workout?.name }
}

export const createWahooWebhookRouter = (deps: WahooWebhookRouterDeps): TypedRouter => {
  const router = typedRouter()
  const info = deps.auditInfo ?? auditInfo
  const warn = deps.auditWarn ?? auditWarn
  const logWarn = deps.logWarn ?? ((message: string) => console.warn(message))
  /** One import at a time per user, so two events never open runs side by side. */
  const queues = new Map<string, Promise<unknown>>()

  const serially = <T>(username: string, work: () => Promise<T>): Promise<T> => {
    const next = (queues.get(username) ?? Promise.resolve()).then(work, work)
    const settled = next.catch(() => undefined)
    queues.set(username, settled)
    void settled.then(() => {
      if (queues.get(username) === settled) queues.delete(username)
    })
    return next
  }

  const handleWorkout = async (wahooUserId: string, workout: WahooWebhookWorkout) => {
    const username = await deps.getUsernameByWahooUserId(wahooUserId)
    if (!username) {
      logWarn(`Wahoo webhook: workout ${workout.id} for an unknown Wahoo user ignored`)
      return
    }
    await info(username, 'sync', `Wahoo webhook: workout ${workout.id}`)
    try {
      const outcome = await serially(username, () => deps.importWorkout(username, workout))
      if (outcome === 'failed') {
        await warn(username, 'sync', `Wahoo webhook: workout ${workout.id} could not be imported`)
      }
    } catch (error) {
      await warn(username, 'sync', `Wahoo webhook: importing workout ${workout.id} failed`, {
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  router.post<Record<string, never>, WebhookOk | BaseResponse, WahooWebhookBody>('/', async (req, res) => {
    let expected: string | null
    try {
      expected = await deps.getWebhookToken()
    } catch (error) {
      console.error('Wahoo webhook: the token setting could not be read:', error)
      res.status(500).json({ error: 'Internal error', success: false })
      return
    }
    if (!expected || !wahooTokensMatch(tokenOf(req.body), expected)) {
      logWarn(
        expected
          ? 'Wahoo webhook: event with a wrong or missing webhook token refused'
          : 'Wahoo webhook: event refused, no wahoo_webhook_token is configured',
      )
      res.status(401).json({ error: 'Invalid webhook token', success: false })
      return
    }

    res.json({ status: 'ok' })

    const parsed = wahooWebhookBodySchema.safeParse(req.body)
    if (!parsed.success) {
      logWarn('Wahoo webhook: event with an unreadable body ignored')
      return
    }
    const { event, event_type, user, workout_summary } = parsed.data
    const workout = workoutOf(workout_summary)
    if ((event ?? event_type) !== WORKOUT_SUMMARY || !user || !workout) return

    handleWorkout(user.id, workout).catch((error) => {
      console.error('Wahoo webhook event handler error:', error)
    })
  })

  return router
}
