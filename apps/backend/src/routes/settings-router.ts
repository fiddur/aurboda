import {
  type BaseResponse,
  goalHistoryQuerySchema,
  type GoalPreviewBody,
  goalPreviewBodySchema,
  type GoalPreviewResponse,
  type GoalHistoryQuery,
  type GoalHistoryResponse,
  type GoalsProgressResponse,
  type GoalStreaksResponse,
  type MenuSettingsResponse,
  type PutTagMappingBody,
  putTagMappingBodySchema,
  type SetTagMappingResponse,
  type UpdateSettingsInput,
  updateSettingsInputSchema,
  type UserSettingsResponse,
  type WidgetGoalsProgressResponse,
} from '@aurboda/api-spec'

import { getGoalHistory } from '../services/goal-history.ts'
import { getGoalStreaks, getWidgetGoalsProgress } from '../services/goal-streaks.ts'
import { getGoalPreview, getGoalsProgress } from '../services/goals.ts'
import {
  getMenuSettings,
  getSettingsResponse,
  type HrSettingsChanged,
  type ProfileChanged,
  setTagMapping,
  validateAndUpdateSettings,
} from '../services/settings.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createSettingsRouter = (
  authMiddleware: AnyMiddleware,
  onHrSettingsChanged?: HrSettingsChanged,
  onProfileChanged?: ProfileChanged,
): TypedRouter => {
  const router = typedRouter()
  router.get<Record<string, never>, UserSettingsResponse>(
    '/user/settings',
    authMiddleware,
    async (req, res) => {
      const result = await getSettingsResponse(req.user!)
      res.json(result)
    },
  )

  router.get<Record<string, never>, MenuSettingsResponse>(
    '/user/settings/menu',
    authMiddleware,
    async (req, res) => {
      res.json(await getMenuSettings(req.user!))
    },
  )

  router.patch<Record<string, never>, UserSettingsResponse, UpdateSettingsInput>(
    '/user/settings',
    authMiddleware,
    validateBody(updateSettingsInputSchema),
    async (req, res) => {
      const result = await validateAndUpdateSettings(
        req.user!,
        req.body,
        onHrSettingsChanged,
        onProfileChanged,
      )
      if (!result.success) {
        return res.status(400).json(result)
      }
      res.json(result)
    },
  )

  router.put<{ tag_key: string }, SetTagMappingResponse, PutTagMappingBody>(
    '/user/tag-mappings/:tag_key',
    authMiddleware,
    validateBody(putTagMappingBodySchema),
    async (req, res) => {
      const mapping = await setTagMapping(req.user!, req.params.tag_key, req.body.name, req.body.icon)
      res.json({ mapping, success: true })
    },
  )

  router.post<Record<string, never>, GoalPreviewResponse, GoalPreviewBody>(
    '/goals/preview',
    authMiddleware,
    validateBody(goalPreviewBodySchema),
    async (req, res) => {
      res.json({ ...(await getGoalPreview(req.user!, req.body)), success: true })
    },
  )

  router.get<Record<string, never>, GoalsProgressResponse>(
    '/goals/progress',
    authMiddleware,
    async (req, res) => {
      const goals = await getGoalsProgress(req.user!)
      res.json({ goals, success: true })
    },
  )

  router.get<Record<string, never>, WidgetGoalsProgressResponse>(
    '/goals/progress/widget',
    authMiddleware,
    async (req, res) => {
      const goals = await getWidgetGoalsProgress(req.user!)
      res.json({ goals, success: true })
    },
  )

  router.get<Record<string, never>, GoalStreaksResponse>(
    '/goals/streaks',
    authMiddleware,
    async (req, res) => {
      const streaks = await getGoalStreaks(req.user!)
      res.json({ streaks, success: true })
    },
  )

  router.get<{ id: string }, GoalHistoryResponse | BaseResponse, unknown, GoalHistoryQuery>(
    '/goals/:id/history',
    authMiddleware,
    validateQuery(goalHistoryQuerySchema),
    async (req, res) => {
      const result = await getGoalHistory(req.user!, req.params.id, req.query)
      if (!result) return res.status(404).json({ error: 'Goal not found', success: false })
      res.json(result)
    },
  )

  return router
}
