import {
  journalChartError,
  journalChartFiltersOf,
  type TrendQuery,
  trendQuerySchema,
  type TrendResponse,
} from '@aurboda/api-spec'

import { getCustomMetrics } from '../services/mutations.ts'
import { getUserTimezone } from '../services/settings.ts'
import { getTrend } from '../services/trends.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from '../typed-router.ts'
import { validateQuery } from '../validation.ts'

export const createTrendsRouter = (authMiddleware: AnyMiddleware): TypedRouter => {
  const router = typedRouter()

  router.get<Record<string, never>, TrendResponse, unknown, TrendQuery>(
    '/',
    authMiddleware,
    validateQuery(trendQuerySchema),
    async (req, res) => {
      const {
        activity_type_id,
        aggregation,
        breakdown_fields: breakdownFieldsStr,
        display_period,
        filter_field,
        filter_value,
        half_life_days,
        include_flagged,
        lookback_days,
        measure,
        missing_days,
        pattern,
        source_type,
        tag_definition_id,
        tz,
      } = req.query
      const breakdown_fields = breakdownFieldsStr
        ? breakdownFieldsStr
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
        : undefined
      const user = req.user!

      if (source_type !== 'journal' && !pattern && !activity_type_id && !tag_definition_id) {
        return res
          .status(400)
          .json({ error: 'Either pattern or activity_type_id is required', success: false })
      }
      const journalError = journalChartError({ ...req.query, breakdown_fields })
      if (journalError) return res.status(400).json({ error: journalError, success: false })

      const halfLifeDays = half_life_days ? parseInt(half_life_days, 10) : undefined
      const lookbackDays = lookback_days ? parseInt(lookback_days, 10) : undefined

      const customMetrics = await getCustomMetrics(user)

      const result = await getTrend(user, {
        activity_type_id,
        aggregation,
        breakdown_fields,
        custom_metrics: customMetrics,
        display_period,
        exclude_flagged: !include_flagged,
        filter_field,
        filter_value,
        half_life_days: halfLifeDays,
        lookback_days: lookbackDays,
        measure,
        missing_days,
        pattern: pattern ?? '',
        source_type,
        tag_definition_id,
        tz: tz ?? (await getUserTimezone(user)),
        ...journalChartFiltersOf(req.query),
      })
      res.json({ data: result, success: true })
    },
  )

  return router
}
