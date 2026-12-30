/**
 * Trend schemas for time-weighted averages of activity types and metrics.
 *
 * Uses Exponential Moving Average (EMA) with configurable half-life to give
 * more weight to recent data while still smoothing over a configurable period.
 */

import { z } from 'zod'

import { activityMeasureSchema } from './activity-measures.ts'
import { chartLookbackAllTimeNote, PEOPLE_BREAKDOWN_NOTE } from './chart-data.ts'
import { baseResponseSchema, dataFieldPathSchema, timeWeightedAveragesNote } from './common.ts'
import { flaggedExclusionSchema, includeFlaggedBodySchema, includeFlaggedSchema } from './flagged-windows.ts'
import { JOURNAL_BREAKDOWN_NOTE, journalChartFilterShape } from './journal-chart.ts'
import { ianaTimezoneSchema } from './timezone.ts'

export const trendSourceTypeSchema = z
  .enum(['tag', 'metric', 'productivity_category', 'activity_type', 'journal'])
  .meta({
    description:
      "Type of data source for trend calculation. 'tag' is a deprecated alias for 'activity_type'. 'journal' trends journal entries per period (count) or words written per period (sum) and takes no pattern; the journal_* parameters filter it.",
    example: 'activity_type',
    id: 'TrendSourceType',
  })

export type TrendSourceType = z.infer<typeof trendSourceTypeSchema>

export const trendDisplayPeriodSchema = z.enum(['daily', 'weekly', 'monthly']).meta({
  description: 'Period for displaying trend value',
  example: 'monthly',
  id: 'TrendDisplayPeriod',
})

export type TrendDisplayPeriod = z.infer<typeof trendDisplayPeriodSchema>

/**
 * Multipliers for converting daily rate to display period.
 */
export const displayPeriodMultipliers: Record<TrendDisplayPeriod, number> = {
  daily: 1,
  monthly: 30,
  weekly: 7,
}

export const trendMissingDaysSchema = z.enum(['zero', 'skip']).meta({
  description:
    "How a metric trend treats days without samples. 'zero' counts them as 0 (amounts: a dose, steps); 'skip' leaves them out (levels: weight, HR). Defaults to 'zero' for sum-kind metrics and 'skip' for avg-kind ones. Metric source only.",
  example: 'zero',
  id: 'TrendMissingDays',
})

export type TrendMissingDays = z.infer<typeof trendMissingDaysSchema>

const trendTzSchema = ianaTimezoneSchema.optional().meta({
  description:
    'IANA timezone whose calendar days the trend is computed over (e.g. "Europe/Stockholm"). Defaults to the user\'s device timezone, UTC when unset.',
  example: 'Europe/Stockholm',
})

export const halfLifePresets = {
  /** 7 days - responds to changes within a week */
  quick: 7,
  /** 15 days - balanced, good default */
  responsive: 15,
  /** 30 days - smooths out short-term variation */
  stable: 30,
} as const

/** Default half-life (days) of a list-item measure's decaying-best trend. */
export const measureTrendHalfLifeDays = 120

/**
 * A trend of a list-item measure (activity_type source only): the decaying best. Each session's
 * measure lifts a running best that decays with the half-life between sessions, so one weak
 * session never pulls it down. display_period and aggregation do not apply.
 */
export const trendMeasureShape = {
  filter_field: dataFieldPathSchema
    .optional()
    .meta({ description: 'With measure: item path whose items are measured (sets.exercise)' }),
  filter_value: z.string().optional().meta({ description: 'With filter_field: the item value to keep' }),
  measure: activityMeasureSchema.optional().meta({
    description:
      'For activity_type sources: trend the decaying best of this list-item measure instead of a rate',
  }),
}

const TREND_INCLUDE_FLAGGED =
  'Metric trends: keep the samples inside activities flagged exclude_from_baseline, which are left out by default (a day left without samples is then skipped, not counted as zero). Trends of the heart-rate zones always keep them'

/** Ten years: a measure's trend is worked out over three half-lives of days, and a trend that slow stands still. */
export const MAX_HALF_LIFE_DAYS = 3650

export const halfLifeDaysSchema = z.number().int().positive().max(MAX_HALF_LIFE_DAYS)

export const getTrendQuerySchema = z
  .object({
    aggregation: z
      .enum(['count', 'sum', 'mean'])
      .optional()
      .meta({
        description: `Aggregation method. count: occurrences / samples per period (entries for the journal); sum: total (hours for activity types, words for the journal); mean: average (metrics). Defaults to count for activity types and the journal, mean for metrics. ${timeWeightedAveragesNote}`,
      }),
    display_period: trendDisplayPeriodSchema
      .default('monthly')
      .meta({ description: 'Period to normalize the rate to (daily, weekly, monthly)' }),
    half_life_days: halfLifeDaysSchema.default(15).meta({
      description:
        'Half-life in days. EMA: 7 (quick), 15 (responsive), 30 (stable); a measure trend decays slower, and the UI uses 120 for one',
    }),
    lookback_days: z
      .number()
      .nonnegative()
      .default(90)
      .meta({ description: `How many days of historical data to include; ${chartLookbackAllTimeNote}` }),
    pattern: z.string().optional().meta({
      description:
        "For activity types: regex pattern to match. For metrics: metric name. Required unless source_type is 'journal'.",
    }),
    source_type: trendSourceTypeSchema,
    activity_type_id: z
      .string()
      .uuid()
      .optional()
      .meta({ description: 'Activity type definition ID (alternative to pattern for activity type trends)' }),
    /** @deprecated Use activity_type_id instead */
    tag_definition_id: z
      .string()
      .uuid()
      .optional()
      .meta({ description: 'Deprecated: use activity_type_id instead' }),
    breakdown_fields: z
      .array(z.string())
      .optional()
      .meta({
        description: `Data fields to break down by (for activity_type source). Produces per-series EMA histories. ${PEOPLE_BREAKDOWN_NOTE} ${JOURNAL_BREAKDOWN_NOTE}`,
      }),
    include_flagged: includeFlaggedBodySchema.meta({ description: TREND_INCLUDE_FLAGGED }),
    missing_days: trendMissingDaysSchema.optional(),
    tz: trendTzSchema,
    ...trendMeasureShape,
    ...journalChartFilterShape,
  })
  .meta({ id: 'GetTrendQuery' })

