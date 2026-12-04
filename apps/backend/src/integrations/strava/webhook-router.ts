/**
 * Strava webhooks:
 * - GET: subscription validation (hub.challenge)
 * - POST: event notification (must respond < 2 seconds)
 *
 * One subscription per application covers all athletes.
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
import { PRIORITY_WEBHOOK } from '../../services/strava-queue.ts'
import { type TypedRouter, typedRouter } from '../../typed-router.ts'
import { validateQuery } from '../../validation.ts'
import { losslessIntegerReviver, toStravaId } from './ids.ts'

/** Webhook events carry ids only as JSON numbers, so they are parsed without rounding. */
export const stravaWebhookBodyParser = (): RequestHandler => json({ reviver: losslessIntegerReviver })

export interface StravaWebhookRouterDeps {
  verifyToken: string
  getUsernameByStravaAthleteId: (stravaAthleteId: string) => Promise<string | null>
  enqueueActivityFetch: (user: string, activityId: string, priority: number) => Promise<void>
  softDeleteStravaActivity: (user: string, stravaActivityId: string) => Promise<void>
  handleDeauthorization: (stravaAthleteId: string) => Promise<void>
}

export const createStravaWebhookRouter = (deps: StravaWebhookRouterDeps): TypedRouter => {
  const router = typedRouter()

  router.get<
    Record<string, never>,
    StravaWebhookChallengeResponse | BaseResponse,
    unknown,
    StravaWebhookChallengeQuery
  >('/', validateQuery(stravaWebhookChallengeQuerySchema), (req, res) => {
    if (req.query['hub.verify_token'] !== deps.verifyToken) {
      res.status(403).json({ error: 'Invalid verification', success: false })
      return
    }
    res.json({ 'hub.challenge': req.query['hub.challenge'] })
  })

  // Strava wants the answer within 2 seconds, so the event is handled after it.
  router.post<Record<string, never>, string, StravaWebhookBody>('/', (req, res) => {
    res.status(200).send('EVENT_RECEIVED')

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
