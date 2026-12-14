import {
  type ActivityImpactQuery,
  activityImpactQuerySchema,
  type ActivityImpactResponse,
  type BaselineQuery,
  baselineQuerySchema,
  type BaselineResponse,
  type ContinuousCorrelationBody,
  continuousCorrelationBodySchema,
  type ContinuousCorrelationResponse,
  type CorrelationSelectorsResponse,
  type EventProbabilityBody,
  eventProbabilityBodySchema,
  type EventProbabilityResponse,
  type GenericCorrelationBody,
  genericCorrelationBodySchema,
  type GenericCorrelationResponse,
  type HrvActivitiesQuery,
  hrvActivitiesQuerySchema,
  type HrvActivitiesResponse,
  impactDurationBucketsError,
  impactExtraMetricsError,
  impactFieldGroupsError,
  type ImpactMetricsQuery,
  impactMetricsQuerySchema,
  type ImpactMetricsResponse,
  impactBreakdownError,
  impactTimeBucketsError,
  parseImpactBucketLimits,
  parseImpactFieldGroups,
  parseImpactFilters,
  parseImpactMetricsParam,
  type UnknownPeopleError,
} from '@aurboda/api-spec'

import type { SyncProvider } from '../services/queries/index.ts'

import { refusalBody } from '../services/activity-people.ts'
import {
  continuousSelectorsError,
  genericTriggersError,
  getActivityImpact,
  getBaseline,
  getContinuousCorrelation,
  getCorrelationSelectors,
  getEventProbability,
  getGenericCorrelation,
  getHrvActivitiesCorrelation,
  getImpactMetrics,
  parseImpactPeriod,
} from '../services/correlations/index.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateBody, validateQuery } from '../validation.ts'