export type GetTrendQuery = z.infer<typeof getTrendQuerySchema>

export const trendHistoryPointSchema = z
  .object({
    date: z.string().meta({ description: 'Date in YYYY-MM-DD format' }),
    value: z.number().meta({ description: 'Trend value for this date' }),
  })
  .meta({ id: 'TrendHistoryPoint' })

export type TrendHistoryPoint = z.infer<typeof trendHistoryPointSchema>

export const trendResultSchema = z
  .object({
    aggregation: z.enum(['count', 'sum', 'mean', 'max']).meta({
      description:
        'Aggregation method used. count: occurrences / samples per period; max: the decaying best of a measure',
    }),
    current_value: z.number().meta({ description: 'Current trend value' }),
    display_period: trendDisplayPeriodSchema.meta({ description: 'Period the value is normalized to' }),
    display_unit: z.string().meta({ description: 'Human-readable unit (e.g., "per month")' }),
    flagged_exclusion: flaggedExclusionSchema.optional(),
    half_life_days: z.number().meta({ description: 'Half-life used for calculation' }),
    history: z.array(trendHistoryPointSchema).meta({ description: 'Historical trend values' }),
    breakdown_series: z
      .array(z.string())
      .optional()
      .meta({ description: 'Distinct series names when breakdown is used' }),
    breakdown_histories: z
      .record(z.string(), z.array(trendHistoryPointSchema))
      .optional()
      .meta({ description: 'Per-series EMA trend histories keyed by series name' }),
    lookback_days: z.number().meta({
      description:
        'Days of data included; for an all-time request (0), the days from the first day with data',
    }),
    missing_days: trendMissingDaysSchema
      .optional()
      .meta({ description: 'How days without samples were treated (metric source only)' }),
    pattern: z.string().meta({ description: 'Pattern used for matching' }),
    source_type: trendSourceTypeSchema.meta({ description: 'Source type queried' }),
    ...trendMeasureShape,
  })
  .meta({ id: 'TrendResult' })

export type TrendResult = z.infer<typeof trendResultSchema>

export const trendResponseSchema = baseResponseSchema
  .extend({
    data: trendResultSchema.optional(),
  })
  .meta({ id: 'TrendResponse' })

export type TrendResponse = z.infer<typeof trendResponseSchema>

/** Numeric fields are strings here (as Express passes them) and parsed in the handler. */
export const trendQuerySchema = z
  .object({
    aggregation: z
      .enum(['count', 'sum', 'mean'])
      .optional()
      .meta({
        description: `count: occurrences / samples per period (entries for the journal); sum: total (words for the journal); mean: average. Defaults to count for activity types and the journal, mean for metrics. ${timeWeightedAveragesNote}`,
      }),
    display_period: trendDisplayPeriodSchema.optional(),
    half_life_days: z
      .string()
      .refine((value) => halfLifeDaysSchema.safeParse(Number(value)).success, {
        message: `The half-life must be in whole days, at most ${MAX_HALF_LIFE_DAYS}`,
      })
      .optional()
      .meta({ description: `EMA half-life in whole days, at most ${MAX_HALF_LIFE_DAYS}`, example: '15' }),
    lookback_days: z
      .string()
      .optional()
      .meta({ description: `Days of historical data; ${chartLookbackAllTimeNote}`, example: '90' }),
    pattern: z.string().optional().meta({
      description: "Pattern (required unless activity_type_id is provided or source_type is 'journal')",
    }),
    source_type: trendSourceTypeSchema,
    activity_type_id: z
      .string()
      .uuid()
      .optional()
      .meta({ description: 'Activity type definition ID (alternative to pattern)' }),
    /** @deprecated Use activity_type_id instead */
    tag_definition_id: z
      .string()
      .uuid()
      .optional()
      .meta({ description: 'Deprecated: use activity_type_id instead' }),
    breakdown_fields: z
      .string()
      .optional()
      .meta({
        description: `Comma-separated data fields to break down by. ${PEOPLE_BREAKDOWN_NOTE} ${JOURNAL_BREAKDOWN_NOTE}`,
      }),
    include_flagged: includeFlaggedSchema.meta({ description: TREND_INCLUDE_FLAGGED }),
    missing_days: trendMissingDaysSchema.optional(),
    tz: trendTzSchema,
    ...trendMeasureShape,
    ...journalChartFilterShape,
  })
  .meta({ id: 'TrendQuery' })

export type TrendQuery = z.infer<typeof trendQuerySchema>
