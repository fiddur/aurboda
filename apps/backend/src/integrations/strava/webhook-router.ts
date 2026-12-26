/**
 * Strava webhooks:
 * - GET: subscription validation (hub.challenge)
 * - POST: event notification (must respond < 2 seconds)
 *
 * One subscription per application covers all athletes. Strava signs nothing, so the path carries
 * a secret (`webhook-secrets.ts`) and anything else under it is answered 404.
 */

import {
  type BaseResponse,
  type StravaWebhookBody,
  type StravaWebhookChallengeQuery,
  stravaWebhookChallengeQuerySchema,
  type StravaWebhookChallengeResponse,
} from '@aurboda/api-spec'
import { json, type RequestHandler } from 'express'

import type { StravaWebhookEvent } from './types.ts'

import { auditInfo } from '../../services/audit-log.ts'
import { constantTimeEqual } from '../../services/constant-time.ts'
import { PRIORITY_WEBHOOK } from '../../services/strava-queue.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../../typed-router.ts'
import { validateQuery } from '../../validation.ts'
import { losslessIntegerReviver, toStravaId } from './ids.ts'

const notFound: BaseResponse = { error: 'Not found', success: false }

/**
 * Webhook events carry ids only as JSON numbers, so they are parsed without rounding. A request
 * without the path token is answered 404 before its body is read.
 */
export const stravaWebhookBodyParser = (pathToken: string): RequestHandler => {
  const parse = json({ reviver: losslessIntegerReviver })
  return (req, res, next) => {
    const [token = '', ...rest] = req.path.split('/').filter(Boolean)
    if (rest.length > 0 || !constantTimeEqual(token, pathToken)) {
      res.status(404).json(notFound)
      return
    }
    parse(req, res, next)
  }
}

export interface StravaWebhookRouterDeps {
  pathToken: string
  verifyToken: string
  /** The subscription events must name; undefined while it is not known, which lets any through. */
  expectedSubscriptionId: () => number | undefined
  getUsernameByStravaAthleteId: (stravaAthleteId: string) => Promise<string | null>
  enqueueActivityFetch: (user: string, activityId: string, priority: number) => Promise<void>
  softDeleteStravaActivity: (user: string, stravaActivityId: string) => Promise<void>
  handleDeauthorization: (stravaAthleteId: string) => Promise<void>
}

export const createStravaWebhookRouter = (deps: StravaWebhookRouterDeps): TypedRouter => {
  const router = typedRouter()

  const requirePathToken: AnyMiddleware = (req, res, next) => {
    if (constantTimeEqual(String(req.params.token), deps.pathToken)) next()
    else res.status(404).json(notFound)
  }

  router.get<
    { token: string },
    StravaWebhookChallengeResponse | BaseResponse,
    unknown,
    StravaWebhookChallengeQuery
  >('/:token', requirePathToken, validateQuery(stravaWebhookChallengeQuerySchema), (req, res) => {
    if (!constantTimeEqual(req.query['hub.verify_token'], deps.verifyToken)) {
      res.status(403).json({ error: 'Invalid verification', success: false })
      return
    }
    res.json({ 'hub.challenge': req.query['hub.challenge'] })
  })

  // Strava wants the answer within 2 seconds, so the event is handled after it.
  router.post<{ token: string }, string, StravaWebhookBody>('/:token', requirePathToken, (req, res) => {
    res.status(200).send('EVENT_RECEIVED')

    const expected = deps.expectedSubscriptionId()
    if (expected !== undefined && req.body.subscription_id !== expected) return

    handleEvent(req.body, deps).catch((error) => {
      console.error('Strava webhook event handler error:', error)
    })
  })

  return router
}

const handleEvent = async (event: StravaWebhookEvent, deps: StravaWebhookRouterDeps): Promise<void> => {
  const ownerId = toStravaId(event.owner_id)
  if (!ownerId) return

  if (event.object_type === 'activity') {
    const activityId = toStravaId(event.object_id)
    if (!activityId) return

    const username = await deps.getUsernameByStravaAthleteId(ownerId)
    if (!username) return

    if (event.aspect_type === 'create' || event.aspect_type === 'update') {
      auditInfo(username, 'sync', `🏃 Strava webhook: ${event.aspect_type} activity ${activityId}`)
      await deps.enqueueActivityFetch(username, activityId, PRIORITY_WEBHOOK)
    } else if (event.aspect_type === 'delete') {
      auditInfo(username, 'sync', `🗑️ Strava webhook: delete activity ${activityId}`)
      await deps.softDeleteStravaActivity(username, activityId)
    }
  }

  if (event.object_type === 'athlete' && event.aspect_type === 'delete') {
    await deps.handleDeauthorization(ownerId)
  }
}
