import {
  dateOnlySchema,
  metricsBucketAlignmentNote,
  type MetricType,
  queryMetricsToolSchema,
  sleepDebtQuerySchema,
  timeRangeQuerySchema,
  timeWeightedAveragesNote,
  tzSchema,
  validMetrics,
} from '@aurboda/api-spec'
import { z } from 'zod'

import { getLatestSleep } from '../services/latest-sleep.ts'
import { getCustomMetrics } from '../services/mutations.ts'
import {
  getDailySummary,
  getPeriodSummary,
  queryMetrics,
  queryMetricsBucketed,
} from '../services/queries/index.ts'
import { getSleepDebt } from '../services/sleep-debt.ts'
import { registerActivityQueryTools } from './activity-query-tools.ts'
import {
  errorResponse,
  jsonResponse,
  type McpServer,
  parameterError,
  type SyncProvider,
  tzJsonResponse,
} from './helpers.ts'
import { registerMediaTools } from './media-tools.ts'
import { registerPlaceTools } from './place-tools.ts'
import { registerScreenTimeTools } from './screen-time-tools.ts'

export const registerQueryTools = (
  server: McpServer,
  user: string,
  isReadOnly: (user: string) => Promise<boolean>,
  sync?: SyncProvider,
) => {
  registerActivityQueryTools(server, user, sync)
  registerScreenTimeTools(server, user, sync)
  registerMediaTools(server, user)
  registerPlaceTools(server, user, isReadOnly)

  server.tool(
    'query_metrics',
    `Query health metrics for a time range: every single sample of one metric, or statistics per time bucket of several.
- Without bucket: the time series of one metric (needed), with timestamps and values. To page through single measurements without knowing when they are, use list_measurements.
- With bucket: buckets with min/max/avg/count for each metric, and a 'sum' for cumulative metrics (steps, calories, etc.). Much more efficient for analysis: ~96 buckets for a day (15m intervals) instead of 30,000+ individual samples. metrics (or metric for just one) says which; with neither it returns ALL metrics with data in the time range, and exclude skips some of them. For buckets wider than 5 minutes: ${timeWeightedAveragesNote}

Bucket size format: {number}{unit} where unit is s (seconds), m (minutes), h (hours), d (days), w (weeks), M (months).
Examples: 10s, 5m, 1h, 1d, 1M

tz with bucket: ${metricsBucketAlignmentNote}

Use cases of buckets:
- Daily timeline analysis: "Show me HR/HRV patterns across the day"
- Sleep quality analysis: "How did my HRV change during sleep?"
- Exercise response: "Compare pre/during/post exercise HR"
- Multi-day trends: "What's my average resting HR this week?" (use 1d bucket)
- All metrics overview: omit metrics to get everything`,
    { ...queryMetricsToolSchema.shape, tz: tzSchema },
    async ({ bucket, end, start, tz, ...given }) => {
      const { exclude, exclude_flagged, metric, metrics } = given
      if (bucket === undefined) {
        const problem = parameterError('A query without bucket', given, { needs: ['metric'] })
        if (problem) return errorResponse(problem)
        const customMetrics = await getCustomMetrics(user)
        const result = await queryMetrics(user, metric!, new Date(start), new Date(end), customMetrics)
        return tzJsonResponse(result, tz)
      }
      if (metric !== undefined && metrics !== undefined) {
        return errorResponse('Give metric or metrics, not both.')
      }
      const result = await queryMetricsBucketed(
        user,
        (metric === undefined ? metrics : [metric]) as MetricType[] | undefined,
        new Date(start),
        new Date(end),
        bucket,
        { customMetrics: await getCustomMetrics(user), exclude, excludeFlagged: exclude_flagged, tz },
      )
      return tzJsonResponse(result, tz)
    },
  )

  server.tool(
    'get_daily_summary',
    'Get a comprehensive daily timeline of health data. Returns a unified chronological `activities` array combining exercises, meditations, screen time categories, and all other activities — each with optional stress_zone_secs and hr_zone_secs. Screen time entries have a category_path (e.g., ["Work & Dev", "Software Dev"]).\n\nAlso includes: heart_rate stats (avg time-weighted per 5-minute bin), steps, sleep_sessions (with stages, location, date attribution), meals (with macros), productivity summary (with category breakdown), places, Oura scores, and day-level stress_zones.\n\nDesigned for AI correlation analysis — overlay activities with stress/HR data to find patterns.',
    {
      date: dateOnlySchema.describe('Date in YYYY-MM-DD format (e.g., 2024-01-15)'),
      tz: tzSchema,
    },
    async ({ date, tz }) => {
      const dateMatch = date.match(/^(\d{4})-(\d{2})-(\d{2})$/)
      if (!dateMatch) {
        return errorResponse('Invalid date format. Use YYYY-MM-DD format.')
      }

      const dateObj = new Date(date)
      if (isNaN(dateObj.getTime())) {
        return errorResponse('Invalid date.')
      }

      const summary = await getDailySummary(user, dateObj, sync, tz)
      return tzJsonResponse(summary, tz)
    },
  )

  server.tool(
    'get_latest_sleep',
    'How did I sleep last night? Returns the most recent sleep that ended within the last 36 hours: bedtime and wake-up, time in bed, total sleep, sleep score, the stage timeline (1 Awake, 2 Sleeping, 3 Out of bed, 4 Light, 5 Deep, 6 REM) and minutes per stage, resting heart rate and overnight HRV with their 30-day baselines, and Body Battery at bedtime and wake-up. Data is null when no sleep was recorded.',
    { tz: tzSchema },
    async ({ tz }) => {
      const data = await getLatestSleep(user)
      return tzJsonResponse({ data, success: true }, tz)
    },
  )

  server.tool(
    'get_sleep_debt',
    'How much sleep do I owe? Sleep debt per night against the sleep need set in user settings (sleep_need_minutes, default 480). Each night debt = max(0, debt × 0.85 + need − slept): slept is the total sleep of the nights ending on that date plus half of each nap over 20 minutes; a date with no night recorded only decays the debt. Returns the debt and severity (none, mild, moderate, severe by the ratio of debt to need) after the last date, and one entry per date. Defaults to the two weeks up to today.',
    { ...sleepDebtQuerySchema.shape },
    async (params) => {
      const result = await getSleepDebt(user, params)
      if ('error' in result) return errorResponse(result.error)
      return jsonResponse({ data: result, success: true })
    },
  )

  server.tool(
    'query_period_summary',
    `Get aggregated statistics for a time period. Returns min/max/avg/stddev for each metric, trend compared to previous period, and data completeness. ${timeWeightedAveragesNote}`,
    {
      ...timeRangeQuerySchema.shape,
      metrics: z.array(z.string()).describe(`Metrics to include. Valid metrics: ${validMetrics.join(', ')}`),
      tz: tzSchema,
    },
    async ({ end, metrics, start, tz }) => {
      const summary = await getPeriodSummary(user, metrics as string[], new Date(start), new Date(end))
      return tzJsonResponse(summary, tz)
    },
  )
}
