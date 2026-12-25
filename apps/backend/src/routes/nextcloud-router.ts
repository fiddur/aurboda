import {
  type BaseResponse,
  type NextcloudCalendarsResponse,
  type NextcloudConnectionResponse,
  type NextcloudDisconnectResponse,
  type NextcloudLoginPollResponse,
  type NextcloudLoginResponse,
  type SetNextcloudCalendarsBody,
  setNextcloudCalendarsBodySchema,
  type StartNextcloudLoginBody,
  startNextcloudLoginBodySchema,
} from '@aurboda/api-spec'

import type { NextcloudService } from '../services/nextcloud.ts'

import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

/** What the service refused, as an answer; anything else is an unexpected error and thrown on. */
const refusal = (error: unknown): { body: { error: string; success: false }; code: 400 | 502 } => {
  if (error instanceof NextcloudInputError) {
    return { body: { error: error.message, success: false }, code: 400 }
  }
  if (error instanceof NextcloudApiError) return { body: { error: error.message, success: false }, code: 502 }
  throw error
}

export const createNextcloudRouter = (
  authMiddleware: AnyMiddleware,
  nextcloud: Pick<
    NextcloudService,
    'disconnect' | 'getConnection' | 'listCalendars' | 'pollLogin' | 'setCalendars' | 'startLogin'
  >,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, NextcloudConnectionResponse>('/', authMiddleware, async (req, res) => {
    res.json(await nextcloud.getConnection(req.user!))
  })

  router.delete<Record<string, never>, NextcloudDisconnectResponse>('/', authMiddleware, async (req, res) => {
    res.json(await nextcloud.disconnect(req.user!))
  })

  router.post<Record<string, never>, NextcloudLoginResponse | BaseResponse, StartNextcloudLoginBody>(
    '/login',
    authMiddleware,
    validateBody(startNextcloudLoginBodySchema),
    async (req, res) => {
      try {
        res.json(await nextcloud.startLogin(req.user!, req.body.server_url))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.post<Record<string, never>, NextcloudLoginPollResponse | BaseResponse>(
    '/login/poll',
    authMiddleware,
    async (req, res) => {
      try {
        res.json(await nextcloud.pollLogin(req.user!))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.get<Record<string, never>, NextcloudCalendarsResponse | BaseResponse>(
    '/calendars',
    authMiddleware,
    async (req, res) => {
      try {
        res.json(await nextcloud.listCalendars(req.user!))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  router.put<Record<string, never>, NextcloudCalendarsResponse | BaseResponse, SetNextcloudCalendarsBody>(
    '/calendars',
    authMiddleware,
    validateBody(setNextcloudCalendarsBodySchema),
    async (req, res) => {
      try {
        res.json(await nextcloud.setCalendars(req.user!, req.body.hrefs))
      } catch (error) {
        const { body, code } = refusal(error)
        res.status(code).json(body)
      }
    },
  )

  return router
}
