import type { RequestHandler } from 'express'

import {
  type ResolveFediverseBody,
  resolveFediverseBodySchema,
  type ResolveFediverseResponse,
} from '@aurboda/api-spec'

import type { ResolveFediverse } from '../services/feed-resolve.ts'

import { type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody } from '../validation.ts'

export const createFeedResolveRouter = (
  authMiddleware: RequestHandler,
  resolve?: ResolveFediverse,
): TypedRouter => {
  const router = typedRouter()

  router.post<Record<string, never>, ResolveFediverseResponse, ResolveFediverseBody>(
    '/',
    authMiddleware,
    validateBody(resolveFediverseBodySchema),
    async (req, res) => {
      if (resolve == null) {
        return res.status(503).json({ error: 'Federation is not available', success: false })
      }
      const result = await resolve(req.user!, req.body.uri)
      if (!result.ok) {
        return res.status(result.status).json({ error: result.error, success: false })
      }
      res.json(
        result.kind === 'account'
          ? { account: result.account, kind: result.kind, success: true }
          : { entry: result.entry, kind: result.kind, success: true },
      )
    },
  )

  return router
}