export const createCorrelationsRouter = (
  authMiddleware: AnyMiddleware,
  syncProvider?: SyncProvider,
): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, BaselineResponse, unknown, BaselineQuery>(
    '/baseline',
    authMiddleware,
    validateQuery(baselineQuerySchema),
    async (req, res) => {
      const { include_flagged, reference_date } = req.query
      const user = req.user!

      const referenceDate = reference_date ? new Date(reference_date) : undefined
      const baseline = await getBaseline(user, referenceDate, { excludeFlagged: !include_flagged })
      res.json({ data: baseline, success: true })
    },
  )

  router.get<Record<string, never>, HrvActivitiesResponse, unknown, HrvActivitiesQuery>(
    '/hrv-activities',
    authMiddleware,
    validateQuery(hrvActivitiesQuerySchema),
    async (req, res) => {
      const { period_days, context_metric, include_flagged, metrics, window_minutes } = req.query
      const user = req.user!

      const extraMetrics = parseImpactMetricsParam(metrics)
      const metricsError = impactExtraMetricsError(extraMetrics)
      if (metricsError) return res.status(400).json({ error: metricsError, success: false })
      const periodDays = period_days ? parseInt(period_days, 10) : 30
      const windowMinutes = window_minutes ? parseInt(window_minutes, 10) : 30
      const correlations = await getHrvActivitiesCorrelation(
        user,
        periodDays,
        syncProvider,
        context_metric,
        windowMinutes,
        extraMetrics,
        { excludeFlagged: !include_flagged },
      )
      res.json({ data: correlations, success: true })
    },
  )

  router.get<{ activity: string }, ActivityImpactResponse, unknown, ActivityImpactQuery>(
    '/activity-impact/:activity',
    authMiddleware,
    validateQuery(activityImpactQuerySchema),
    async (req, res) => {
      const { activity } = req.params
      const {
        activity_type,
        breakdown,
        control,
        duration_buckets,
        end,
        field_groups,
        filters,
        include_dimensions,
        include_flagged,
        match,
        metrics,
        period_days,
        start,
        time_buckets,
        tz,
        window_minutes,
      } = req.query
      const user = req.user!

      const period = parseImpactPeriod(start, end)
      if (!period.ok) return res.status(400).json({ error: period.error, success: false })
      const extraMetrics = parseImpactMetricsParam(metrics)
      const metricsError = impactExtraMetricsError(extraMetrics)
      if (metricsError) return res.status(400).json({ error: metricsError, success: false })
      const durationBuckets = parseImpactBucketLimits(duration_buckets)
      const durationError = durationBuckets && impactDurationBucketsError(durationBuckets)
      if (durationError) return res.status(400).json({ error: durationError, success: false })
      const timeBuckets = parseImpactBucketLimits(time_buckets)
      const timeError = timeBuckets && impactTimeBucketsError(timeBuckets)
      if (timeError) return res.status(400).json({ error: timeError, success: false })
      const breakdownError = impactBreakdownError(activity_type, breakdown)
      if (breakdownError) return res.status(400).json({ error: breakdownError, success: false })
      const fieldGroups = parseImpactFieldGroups(field_groups)
      const fieldGroupsError = impactFieldGroupsError(fieldGroups, breakdown)
      if (fieldGroupsError) return res.status(400).json({ error: fieldGroupsError, success: false })
      const parsedFilters = parseImpactFilters(filters)
      if (!parsedFilters) return res.status(400).json({ error: 'Malformed filters', success: false })
      const periodDays = period_days ? parseInt(period_days, 10) : 90
      const windowMinutes = window_minutes ? parseInt(window_minutes, 10) : 30

      const impact = await getActivityImpact(
        user,
        activity,
        activity_type,
        windowMinutes,
        periodDays,
        syncProvider,
        period.until,
        period.since,
        match,
        extraMetrics,
        {
          breakdown,
          control,
          durationBuckets: durationBuckets ?? undefined,
          fieldGroups: fieldGroups ?? undefined,
          filters: parsedFilters,
          includeDimensions: include_dimensions,
          timeBuckets: timeBuckets ?? undefined,
          tz,
        },
        { excludeFlagged: !include_flagged },
      )
      res.json({ data: impact, success: true })
    },
  )

  router.get<Record<string, never>, ImpactMetricsResponse, unknown, ImpactMetricsQuery>(
    '/impact-metrics',
    authMiddleware,
    validateQuery(impactMetricsQuerySchema),
    async (req, res) => {
      const { period_days } = req.query
      const periodDays = period_days ? parseInt(period_days, 10) : 30
      const metrics = await getImpactMetrics(req.user!, periodDays)
      res.json({ data: { metrics }, success: true })
    },
  )

  router.post<Record<string, never>, EventProbabilityResponse, EventProbabilityBody>(
    '/event-probability',
    authMiddleware,
    validateBody(eventProbabilityBodySchema),
    async (req, res) => {
      const { trigger_type, trigger_value, outcome_pattern, lag_windows, period_days } = req.body
      const user = req.user!

      const probability = await getEventProbability(
        user,
        { type: trigger_type, value: trigger_value },
        { pattern: outcome_pattern, type: 'tag' },
        lag_windows ?? ['12h', '24h', '36h', '48h'],
        period_days ?? 365,
        syncProvider,
      )
      res.json({ data: probability, success: true })
    },
  )

  router.post<Record<string, never>, GenericCorrelationResponse | UnknownPeopleError, GenericCorrelationBody>(
    '/generic',
    authMiddleware,
    validateBody(genericCorrelationBodySchema),
    async (req, res) => {
      const {
        triggers,
        outcome,
        lag_windows,
        period_days,
        period_start,
        period_end,
        denominator,
        include_flagged,
      } = req.body
      const user = req.user!
      const triggersError = await genericTriggersError(user, triggers, outcome)
      if (triggersError) return res.status(400).json(refusalBody(triggersError))

      const result = await getGenericCorrelation(
        user,
        triggers,
        outcome,
        lag_windows ?? ['24h', '48h', '7d'],
        period_days ?? 90,
        syncProvider,
        { denominator, excludeFlagged: !include_flagged, periodEnd: period_end, periodStart: period_start },
      )
      res.json({ data: result, success: true })
    },
  )

  router.post<
    Record<string, never>,
    ContinuousCorrelationResponse | UnknownPeopleError,
    ContinuousCorrelationBody
  >('/continuous', authMiddleware, validateBody(continuousCorrelationBodySchema), async (req, res) => {
    const {
      trigger,
      outcome,
      include_flagged,
      lag_days,
      period_days,
      period_start,
      period_end,
      nutrition_completeness,
    } = req.body
    const user = req.user!
    const selectorsError = await continuousSelectorsError(user, [trigger, outcome])
    if (selectorsError) return res.status(400).json(selectorsError)

    const result = await getContinuousCorrelation(
      user,
      {
        excludeFlagged: !include_flagged,
        lagDays: lag_days,
        nutritionCompleteness: nutrition_completeness,
        outcome,
        periodDays: period_days,
        periodEnd: period_end,
        periodStart: period_start,
        trigger,
      },
      syncProvider,
    )
    res.json({ data: result, success: true })
  })

  router.get<Record<string, never>, CorrelationSelectorsResponse>(
    '/selectors',
    authMiddleware,
    async (req, res) => {
      const data = await getCorrelationSelectors(req.user!)
      res.json({ data, success: true })
    },
  )

  return router
}
