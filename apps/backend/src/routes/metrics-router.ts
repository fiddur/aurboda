import {
  type AddCustomMetricBody,
  addCustomMetricBodySchema,
  type AddMetricBody,
  addMetricBodySchema,
  type AddMetricResponse,
  type BulkMetricsBody,
  bulkMetricsBodySchema,
  type BulkMetricsResponse,
  type CustomMetricResponse,
  type CustomMetricsListResponse,
  type DailySummaryQuery,
  dailySummaryQuerySchema,
  type DailySummaryResponse,
  type DeleteMetricDataResponse,
  type DeleteMetricQuery,
  deleteMetricQuerySchema,
  type DeleteMetricResponse,
  type LatestMetricResponse,
  type LatestSleepResponse,
  type MeasurementKeyQuery,
  measurementKeyQuerySchema,
  type MeasurementsQuery,
  measurementsQuerySchema,
  type MeasurementsResponse,
  type MergeCustomMetricBody,
  mergeCustomMetricBodySchema,
  type MergeCustomMetricResponse,
  type MetricListResponse,
  type PeriodSummaryQuery,
  periodSummaryQuerySchema,
  type PeriodSummaryResponse,
  type QueryMetricsBucketedQuery,
  queryMetricsBucketedQuerySchema,
  type QueryMetricsBucketedResponse,
  type QueryMetricsQuery,
  queryMetricsQuerySchema,
  type QueryMetricsResponse,
  type RecalculateCaloriesBody,
  recalculateCaloriesBodySchema,
  type RecalculateCaloriesResponse,
  type SleepDebtQuery,
  sleepDebtQuerySchema,
  type SleepDebtResponse,
  type UpdateCustomMetricBody,
  updateCustomMetricBodySchema,
  type UpdateMeasurementBody,
  updateMeasurementBodySchema,
  type UpdateMeasurementResponse,
} from '@aurboda/api-spec'

import type { MetricType } from '../schema.ts'

import { auditError, auditInfo } from '../services/audit-log.ts'
import { computeAndStoreCalories, computeAndStoreCaloriesAll } from '../services/calorie-computation.ts'
import { mergeCustomMetricService } from '../services/custom-metrics.ts'
import { getLatestSleep } from '../services/latest-sleep.ts'
import { listMeasurements, type MeasurementErrorCode, updateMeasurement } from '../services/measurements.ts'
import { listMetrics } from '../services/metric-list.ts'
import {
  addCustomMetric,
  addMetric,
  bulkAddMetrics,
  deleteCustomMetric,
  deleteMetric,
  deleteMetricData,
  getCustomMetrics,
  updateCustomMetric,
} from '../services/mutations.ts'
import {
  getDailySummary,
  getPeriodSummary,
  queryMetrics,
  queryMetricsBucketed,
  type SyncProvider,
} from '../services/queries/index.ts'
import { getLatestMetric } from '../services/reports.ts'
import { getUserTimezone } from '../services/settings.ts'
import { getSleepDebt } from '../services/sleep-debt.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

const MEASUREMENT_ERROR_STATUS: Record<MeasurementErrorCode, number> = {
  conflict: 409,
  invalid: 400,
  not_found: 404,
}

