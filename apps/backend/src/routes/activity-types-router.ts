import {
  type ActivityTypeDefinitionResponse,
  type ActivityTypeDefinitionsResponse,
  type ActivityFieldValuesQuery,
  activityFieldValuesQuerySchema,
  type ActivityFieldValuesResponse,
  type ActivityRecordsQuery,
  activityRecordsQuerySchema,
  type ActivityRecordsResponse,
  type ActivitySessionsQuery,
  activitySessionsQuerySchema,
  type ActivitySessionsResponse,
  type ActivityTypeSummaryQuery,
  activityTypeSummaryQuerySchema,
  type ActivityTypeSummaryResponse,
  type AddActivityTypeDefinitionBody,
  addActivityTypeDefinitionBodySchema,
  type BaseResponse,
  type ItemValueAliasesQuery,
  itemValueAliasesQuerySchema,
  type ItemValueAliasesResponse,
  type ItemValueIdentityQuery,
  itemValueIdentityQuerySchema,
  type ItemValueIdentityResponse,
  type MergeActivityTypeBody,
  mergeActivityTypeBodySchema,
  type MergeActivityTypeResponse,
  type MergeItemValuesBody,
  mergeItemValuesBodySchema,
  type MergeItemValuesResponse,
  type RenameActivityTypeBody,
  renameActivityTypeBodySchema,
  type RenameActivityTypeResponse,
  type SetItemValueIdentityBody,
  setItemValueIdentityBodySchema,
  strengthScoreHistoryPeriod,
  type StrengthScoreHistoryQuery,
  strengthScoreHistoryQuerySchema,
  type StrengthScoreHistoryResponse,
  type StrengthScoreQuery,
  strengthScoreQuerySchema,
  type StrengthScoreResponse,
  exerciseMuscleGroupSchema,
  type MuscleGroupHistoryQuery,
  muscleGroupHistoryPeriod,
  muscleGroupHistoryQuerySchema,
  type MuscleGroupHistoryResponse,
  type MuscleGroupsQuery,
  muscleGroupsQuerySchema,
  type MuscleGroupsResponse,
  muscleRecoveryHistoryPeriod,
  type MuscleRecoveryHistoryQuery,
  muscleRecoveryHistoryQuerySchema,
  type MuscleRecoveryHistoryResponse,
  type MuscleRecoveryQuery,
  muscleRecoveryQuerySchema,
  type MuscleRecoveryResponse,
  type UnmappedItemValuesQuery,
  unmappedItemValuesQuerySchema,
  type UnmappedItemValuesResponse,
  type UpdateActivityTypeDefinitionBody,
  updateActivityTypeDefinitionBodySchema,
} from '@aurboda/api-spec'

import { getActivityRecords } from '../services/activity-records.ts'
import {
  addActivityTypeDefinition,
  addCatalogFieldsToActivityType,
  deleteActivityTypeDefinition,
  listActivityTypeDefinitions,
  mergeActivityType,
  renameActivityTypeDefinition,
  type RenameActivityTypeErrorCode,
  updateActivityTypeDefinition,
} from '../services/activity-type-definitions.ts'
import { deleteAlias, listAliases, mergeItemValues } from '../services/item-value-aliases.ts'
import {
  clearItemValueIdentity,
  getItemValueIdentity,
  listUnmappedItemValues,
  setItemValueIdentity,
} from '../services/item-value-identities.ts'
import {
  getActivityTypeSummary,
  queryActivityFieldValues,
  queryActivitySessions,
  queryMuscleGroupHistory,
  queryMuscleGroupOverview,
  queryMuscleRecovery,
  queryMuscleRecoveryHistory,
  queryStrengthScore,
  queryStrengthScoreHistory,
  sessionsOptionsFromQuery,
} from '../services/queries/index.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

const RENAME_STATUS: Record<RenameActivityTypeErrorCode, number> = {
  conflict: 409,
  invalid: 400,
  not_found: 404,
}

