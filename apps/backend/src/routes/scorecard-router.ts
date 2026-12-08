import {
  type BaseResponse,
  type ScorecardDefinition,
  scorecardDefinitionSchema,
  type ScorecardQuery,
  scorecardQuerySchema,
  type ScorecardResponse,
  type ScorecardTemplatesResponse,
} from '@aurboda/api-spec'

import { createScorecardService, type ScorecardService } from '../services/scorecard/index.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createScorecardRouter = (
  authMiddleware: AnyMiddleware,
  service: ScorecardService = createScorecardService(),
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, ScorecardResponse, unknown, ScorecardQuery>(
    '/scorecard',
    authMiddleware,
    validateQuery(scorecardQuerySchema),
    async (req, res) => {
      const at = req.query.at === undefined ? undefined : new Date(req.query.at)
      const scorecard = await service.get(req.user!, at)
      if (scorecard) return res.json({ scorecard, success: true })
      res.json({ restorable: await service.restorable(req.user!), scorecard: null, success: true })
    },
  )

  router.put<Record<string, never>, ScorecardResponse, ScorecardDefinition>(
    '/scorecard',
    authMiddleware,
    validateBody(scorecardDefinitionSchema),
    async (req, res) => {
      const result = await service.set(req.user!, req.body)
      if (!result.success) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ scorecard: result.data, success: true })
    },
  )

  router.delete<Record<string, never>, BaseResponse>('/scorecard', authMiddleware, async (req, res) => {
    const result = await service.remove(req.user!)
    if (!result.success) return res.status(result.status).json({ error: result.error, success: false })
    res.json({ success: true })
  })

  router.post<Record<string, never>, ScorecardResponse>(
    '/scorecard/restore',
    authMiddleware,
    async (req, res) => {
      const result = await service.restore(req.user!)
      if (!result.success) return res.status(result.status).json({ error: result.error, success: false })
      res.json({ scorecard: result.data, success: true })
    },
  )

  router.get<Record<string, never>, ScorecardTemplatesResponse>(
    '/scorecard-templates',
    authMiddleware,
    (_req, res) => {
      res.json({ success: true, templates: service.templates() })
    },
  )

  return router
}