export const createMetricsRouter = (
  authMiddleware: AnyMiddleware,
  syncProvider?: SyncProvider,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, MetricListResponse>('/metrics', authMiddleware, async (req, res) => {
    res.json({ data: await listMetrics(req.user!), success: true })
  })

  // Must come before /metrics/:metric to avoid parameter capture
  router.get<Record<string, never>, QueryMetricsBucketedResponse, unknown, QueryMetricsBucketedQuery>(
    '/metrics/bucketed',
    authMiddleware,
    validateQuery(queryMetricsBucketedQuerySchema),
    async (req, res) => {
      const {
        start,
        end,
        bucket,
        metrics: metricsParam,
        exclude: excludeParam,
        exclude_flagged,
        tz,
      } = req.query
      const user = req.user!

      const customMetrics = await getCustomMetrics(user)

      const metrics = metricsParam ? metricsParam.split(',') : undefined
      const exclude = excludeParam ? excludeParam.split(',') : undefined

      const result = await queryMetricsBucketed(
        user,
        metrics as MetricType[] | undefined,
        new Date(start),
        new Date(end),
        bucket,
        { customMetrics, exclude, excludeFlagged: exclude_flagged, tz },
      )
      res.json({ ...result, success: true })
    },
  )

  router.get<Record<string, never>, CustomMetricsListResponse>(
    '/metrics/custom',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      const metrics = await getCustomMetrics(user)
      res.json({ data: metrics, success: true })
    },
  )

  router.post<Record<string, never>, CustomMetricResponse, AddCustomMetricBody>(
    '/metrics/custom',
    authMiddleware,
    validateBody(addCustomMetricBodySchema),
    async (req, res) => {
      const user = req.user!
      const result = await addCustomMetric(user, req.body)
      if (!result.success) {
        return res.status(400).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  router.delete<{ name: string }, CustomMetricResponse>(
    '/metrics/custom/:name',
    authMiddleware,
    async (req, res) => {
      const { name } = req.params
      const user = req.user!
      const result = await deleteCustomMetric(user, name)
      if (!result.deleted) {
        return res.status(404).json({ error: `Custom metric "${name}" not found`, success: false })
      }
      res.json({ success: true })
    },
  )

  router.post<Record<string, never>, MergeCustomMetricResponse, MergeCustomMetricBody>(
    '/metrics/custom/merge',
    authMiddleware,
    validateBody(mergeCustomMetricBodySchema),
    async (req, res) => {
      const { source, target } = req.body
      const user = req.user!
      const result = await mergeCustomMetricService(user, source, target)
      if (!result.success) {
        return res.status(400).json({ error: result.error, success: false })
      }
      res.json(result)
    },
  )

  router.patch<{ name: string }, CustomMetricResponse, UpdateCustomMetricBody>(
    '/metrics/custom/:name',
    authMiddleware,
    validateBody(updateCustomMetricBodySchema),
    async (req, res) => {
      const { name } = req.params
      const user = req.user!
      const { max_value, min_value, ...rest } = req.body
      const result = await updateCustomMetric(user, name, {
        ...rest,
        ...(max_value !== undefined ? { maxValue: max_value } : {}),
        ...(min_value !== undefined ? { minValue: min_value } : {}),
      })
      if (!result.success) {
        return res.status(404).json({ error: result.error, success: false })
      }
      res.json({ data: result.data, success: true })
    },
  )

  // With start/end: synchronous range recompute. Without: async full recompute.
  router.post<Record<string, never>, RecalculateCaloriesResponse, RecalculateCaloriesBody>(
    '/metrics/recalculate-calories',
    authMiddleware,
    validateBody(recalculateCaloriesBodySchema),
    async (req, res) => {
      const { start, end } = req.body
      const user = req.user!

      if (!start || !end) {
        // Full recompute runs async — fire and forget
        computeAndStoreCaloriesAll(user).then(
          (result) =>
            auditInfo(user, 'data', `Async calorie recompute done: ${result.points_stored} points`, {
              days: result.days_processed,
            }),
          (error) => auditError(user, 'data', 'Async calorie recompute failed', { error: String(error) }),
        )
        return res.json({
          points_computed: 0,
          points_stored: 0,
          skipped_reason: 'full recomputation started in background',
          success: true,
        })
      }

      const result = await computeAndStoreCalories(user, new Date(start), new Date(end))
      res.json({ ...result, success: true })
    },
  )

  router.post<Record<string, never>, BulkMetricsResponse, BulkMetricsBody>(
    '/metrics/bulk',
    authMiddleware,
    validateBody(bulkMetricsBodySchema),
    async (req, res) => {
      const { data, source } = req.body
      const user = req.user!

      const items = data.map((item) => ({
        metric: item.metric,
        source: item.source,
        time: new Date(item.time),
        unit: item.unit,
        value: item.value,
      }))

      const result = await bulkAddMetrics(user, items, source)
      res.json(result)
    },
  )

  router.get<{ metric: string }, LatestMetricResponse>(
    '/metrics/latest/:metric',
    authMiddleware,
    async (req, res) => {
      const { metric } = req.params
      const user = req.user!

      const result = await getLatestMetric(user, metric)

      if (!result.success) {
        return res.status(404).json({ error: result.error, success: false })
      }

      res.json({ ...result, success: true })
    },
  )

  router.delete<{ metric: string }, DeleteMetricDataResponse>(
    '/metrics/:metric/data',
    authMiddleware,
    async (req, res) => {
      const result = await deleteMetricData(req.user!, req.params.metric)
      if (result.error) return res.status(400).json({ error: result.error, success: false })
      res.json({ deleted_count: result.deleted_count, metric: result.metric, success: true })
    },
  )

  router.delete<{ metric: string }, DeleteMetricResponse, unknown, DeleteMetricQuery>(
    '/metrics/:metric',
    authMiddleware,
    validateQuery(deleteMetricQuerySchema),
    async (req, res) => {
      const { metric } = req.params
      const { time, source } = req.query
      const user = req.user!
      const result = await deleteMetric(user, metric, new Date(time), source)
      if (result.error) return res.status(400).json({ deleted: false, error: result.error, success: false })
      if (!result.deleted) {
        return res.status(404).json({ deleted: false, error: 'Measurement not found', success: false })
      }
      res.json({ ...result, success: true })
    },
  )

  router.patch<{ metric: string }, UpdateMeasurementResponse, UpdateMeasurementBody, MeasurementKeyQuery>(
    '/metrics/:metric',
    authMiddleware,
    validateQuery(measurementKeyQuerySchema),
    validateBody(updateMeasurementBodySchema),
    async (req, res) => {
      const { source, time } = req.query
      const result = await updateMeasurement(
        req.user!,
        req.params.metric,
        { source, time: new Date(time) },
        req.body,
      )
      if (!result.ok) {
        return res
          .status(MEASUREMENT_ERROR_STATUS[result.error_code])
          .json({ error: result.error, success: false })
      }
      res.json({ ...result.value, success: true })
    },
  )

  router.get<{ metric: string }, MeasurementsResponse, unknown, MeasurementsQuery>(
    '/metrics/:metric/measurements',
    authMiddleware,
    validateQuery(measurementsQuerySchema),
    async (req, res) => {
      const result = await listMeasurements(req.user!, req.params.metric, req.query)
      if (!result.ok) {
        return res
          .status(MEASUREMENT_ERROR_STATUS[result.error_code])
          .json({ error: result.error, success: false })
      }
      res.json({ data: result.value, success: true })
    },
  )

  router.get<{ metric: string }, QueryMetricsResponse, unknown, QueryMetricsQuery>(
    '/metrics/:metric',
    authMiddleware,
    validateQuery(queryMetricsQuerySchema),
    async (req, res) => {
      const { metric } = req.params
      const { start, end } = req.query
      const user = req.user!

      const customMetrics = await getCustomMetrics(user)

      const result = await queryMetrics(user, metric, new Date(start), new Date(end), customMetrics)
      res.json({ ...result, success: true })
    },
  )

  router.post<Record<string, never>, AddMetricResponse, AddMetricBody>(
    '/metrics',
    authMiddleware,
    validateBody(addMetricBodySchema),
    async (req, res) => {
      const { metric, value, time, unit } = req.body
      const user = req.user!

      const measurementTime = time ? new Date(time) : new Date()

      const result = await addMetric(user, { metric, time: measurementTime, unit, value })
      if (!result.success) return res.status(400).json(result)
      res.json(result)
    },
  )

  router.get<Record<string, never>, DailySummaryResponse, unknown, DailySummaryQuery>(
    '/daily-summary',
    authMiddleware,
    validateQuery(dailySummaryQuerySchema),
    async (req, res) => {
      const { date } = req.query
      const user = req.user!
      const tz = req.query.tz ?? (await getUserTimezone(user))

      const summary = await getDailySummary(user, new Date(date), syncProvider, tz)
      res.json({ data: summary, success: true })
    },
  )

  router.get<Record<string, never>, LatestSleepResponse>(
    '/latest-sleep',
    authMiddleware,
    async (req, res) => {
      const data = await getLatestSleep(req.user!)
      res.json({ data, success: true })
    },
  )

  router.get<Record<string, never>, SleepDebtResponse, unknown, SleepDebtQuery>(
    '/sleep-debt',
    authMiddleware,
    validateQuery(sleepDebtQuerySchema),
    async (req, res) => {
      const result = await getSleepDebt(req.user!, req.query)
      if ('error' in result) return res.status(400).json({ error: result.error, success: false })
      res.json({ data: result, success: true })
    },
  )

  router.get<Record<string, never>, PeriodSummaryResponse, unknown, PeriodSummaryQuery>(
    '/period-summary',
    authMiddleware,
    validateQuery(periodSummaryQuerySchema),
    async (req, res) => {
      const { start, end, metrics: metricsParam } = req.query
      const user = req.user!

      const metrics = metricsParam.split(',')

      const summary = await getPeriodSummary(user, metrics, new Date(start), new Date(end))
      res.json({ ...summary, success: true })
    },
  )

  return router
}