export const createActivityTypesRouter = (authMiddleware: AnyMiddleware): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, ActivityTypeDefinitionsResponse>(
    '/',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      const definitions = await listActivityTypeDefinitions(user)
      res.json({ data: definitions, success: true })
    },
  )

  router.get<{ name: string }, ActivitySessionsResponse, unknown, ActivitySessionsQuery>(
    '/:name/sessions',
    authMiddleware,
    validateQuery(activitySessionsQuerySchema),
    async (req, res) => {
      const sessions = await queryActivitySessions(
        req.user!,
        req.params.name,
        sessionsOptionsFromQuery(req.query),
      )
      res.json({ data: sessions, success: true })
    },
  )

  router.get<{ name: string }, ActivityRecordsResponse, unknown, ActivityRecordsQuery>(
    '/:name/records',
    authMiddleware,
    validateQuery(activityRecordsQuerySchema),
    async (req, res) => {
      const records = await getActivityRecords(req.user!, req.params.name, req.query)
      res.json({ data: records, success: true })
    },
  )

  router.get<{ name: string }, ActivityTypeSummaryResponse, unknown, ActivityTypeSummaryQuery>(
    '/:name/summary',
    authMiddleware,
    validateQuery(activityTypeSummaryQuerySchema),
    async (req, res) => {
      const summary = await getActivityTypeSummary(req.user!, req.params.name, req.query)
      res.json({ data: summary, success: true })
    },
  )

  router.get<{ name: string }, ActivityFieldValuesResponse, unknown, ActivityFieldValuesQuery>(
    '/:name/field-values',
    authMiddleware,
    validateQuery(activityFieldValuesQuerySchema),
    async (req, res) => {
      const values = await queryActivityFieldValues(req.user!, req.params.name, req.query.field)
      res.json({ data: values, success: true })
    },
  )

  router.post<{ name: string }, MergeItemValuesResponse, MergeItemValuesBody>(
    '/:name/item-values/merge',
    authMiddleware,
    validateBody(mergeItemValuesBodySchema),
    async (req, res) => {
      const result = await mergeItemValues(req.user!, req.params.name, req.body)
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.get<{ name: string }, ItemValueAliasesResponse, unknown, ItemValueAliasesQuery>(
    '/:name/item-values/aliases',
    authMiddleware,
    validateQuery(itemValueAliasesQuerySchema),
    async (req, res) => {
      const result = await listAliases(req.user!, req.params.name, req.query.field)
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.delete<{ name: string; id: string }, BaseResponse>(
    '/:name/item-values/aliases/:id',
    authMiddleware,
    async (req, res) => {
      const result = await deleteAlias(req.user!, req.params.id, req.params.name)
      if (!result.success) return res.status(404).json({ error: result.error, success: false })
      res.json({ success: true })
    },
  )

  router.get<{ name: string }, ItemValueIdentityResponse, unknown, ItemValueIdentityQuery>(
    '/:name/item-values/identity',
    authMiddleware,
    validateQuery(itemValueIdentityQuerySchema),
    async (req, res) => {
      const result = await getItemValueIdentity(req.user!, req.params.name, req.query.field, req.query.value)
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.put<{ name: string }, ItemValueIdentityResponse, SetItemValueIdentityBody>(
    '/:name/item-values/identity',
    authMiddleware,
    validateBody(setItemValueIdentityBodySchema),
    async (req, res) => {
      const result = await setItemValueIdentity(req.user!, req.params.name, req.body)
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.delete<{ name: string }, BaseResponse, unknown, ItemValueIdentityQuery>(
    '/:name/item-values/identity',
    authMiddleware,
    validateQuery(itemValueIdentityQuerySchema),
    async (req, res) => {
      const result = await clearItemValueIdentity(
        req.user!,
        req.params.name,
        req.query.field,
        req.query.value,
      )
      if (!result.success) {
        const status = result.error?.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ success: true })
    },
  )

  router.get<{ name: string }, UnmappedItemValuesResponse, unknown, UnmappedItemValuesQuery>(
    '/:name/item-values/unmapped',
    authMiddleware,
    validateQuery(unmappedItemValuesQuerySchema),
    async (req, res) => {
      const { field, limit, offset } = req.query
      const result = await listUnmappedItemValues(req.user!, req.params.name, field, { limit, offset })
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.get<{ name: string }, MuscleGroupsResponse, unknown, MuscleGroupsQuery>(
    '/:name/muscle-groups',
    authMiddleware,
    validateQuery(muscleGroupsQuerySchema),
    async (req, res) => {
      const result = await queryMuscleGroupOverview(req.user!, req.params.name, req.query.field)
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.get<{ name: string }, MuscleRecoveryResponse, unknown, MuscleRecoveryQuery>(
    '/:name/muscle-groups/recovery',
    authMiddleware,
    validateQuery(muscleRecoveryQuerySchema),
    async (req, res) => {
      const at = req.query.at === undefined ? new Date() : new Date(req.query.at)
      const result = await queryMuscleRecovery(req.user!, req.params.name, req.query.field, at)
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.get<{ name: string }, MuscleRecoveryHistoryResponse, unknown, MuscleRecoveryHistoryQuery>(
    '/:name/muscle-groups/recovery/history',
    authMiddleware,
    validateQuery(muscleRecoveryHistoryQuerySchema),
    async (req, res) => {
      const result = await queryMuscleRecoveryHistory(
        req.user!,
        req.params.name,
        req.query.field,
        muscleRecoveryHistoryPeriod(req.query),
      )
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.get<{ group: string; name: string }, MuscleGroupHistoryResponse, unknown, MuscleGroupHistoryQuery>(
    '/:name/muscle-groups/:group',
    authMiddleware,
    validateQuery(muscleGroupHistoryQuerySchema),
    async (req, res) => {
      const group = exerciseMuscleGroupSchema.safeParse(req.params.group)
      if (!group.success) {
        return res.status(400).json({ error: `Unknown muscle group "${req.params.group}"`, success: false })
      }
      const result = await queryMuscleGroupHistory(
        req.user!,
        req.params.name,
        req.query.field,
        group.data,
        muscleGroupHistoryPeriod(req.query),
      )
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.get<{ name: string }, StrengthScoreResponse, unknown, StrengthScoreQuery>(
    '/:name/strength-score',
    authMiddleware,
    validateQuery(strengthScoreQuerySchema),
    async (req, res) => {
      const at = req.query.at === undefined ? new Date() : new Date(req.query.at)
      const result = await queryStrengthScore(req.user!, req.params.name, req.query.field, at)
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.get<{ name: string }, StrengthScoreHistoryResponse, unknown, StrengthScoreHistoryQuery>(
    '/:name/strength-score/history',
    authMiddleware,
    validateQuery(strengthScoreHistoryQuerySchema),
    async (req, res) => {
      const result = await queryStrengthScoreHistory(
        req.user!,
        req.params.name,
        req.query.field,
        strengthScoreHistoryPeriod(req.query),
      )
      if (!result.success) {
        const status = result.error.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.post<Record<string, never>, ActivityTypeDefinitionResponse, AddActivityTypeDefinitionBody>(
    '/',
    authMiddleware,
    validateBody(addActivityTypeDefinitionBodySchema),
    async (req, res) => {
      const result = await addActivityTypeDefinition(req.user!, req.body)

      if (!result.success) {
        return res.status(400).json({ error: result.error, success: false })
      }

      res.status(201).json({ data: result.data, success: true })
    },
  )

  router.post<Record<string, never>, MergeActivityTypeResponse, MergeActivityTypeBody>(
    '/merge',
    authMiddleware,
    validateBody(mergeActivityTypeBodySchema),
    async (req, res) => {
      const { set_data, source, target } = req.body
      const user = req.user!
      const result = await mergeActivityType(user, source, target, set_data)
      if (!result.success) {
        const status = result.error?.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json(result)
    },
  )

  router.post<{ name: string }, ActivityTypeDefinitionResponse>(
    '/:name/catalog-fields',
    authMiddleware,
    async (req, res) => {
      const result = await addCatalogFieldsToActivityType(req.user!, req.params.name)
      if (!result.success) {
        const status = result.error?.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.post<{ name: string }, RenameActivityTypeResponse, RenameActivityTypeBody>(
    '/:name/rename',
    authMiddleware,
    validateBody(renameActivityTypeBodySchema),
    async (req, res) => {
      const { name } = req.params
      const { new_name } = req.body
      const user = req.user!
      const result = await renameActivityTypeDefinition(user, name, new_name)

      if (!result.success) {
        const status = RENAME_STATUS[result.error_code ?? 'invalid']
        return res.status(status).json({ error: result.error, success: false })
      }

      res.json({
        activities_updated: result.activities_updated,
        data: result.data,
        deduction_rules_updated: result.deduction_rules_updated,
        success: true,
      })
    },
  )

  router.patch<{ name: string }, ActivityTypeDefinitionResponse, UpdateActivityTypeDefinitionBody>(
    '/:name',
    authMiddleware,
    validateBody(updateActivityTypeDefinitionBodySchema),
    async (req, res) => {
      const { name } = req.params
      const user = req.user!
      const result = await updateActivityTypeDefinition(user, name, req.body)

      if (!result.success) {
        const status = result.error?.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }

      res.json({ data: result.data, success: true })
    },
  )

  router.delete<{ name: string }, ActivityTypeDefinitionResponse>(
    '/:name',
    authMiddleware,
    async (req, res) => {
      const { name } = req.params
      const user = req.user!
      const result = await deleteActivityTypeDefinition(user, name)

      if (!result.success) {
        const status = result.error?.includes('not found') ? 404 : 400
        return res.status(status).json({ error: result.error, success: false })
      }

      res.json({ success: true })
    },
  )

  return router
}
