import { z } from 'zod'

import { searchFold } from '../search-fold.ts'
import {
  createDataResponseSchema,
  cumulativeMetrics,
  dataFieldPathSchema,
  isValidMetric,
  iso8601DateTimeSchema,
  metricUnits,
  queryBooleanSchema,
  timeWeightedAveragesNote,
} from './common.ts'
import { flaggedExclusionSchema, includeFlaggedBodySchema, includeFlaggedSchema } from './flagged-windows.ts'
import { ianaTimezoneSchema } from './timezone.ts'
import { MAX_MATCH_PATTERN_LENGTH, matchPatternSchema } from './user-regex.ts'

export const hrvStatsSchema = z
  .object({
    mean_hr: z.number().nullable().meta({ description: 'Mean heart rate during period' }),
    mean_hrv: z.number().nullable().meta({ description: 'Mean HRV (RMSSD) during period' }),
    mean_stress: z.number().nullable().meta({ description: 'Mean stress level during period' }),
    sample_count: z.number().int().meta({ description: 'Number of data samples' }),
    sample_minutes: z.number().meta({ description: 'Total minutes of data' }),
    stddev_hr: z.number().nullable().meta({ description: 'Standard deviation of HR' }),
    stddev_hrv: z.number().nullable().meta({ description: 'Standard deviation of HRV' }),
    stddev_stress: z.number().nullable().meta({ description: 'Standard deviation of stress level' }),
  })
  .meta({ id: 'HrvStats' })

export type HrvStats = z.infer<typeof hrvStatsSchema>

export const windowEffectSchema = z
  .object({
    after_mean: z.number().nullable().meta({
      description:
        'Mean over the window after, averaged per occurrence, for occurrences with data on both sides',
    }),
    before_mean: z.number().nullable().meta({
      description:
        'Mean over the window before, averaged per occurrence, for occurrences with data on both sides',
    }),
    change: z.number().nullable().meta({
      description: 'Mean per-occurrence change from before to after (after_mean minus before_mean)',
    }),
    change_stddev: z
      .number()
      .nullable()
      .meta({ description: 'Standard deviation of the per-occurrence changes' }),
    p_value: z.number().nullable().meta({
      description:
        'Raw two-sided paired t-test p-value for this one change, not corrected for the other comparisons in the response; null with fewer than 3 paired occurrences or no variation',
    }),
    p_value_adjusted: z.number().nullable().optional().meta({
      description:
        'Benjamini–Hochberg adjusted p-value over every change with a p-value in the same response (see comparisons): compare this, not p_value, with 0.05 to call a change notable. Null when p_value is null; absent where no family was adjusted.',
    }),
    paired_occurrences: z.number().int().meta({ description: 'Occurrences with data both before and after' }),
  })
  .meta({
    description: 'Paired before -> after change of a metric across the occurrences of an activity',
    id: 'WindowEffect',
  })

export type WindowEffect = z.infer<typeof windowEffectSchema>

export const MAX_CORRELATION_PERIOD_DAYS = 3650

const periodDaysRangeMessage = `period_days must be a whole number from 1 to ${MAX_CORRELATION_PERIOD_DAYS}`

const periodDaysQuerySchema = z
  .string()
  .regex(/^\d{1,4}$/, periodDaysRangeMessage)
  .refine((raw) => Number(raw) >= 1 && Number(raw) <= MAX_CORRELATION_PERIOD_DAYS, periodDaysRangeMessage)

const periodDaysInputSchema = z.number().int().min(1).max(MAX_CORRELATION_PERIOD_DAYS)

export const MAX_IMPACT_EXTRA_METRICS = 4

/** Always analysed, so never an extra metric, by their metric names or the short keys the results use. */
export const IMPACT_FIXED_METRICS = ['hrv_rmssd', 'heart_rate', 'stress_level']
const IMPACT_FIXED_METRIC_KEYS = ['hrv', 'hr', 'stress']

const IMPACT_METRIC_NAME = /^[a-z][a-z0-9_]*$/
const MAX_IMPACT_METRIC_NAME_LENGTH = 50

const IMPACT_EXTRA_METRICS_DESCRIPTION =
  'Extra metrics (beyond HRV, heart rate and stress) to analyse the same way; non-cumulative ones recorded around the clock only; see list_correlation_selectors (kind impact_metrics) / GET /correlations/impact-metrics'

export const impactMetricsParamSchema = z
  .string()
  .optional()
  .meta({
    description: `${IMPACT_EXTRA_METRICS_DESCRIPTION}. Comma-separated, at most ${MAX_IMPACT_EXTRA_METRICS}.`,
    example: 'body_battery,respiratory_rate',
  })

export const parseImpactMetricsParam = (raw?: string): string[] => [
  ...new Set(
    (raw ?? '')
      .split(',')
      .map((name) => name.trim())
      .filter((name) => name.length > 0),
  ),
]

export const impactExtraMetricsError = (metrics: string[]): string | null => {
  if (metrics.length > MAX_IMPACT_EXTRA_METRICS) {
    return `At most ${MAX_IMPACT_EXTRA_METRICS} extra metrics can be analysed at once.`
  }
  const invalid = metrics.find(
    (name) => !IMPACT_METRIC_NAME.test(name) || name.length > MAX_IMPACT_METRIC_NAME_LENGTH,
  )
  if (invalid !== undefined) return `Not a metric name: ${invalid}`
  const fixed = metrics.find((name) => [...IMPACT_FIXED_METRICS, ...IMPACT_FIXED_METRIC_KEYS].includes(name))
  if (fixed !== undefined) {
    return `${fixed} is always analysed; extra metrics are the ones beyond HRV, heart rate and stress.`
  }
  const cumulative = metrics.find((name) => (cumulativeMetrics as string[]).includes(name))
  if (cumulative !== undefined) {
    return `${cumulative} is a running total and cannot be analysed around a session.`
  }
  return null
}

export const IMPACT_FIXED_DIMENSIONS = ['duration', 'time_of_day', 'sleep', 'type', 'year', 'people'] as const
export const IMPACT_FIELD_DIMENSION_PREFIX = 'field:'
export const DEFAULT_IMPACT_DURATION_BUCKETS = [15, 30, 60]
export const DEFAULT_IMPACT_TIME_BUCKETS = [0, 6, 12, 18]
export const MAX_IMPACT_BUCKET_LIMITS = 6
export const MAX_IMPACT_GROUPS = 12
export const MAX_IMPACT_DIMENSION_GROUPS = 50
export const MAX_IMPACT_FILTERS = 8
export const IMPACT_NO_VALUE_KEY = '(none)'
export const IMPACT_OTHER_KEY = '(other)'
export const MIN_IMPACT_GROUP_SESSIONS = 3
export const MAX_IMPACT_FIELD_GROUPS = 8
const MAX_IMPACT_FIELD_GROUP_LENGTH = 50

const MAX_IMPACT_FILTER_KEYS = 50
const MAX_IMPACT_FILTER_KEY_LENGTH = 200

export const impactFieldPath = (dimension: string): string | null =>
  dimension.startsWith(IMPACT_FIELD_DIMENSION_PREFIX)
    ? dimension.slice(IMPACT_FIELD_DIMENSION_PREFIX.length)
    : null

export const isImpactDimension = (raw: string): boolean => {
  if ((IMPACT_FIXED_DIMENSIONS as readonly string[]).includes(raw)) return true
  const path = impactFieldPath(raw)
  return path !== null && dataFieldPathSchema.safeParse(path).success
}

export const parseImpactBucketLimits = (raw?: string): number[] | null => {
  if (raw === undefined || raw.trim() === '') return null
  const limits = raw.split(',').map((token) => (token.trim() === '' ? Number.NaN : Number(token.trim())))
  return limits.every((limit) => Number.isFinite(limit)) ? limits : [Number.NaN]
}

export const normalizeImpactFieldGroups = (words: string[]): string[] => {
  const seen = new Set<string>()
  return words
    .map((word) => word.trim())
    .filter((word) => {
      if (word === '') return false
      const folded = searchFold(word)
      if (seen.has(folded)) return false
      seen.add(folded)
      return true
    })
}

export const parseImpactFieldGroups = (raw?: string): string[] | null =>
  raw === undefined || raw.trim() === '' ? null : normalizeImpactFieldGroups(raw.split(','))

export const impactFieldGroupWordsError = (words: string[]): string | null => {
  if (words.length < 1 || words.length > MAX_IMPACT_FIELD_GROUPS) {
    return `Give 1 to ${MAX_IMPACT_FIELD_GROUPS} words for field_groups.`
  }
  const long = words.find((word) => word.length > MAX_IMPACT_FIELD_GROUP_LENGTH)
  if (long !== undefined) {
    return `A word for field_groups can be at most ${MAX_IMPACT_FIELD_GROUP_LENGTH} characters: ${long.slice(0, MAX_IMPACT_FIELD_GROUP_LENGTH)}…`
  }
  const blank = words.find((word) => !/[\p{L}\p{N}]/u.test(word))
  if (blank !== undefined) return `A word for field_groups needs a letter or digit: ${blank}`
  const reserved = words.find((word) => word === IMPACT_OTHER_KEY || word === IMPACT_NO_VALUE_KEY)
  if (reserved !== undefined) return `${reserved} cannot be a word for field_groups.`
  return null
}

export const impactFieldGroupsError = (
  words: string[] | null | undefined,
  breakdown: string | undefined,
): string | null => {
  if (!words) return null
  return impactFieldPath(breakdown ?? '') === null
    ? 'field_groups needs a breakdown by a data field (breakdown=field:<path>)'
    : impactFieldGroupWordsError(words)
}

const bucketLimitsError = (limits: number[], min: number, max: number, what: string): string | null => {
  if (limits.length < 1 || limits.length > MAX_IMPACT_BUCKET_LIMITS) {
    return `Give 1 to ${MAX_IMPACT_BUCKET_LIMITS} ${what} bucket limits.`
  }
  if (!limits.every((limit) => Number.isInteger(limit) && limit >= min && limit <= max)) {
    return `${what} bucket limits must be whole numbers from ${min} to ${max}.`
  }
  if (!limits.every((limit, i) => i === 0 || limit > limits[i - 1])) {
    return `${what} bucket limits must be strictly ascending.`
  }
  return null
}

export const impactDurationBucketsError = (limits: number[]): string | null =>
  bucketLimitsError(limits, 1, 1440, 'Duration')

export const impactTimeBucketsError = (limits: number[]): string | null =>
  bucketLimitsError(limits, 0, 23, 'Time-of-day')

export const impactBreakdownError = (activityType: string, breakdown: string | undefined): string | null =>
  activityType === 'meal_sensitivity' && breakdown === 'duration'
    ? 'breakdown duration does not apply to meal_sensitivity: a meal is a point in time, so every meal would fall in one duration group'
    : null

export const impactDimensionSchema = z
  .string()
  .refine(isImpactDimension, {
    message:
      'dimension must be duration, time_of_day, sleep, type, year, people or field:<path> (e.g. field:session_name)',
  })
  .meta({
    description: `What to break down or filter an activity by: duration (session length in minutes), time_of_day (local start hour), sleep (sleep in the window before/after), type (the activity type of the session, a subtype when a parent type is analysed), year (local calendar year of the start), people (who the session was with: a group per person id, labelled by name, and ${IMPACT_NO_VALUE_KEY} for sessions with no one; a session with several people is in each of their groups), or field:<path> for a data field of the activity type, a scalar (field:session_name) or a list item (field:sets.exercise)`,
    example: 'field:session_name',
  })

export const impactFilterSchema = z
  .object({
    dimension: impactDimensionSchema,
    keys: z
      .array(z.string().min(1).max(MAX_IMPACT_FILTER_KEY_LENGTH))
      .min(1)
      .max(MAX_IMPACT_FILTER_KEYS)
      .meta({
        description: `Group keys to keep, as listed in dimensions[].groups[].key (e.g. 15-30, none, Morning flow, ${IMPACT_NO_VALUE_KEY})`,
        example: ['15-30', '30-60'],
      }),
  })
  .meta({
    description: 'Keep the sessions that have any of these group keys in this dimension',
    id: 'ImpactFilter',
  })

export type ImpactFilter = z.infer<typeof impactFilterSchema>

export const formatImpactFilters = (filters: ImpactFilter[]): string =>
  filters.map(({ dimension, keys }) => `${dimension}:${keys.map(encodeURIComponent).join(',')}`).join(';')

const decodeKey = (raw: string): string | null => {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

const parseImpactFilterPart = (part: string): ImpactFilter | null => {
  const colon = part.startsWith(IMPACT_FIELD_DIMENSION_PREFIX)
    ? part.indexOf(':', IMPACT_FIELD_DIMENSION_PREFIX.length)
    : part.indexOf(':')
  if (colon === -1) return null
  const dimension = part.slice(0, colon)
  if (!isImpactDimension(dimension)) return null
  const keys = part
    .slice(colon + 1)
    .split(',')
    .map(decodeKey)
  if (keys.some((key) => key === null || key === '')) return null
  return { dimension, keys: keys as string[] }
}

export const parseImpactFilters = (raw?: string): ImpactFilter[] | null => {
  if (raw === undefined || raw.trim() === '') return []
  const merged = new Map<string, Set<string>>()
  for (const part of raw.split(';')) {
    if (part.trim() === '') continue
    const filter = parseImpactFilterPart(part)
    if (filter === null) return null
    const keys = merged.get(filter.dimension) ?? new Set<string>()
    for (const key of filter.keys) keys.add(key)
    merged.set(filter.dimension, keys)
  }
  if (merged.size > MAX_IMPACT_FILTERS) return null
  const filters = [...merged].map(([dimension, keys]) => ({ dimension, keys: [...keys] }))
  return filters.every((filter) => impactFilterSchema.safeParse(filter).success) ? filters : null
}

export const extraMetricStatsSchema = z
  .object({
    correlation_coefficient: z.number().nullable().optional().meta({
      description:
        'Pearson correlation (-1 to 1) of the productivity score with this metric; only on productivity rows',
    }),
    delta_from_baseline: z
      .number()
      .nullable()
      .meta({ description: 'Mean during, minus the period average (metric_baselines)' }),
    effect: windowEffectSchema.meta({ description: 'Paired before -> after change of the metric' }),
    mean: z.number().nullable().meta({ description: 'Mean during, averaged per occurrence' }),
    stddev: z.number().nullable().meta({ description: 'Standard deviation across occurrences' }),
  })
  .meta({
    description: 'An extra metric (see the metrics parameter) during and around the occurrences',
    id: 'ExtraMetricStats',
  })

export type ExtraMetricStats = z.infer<typeof extraMetricStatsSchema>

export const hrvStatsWithDeltaSchema = hrvStatsSchema
  .extend({
    hr_delta_from_baseline: z
      .number()
      .nullable()
      .meta({ description: 'Mean heart rate during, minus the period average' }),
    hr_effect: windowEffectSchema.meta({ description: 'Paired before -> after change of heart rate' }),
    hrv_delta_from_baseline: z
      .number()
      .nullable()
      .meta({ description: 'Mean HRV during, minus the period average' }),
    hrv_effect: windowEffectSchema.meta({ description: 'Paired before -> after change of HRV' }),
    mean_hr: z.number().nullable().meta({ description: 'Mean heart rate during, averaged per occurrence' }),
    mean_hrv: z.number().nullable().meta({ description: 'Mean HRV (RMSSD) during, averaged per occurrence' }),
    mean_stress: z
      .number()
      .nullable()
      .meta({ description: 'Mean stress level during, averaged per occurrence' }),
    stddev_hr: z
      .number()
      .nullable()
      .meta({ description: 'Standard deviation of heart rate across occurrences' }),
    stddev_hrv: z.number().nullable().meta({ description: 'Standard deviation of HRV across occurrences' }),
    stddev_stress: z
      .number()
      .nullable()
      .meta({ description: 'Standard deviation of stress level across occurrences' }),
    stress_delta_from_baseline: z
      .number()
      .nullable()
      .meta({ description: 'Mean stress level during, minus the period average' }),
    metrics: z.record(z.string(), extraMetricStatsSchema).optional().meta({
      description: 'The requested extra metrics by name; present (possibly empty) when extras were requested',
    }),
    stress_effect: windowEffectSchema.meta({ description: 'Paired before -> after change of stress level' }),
  })
  .meta({ id: 'HrvStatsWithDelta' })

export type HrvStatsWithDelta = z.infer<typeof hrvStatsWithDeltaSchema>

export const baselineQuerySchema = z
  .object({
    include_flagged: includeFlaggedSchema,
    reference_date: z.string().optional().meta({
      description: 'Reference date for baseline calculation (defaults to today)',
      example: '2024-01-15',
    }),
  })
  .meta({ id: 'BaselineQuery' })

export type BaselineQuery = z.infer<typeof baselineQuerySchema>

export const baselineDataSchema = z
  .object({
    flagged_exclusion: flaggedExclusionSchema.optional(),
    hrv: z.object({
      avg7day: z.number().nullable(),
      avg30day: z.number().nullable(),
      trend_percent: z.number().nullable().meta({ description: 'Change from previous 30-day period' }),
    }),
    period: z.object({
      end: z.string(),
      start: z.string(),
    }),
    resting_hr: z.object({
      avg7day: z.number().nullable(),
      avg30day: z.number().nullable(),
      trend_percent: z.number().nullable(),
    }),
    stress: z
      .object({
        avg7day: z.number().nullable(),
        avg30day: z.number().nullable(),
        trend_percent: z.number().nullable().meta({ description: 'Change from previous 30-day period' }),
      })
      .meta({
        description:
          'Stress level averages, time-weighted: the samples are averaged per 5-minute bin, then across bins, so recorded activities (1 Hz) weigh no more than other hours',
      }),
  })
  .meta({ id: 'BaselineData' })

export type BaselineData = z.infer<typeof baselineDataSchema>

export const baselineResponseSchema = createDataResponseSchema(baselineDataSchema).meta({
  id: 'BaselineResponse',
})

export type BaselineResponse = z.infer<typeof baselineResponseSchema>

/**
 * The autonomic metric the HRV-context analysis correlates against. HRV is the
 * default, but not everyone has continuous HRV — heart rate and stress are
 * denser and let the analysis still produce a meaningful productivity
 * correlation.
 */
export const hrvContextMetricSchema = z.enum(['hrv_rmssd', 'heart_rate', 'stress_level']).meta({
  description:
    'Autonomic metric that fills the legacy productivity correlation_coefficient (default: hrv_rmssd)',
  id: 'HrvContextMetric',
})

export type HrvContextMetric = z.infer<typeof hrvContextMetricSchema>

export const hrvActivitiesQuerySchema = z
  .object({
    context_metric: hrvContextMetricSchema.optional().meta({
      description:
        'Which metric fills the legacy productivity correlation_coefficient (default hrv_rmssd); correlation_coefficients always holds all three',
    }),
    include_flagged: includeFlaggedSchema,
    metrics: impactMetricsParamSchema,
    period_days: periodDaysQuerySchema
      .optional()
      .meta({ description: 'Number of days to analyze (default 30)', example: '30' }),
    window_minutes: z.string().optional().meta({
      description:
        'Minutes before and after each occurrence for the before -> after change (default 30, 10-1440)',
      example: '30',
    }),
  })
  .meta({ id: 'HrvActivitiesQuery' })

export type HrvActivitiesQuery = z.infer<typeof hrvActivitiesQuerySchema>

export const productivityCorrelationCoefficientsSchema = z
  .object({
    heart_rate: z.number().nullable(),
    hrv_rmssd: z.number().nullable(),
    stress_level: z.number().nullable(),
  })
  .meta({
    description: 'Pearson correlation (-1 to 1) of the productivity score with each metric',
    id: 'ProductivityCorrelationCoefficients',
  })

export type ProductivityCorrelationCoefficients = z.infer<typeof productivityCorrelationCoefficientsSchema>

export const productivityCorrelationSchema = hrvStatsWithDeltaSchema
  .extend({
    category: z.string().meta({ description: 'RescueTime category name' }),
    correlation_coefficient: z.number().nullable().meta({
      description:
        'Pearson correlation (-1 to 1) with the context_metric; the same value as its entry in correlation_coefficients',
    }),
    correlation_coefficients: productivityCorrelationCoefficientsSchema,
  })
  .meta({ id: 'ProductivityCorrelation' })

export type ProductivityCorrelation = z.infer<typeof productivityCorrelationSchema>

export const locationCorrelationSchema = hrvStatsWithDeltaSchema
  .extend({
    location_name: z.string().meta({ description: 'Location name' }),
    visit_count: z.number().int().meta({ description: 'Number of visits' }),
  })
  .meta({ id: 'LocationCorrelation' })

export type LocationCorrelation = z.infer<typeof locationCorrelationSchema>

export const activityCorrelationSchema = hrvStatsWithDeltaSchema
  .extend({
    activity_type: z.string().meta({ description: 'Activity type' }),
    avg_duration_min: z
      .number()
      .optional()
      .meta({ description: 'Average duration in minutes (undefined for point activities)' }),
    includes_subtypes: z.array(z.string()).optional().meta({
      description:
        'The subtypes whose activities this row also counts, by name; absent when the row counts only its own type',
    }),
    occurrences: z.number().int().meta({ description: 'Number of occurrences' }),
  })
  .meta({ id: 'ActivityCorrelation' })

export type ActivityCorrelation = z.infer<typeof activityCorrelationSchema>

export const mealSensitivityCorrelationSchema = hrvStatsWithDeltaSchema
  .extend({
    flag_id: z
      .string()
      .meta({ description: 'Sensitivity flag id; pass it as activity with activity_type meal_sensitivity' }),
    flag_name: z.string().meta({ description: 'Sensitivity flag name', example: 'gluten' }),
    occurrences: z.number().int().meta({ description: 'Meals carrying the flag, as sessions' }),
  })
  .meta({
    description:
      'Meals carrying one sensitivity flag, each a point occurrence at the meal time analysed like a point activity',
    id: 'MealSensitivityCorrelation',
  })

export type MealSensitivityCorrelation = z.infer<typeof mealSensitivityCorrelationSchema>

export const hrvActivitiesDataSchema = z
  .object({
    baseline: hrvStatsSchema,
    comparisons: z.number().int().meta({
      description:
        'How many changes in this response have a p-value: the family p_value_adjusted is adjusted over. At p < 0.05, about one in twenty of them would pass by chance.',
    }),
    context_metric: hrvContextMetricSchema.meta({
      description:
        'The metric the legacy productivity correlation_coefficient was computed against; correlation_coefficients holds all three',
    }),
    correlations: z.object({
      activities: z.array(activityCorrelationSchema),
      locations: z.array(locationCorrelationSchema),
      meals: z
        .array(mealSensitivityCorrelationSchema)
        .meta({ description: 'One row per sensitivity flag carried by a meal in the period' }),
      productivity: z.array(productivityCorrelationSchema),
    }),
    flagged_exclusion: flaggedExclusionSchema.optional(),
    metric_baselines: z.record(z.string(), z.number().nullable()).optional().meta({
      description:
        'Each requested extra metric averaged over the period (5-minute bins, like baseline); present when extras were requested',
    }),
    period: z.object({
      days: z.number().int(),
      end: z.string(),
      start: z.string(),
    }),
    window_minutes: z
      .number()
      .int()
      .meta({ description: 'Minutes before and after each occurrence used for the *_effect fields' }),
  })
  .meta({ id: 'HrvActivitiesData' })

export type HrvActivitiesData = z.infer<typeof hrvActivitiesDataSchema>

export const hrvActivitiesResponseSchema = createDataResponseSchema(hrvActivitiesDataSchema).meta({
  id: 'HrvActivitiesResponse',
})

export type HrvActivitiesResponse = z.infer<typeof hrvActivitiesResponseSchema>

export const activityImpactTypeSchema = z
  .enum(['productivity_category', 'productivity_app', 'location', 'tag', 'activity_type', 'meal_sensitivity'])
  .meta({
    description:
      'Type of activity to analyze. meal_sensitivity: the meals carrying a sensitivity flag, with the flag id as the activity',
    example: 'productivity_category',
    id: 'ActivityImpactType',
  })

export type ActivityImpactType = z.infer<typeof activityImpactTypeSchema>

export const activityImpactMatchSchema = z.enum(['contains', 'exact']).meta({
  description:
    'How the activity name is matched: contains (case-insensitive substring, default) or exact (the same grouping key the context table uses)',
  id: 'ActivityImpactMatch',
})

export type ActivityImpactMatch = z.infer<typeof activityImpactMatchSchema>

export const IMPACT_CONTROL_DAYS = 7

export const impactControlModeSchema = z.enum(['same_time']).meta({
  description: `Compare each session with the same local clock hours on the ${IMPACT_CONTROL_DAYS} days before and the ${IMPACT_CONTROL_DAYS} days after, leaving out any day with a session of the same activity in that span`,
  id: 'ImpactControlMode',
})

export type ImpactControlMode = z.infer<typeof impactControlModeSchema>

export const activityImpactQuerySchema = z
  .object({
    activity_type: activityImpactTypeSchema,
    breakdown: impactDimensionSchema.optional().meta({
      description:
        'Also analyse the sessions per group of this dimension: duration, time_of_day, sleep, type, year, people or field:<path> (e.g. field:session_name)',
      example: 'duration',
    }),
    control: impactControlModeSchema.optional(),
    duration_buckets: z
      .string()
      .optional()
      .meta({
        description: `Comma-separated ascending limits in minutes for the duration dimension (1-1440, at most ${MAX_IMPACT_BUCKET_LIMITS}); n limits give n + 1 buckets. Default ${DEFAULT_IMPACT_DURATION_BUCKETS.join(',')}`,
        example: '15,30,60',
      }),
    end: z.string().optional().meta({
      description:
        'End of a fixed period to analyse (ISO 8601 datetime, exclusive); with start, replaces period_days',
      example: '2026-03-01T00:00:00Z',
    }),
    filters: z.string().optional().meta({
      description:
        'Keep only the sessions in these groups. Filters are separated by ";", each "<dimension>:<key>,<key>" with every key URL-encoded; a session passes a filter when it has any of its keys, and must pass every filter. Sessions and their windows are formed before filtering.',
      example: 'duration:15-30,30-60;sleep:none',
    }),
    field_groups: z
      .string()
      .optional()
      .meta({
        description: `Comma-separated words (1-${MAX_IMPACT_FIELD_GROUPS}, each at most ${MAX_IMPACT_FIELD_GROUP_LENGTH} characters) to group a data-field breakdown by; needs breakdown=field:<path>. Each word is a group of the sessions with a value that contains it, ignoring case and accents; sessions with a value containing none of the words are in ${IMPACT_OTHER_KEY}, sessions with no value in ${IMPACT_NO_VALUE_KEY}. A session counts under every group it matches. Groups come in the order given.`,
        example: 'flow,yin,stretch',
      }),
    include_dimensions: queryBooleanSchema.optional().meta({
      description:
        'List the dimensions available for breakdown and filters, with their group keys and session counts before filters',
      example: 'true',
    }),
    include_flagged: includeFlaggedSchema,
    match: activityImpactMatchSchema.optional(),
    metrics: impactMetricsParamSchema,
    period_days: periodDaysQuerySchema
      .optional()
      .meta({ description: 'Days to analyze (default 90)', example: '90' }),
    start: z.string().optional().meta({
      description:
        'Start of a fixed period to analyse (ISO 8601 datetime, inclusive); with end, replaces period_days',
      example: '2026-01-01T00:00:00Z',
    }),
    time_buckets: z
      .string()
      .optional()
      .meta({
        description: `Comma-separated ascending local hours (0-23, at most ${MAX_IMPACT_BUCKET_LIMITS}) splitting the day for the time_of_day dimension; the last bucket wraps to the first. Default ${DEFAULT_IMPACT_TIME_BUCKETS.join(',')}`,
        example: '0,6,12,18',
      }),
    tz: ianaTimezoneSchema.optional().meta({
      description: "Timezone for time_of_day and year; defaults to the user's device timezone",
      example: 'Europe/Stockholm',
    }),
    window_minutes: z
      .string()
      .optional()
      .meta({ description: 'Minutes before/after (default 30, 10-1440)', example: '30' }),
  })
  .meta({ id: 'ActivityImpactQuery' })

export type ActivityImpactQuery = z.infer<typeof activityImpactQuerySchema>

export const timeWindowStatsSchema = z
  .object({
    mean: z.number().nullable().meta({ description: 'Mean of the per-occurrence means' }),
    occurrences: z.number().int().meta({ description: 'Occurrences with data in this window' }),
    sample_count: z.number().int().meta({ description: '5-minute samples used' }),
    stddev: z.number().nullable().meta({ description: 'Standard deviation across the per-occurrence means' }),
  })
  .meta({ id: 'TimeWindowStats' })

export type TimeWindowStats = z.infer<typeof timeWindowStatsSchema>

export const impactTimelineSchema = z
  .object({
    after15min: timeWindowStatsSchema.meta({ description: 'Inner half of the window after the session' }),
    after30min: timeWindowStatsSchema.meta({ description: 'Outer half of the window after the session' }),
    before15min: timeWindowStatsSchema.meta({ description: 'Inner half of the window before the session' }),
    before30min: timeWindowStatsSchema.meta({ description: 'Outer half of the window before the session' }),
    during: timeWindowStatsSchema.meta({ description: 'While the session was going on' }),
  })
  .meta({
    description:
      'Metric around the sessions, kept for compatibility: `timeline` is the general form. The keys name the default 30-minute window; for any window_minutes, *30min is the outer half and *15min the inner half.',
    id: 'ImpactTimeline',
  })

export type ImpactTimeline = z.infer<typeof impactTimelineSchema>

export const impactBucketPhaseSchema = z.enum(['before', 'during', 'after']).meta({
  description: 'Whether the bucket lies before the session, is the session itself, or lies after it',
  id: 'ImpactBucketPhase',
})

export type ImpactBucketPhase = z.infer<typeof impactBucketPhaseSchema>

export const impactBucketSchema = z
  .object({
    end_offset_minutes: z.number().meta({
      description:
        'End of the bucket in minutes: relative to the session start for before buckets, to the session end for after buckets, 0 for during',
      example: -180,
    }),
    hr: timeWindowStatsSchema.meta({ description: 'Heart rate in this bucket' }),
    hrv: timeWindowStatsSchema.meta({ description: 'HRV in this bucket' }),
    metrics: z.record(z.string(), timeWindowStatsSchema).optional().meta({
      description: 'The requested extra metrics in this bucket, by name; present when extras were requested',
    }),
    phase: impactBucketPhaseSchema,
    start_offset_minutes: z.number().meta({
      description:
        'Start of the bucket in minutes: relative to the session start for before buckets (negative), to the session end for after buckets, 0 for during',
      example: -240,
    }),
    stress: timeWindowStatsSchema.meta({ description: 'Stress level in this bucket' }),
  })
  .meta({
    description:
      'One slice of the window around the sessions, clipped to the neighbouring sessions like the before/after windows',
    id: 'ImpactBucket',
  })

export type ImpactBucket = z.infer<typeof impactBucketSchema>

export const controlDifferenceSchema = z
  .object({
    control_change: z.number().nullable().meta({
      description: 'Mean change over the same hours on the control days of the paired sessions',
    }),
    difference: z.number().nullable().meta({
      description: 'session_change minus control_change: the mean per-session difference',
    }),
    difference_stddev: z
      .number()
      .nullable()
      .meta({ description: 'Standard deviation of the per-session differences' }),
    p_value: z.number().nullable().meta({
      description:
        'Raw two-sided paired t-test p-value for the difference, not corrected for the other comparisons in the response; null with fewer than 3 paired sessions or no variation',
    }),
    p_value_adjusted: z.number().nullable().optional().meta({
      description:
        'Benjamini–Hochberg adjusted p-value over every change with a p-value in the same response (see comparisons): compare this, not p_value, with 0.05 to call a difference notable. Null when p_value is null; absent where no family was adjusted.',
    }),
    paired_occurrences: z.number().int().meta({
      description:
        'Sessions with data both before and after whose control has at least one day with data on both sides',
    }),
    session_change: z.number().nullable().meta({ description: 'Mean change of the paired sessions' }),
  })
  .meta({
    description:
      'How much more a metric changes across the sessions than over the same clock hours on their control days',
    id: 'ControlDifference',
  })

export type ControlDifference = z.infer<typeof controlDifferenceSchema>

export const impactControlSchema = z
  .object({
    days: z.number().int().meta({
      description:
        'Control days used, counted per session: kept days with data before and after for at least one metric',
    }),
    hr_difference: controlDifferenceSchema.meta({
      description: 'Change of heart rate across the sessions against their control days',
    }),
    hr_effect: windowEffectSchema.meta({
      description:
        'Paired before -> after change of heart rate on the control days; the daily rhythm, not in the p-value family',
    }),
    hrv_difference: controlDifferenceSchema.meta({
      description: 'Change of HRV across the sessions against their control days',
    }),
    hrv_effect: windowEffectSchema.meta({
      description:
        'Paired before -> after change of HRV on the control days; the daily rhythm, not in the p-value family',
    }),
    metric_differences: z.record(z.string(), controlDifferenceSchema).optional().meta({
      description:
        'Change of each requested extra metric against the control days, by name; present when extras were requested',
    }),
    metric_effects: z.record(z.string(), windowEffectSchema).optional().meta({
      description:
        'Change of each requested extra metric on the control days, by name; not in the p-value family; present when extras were requested',
    }),
    occurrences: z.number().int().meta({ description: 'Sessions with at least one control day used' }),
    stress_difference: controlDifferenceSchema.meta({
      description: 'Change of stress level across the sessions against their control days',
    }),
    stress_effect: windowEffectSchema.meta({
      description:
        'Paired before -> after change of stress level on the control days; the daily rhythm, not in the p-value family',
    }),
    timeline: z.array(impactBucketSchema).meta({
      description: 'The control line: the same buckets as timeline, over the control days',
    }),
  })
  .meta({
    description: `The same local clock interval as each session (window before, session, window after, clipped like the session's) on each of the ${IMPACT_CONTROL_DAYS} days before and after it, leaving out any day with a session of the same activity anywhere in that span. With a sleep filter or a sleep breakdown group, a control day is used only when its own sleep in the window matches. The days of a session are averaged first, then the sessions.`,
    id: 'ImpactControl',
  })

export type ImpactControl = z.infer<typeof impactControlSchema>

export const impactGroupSchema = z
  .object({
    avg_duration_min: z.number().meta({ description: "Average length of this group's sessions in minutes" }),
    control: impactControlSchema.optional().meta({
      description: "This group's sessions against their control days; present with control",
    }),
    hr_effect: windowEffectSchema.meta({ description: 'Paired before -> after change of heart rate' }),
    hrv_effect: windowEffectSchema.meta({ description: 'Paired before -> after change of HRV' }),
    key: z.string().meta({
      description: `Group key, usable in filters, except ${IMPACT_OTHER_KEY} and the words of field_groups`,
      example: '15-30',
    }),
    label: z.string().meta({ description: 'Human-readable group name', example: '15–30 min' }),
    metric_effects: z.record(z.string(), windowEffectSchema).optional().meta({
      description:
        'Paired change of each requested extra metric, by name; present when extras were requested',
    }),
    occurrences: z.number().int().meta({ description: 'Sessions in this group that the filters keep' }),
    stress_effect: windowEffectSchema.meta({ description: 'Paired before -> after change of stress level' }),
    timeline: z
      .array(impactBucketSchema)
      .meta({ description: "The group's sessions around the activity, in time order" }),
  })
  .meta({
    description:
      'One group of a breakdown: its sessions analysed exactly like the whole, windows clipped by every session',
    id: 'ImpactGroup',
  })

export type ImpactGroup = z.infer<typeof impactGroupSchema>

export const impactBreakdownSchema = z
  .object({
    dimension: z.string().meta({ description: 'The dimension broken down by', example: 'duration' }),
    groups: z.array(impactGroupSchema).meta({
      description: `Non-empty groups in group order, at most ${MAX_IMPACT_GROUPS}; a session with several values (a merged session, a list field) is in each of their groups. For a data field, values with fewer than ${MIN_IMPACT_GROUP_SESSIONS} kept sessions, and values past the cap, are one ${IMPACT_OTHER_KEY} group just before ${IMPACT_NO_VALUE_KEY}, or that value's own group when only one value folds. A value spelled ${IMPACT_OTHER_KEY} or ${IMPACT_NO_VALUE_KEY} has the key =${IMPACT_OTHER_KEY} or =${IMPACT_NO_VALUE_KEY}. With field_groups there is a group per word in the order given, then ${IMPACT_OTHER_KEY}, then ${IMPACT_NO_VALUE_KEY}.`,
    }),
    label: z.string().meta({ description: 'Human-readable dimension name', example: 'Length' }),
    omitted_groups: z
      .number()
      .int()
      .meta({
        description: `Groups beyond the cap that were not analysed; always 0 for a data-field breakdown, whose small and surplus values are in ${IMPACT_OTHER_KEY}`,
      }),
  })
  .meta({ description: 'The analysis repeated per group of one dimension', id: 'ImpactBreakdown' })

export type ImpactBreakdown = z.infer<typeof impactBreakdownSchema>

export const impactDimensionGroupSchema = z
  .object({
    key: z.string().meta({ description: 'Group key, usable in filters and breakdowns', example: '15-30' }),
    label: z.string().meta({ description: 'Human-readable group name', example: '15–30 min' }),
    occurrences: z.number().int().meta({ description: 'Sessions in this group before filters' }),
  })
  .meta({ description: 'One group of a dimension with its session count', id: 'ImpactDimensionGroup' })

export type ImpactDimensionGroup = z.infer<typeof impactDimensionGroupSchema>

export const impactDimensionOptionSchema = z
  .object({
    dimension: z.string().meta({
      description: 'The dimension, as breakdown and filters take it',
      example: 'field:session_name',
    }),
    groups: z.array(impactDimensionGroupSchema).meta({
      description: `Groups in group order, at most ${MAX_IMPACT_DIMENSION_GROUPS}: every bucket for duration and time_of_day, the non-empty ones otherwise`,
    }),
    label: z.string().meta({ description: 'Human-readable dimension name', example: 'Session name' }),
    omitted_groups: z.number().int().meta({ description: 'Groups beyond the cap that were not listed' }),
  })
  .meta({ description: 'A dimension available for breakdown and filters', id: 'ImpactDimensionOption' })

export type ImpactDimensionOption = z.infer<typeof impactDimensionOptionSchema>

export const impactComparisonSchema = impactGroupSchema
  .pick({
    hr_effect: true,
    hrv_effect: true,
    metric_effects: true,
    occurrences: true,
    stress_effect: true,
    timeline: true,
  })
  .meta({
    description:
      "A comparison group analysed exactly like the sessions: for meal_sensitivity, the meals without the flag on days marked 'meal log completed', the only days on which a meal without the flag means the flagged food was not eaten",
    id: 'ImpactComparison',
  })

export type ImpactComparison = z.infer<typeof impactComparisonSchema>

export const activityImpactDataSchema = z
  .object({
    activity: z.string().meta({
      description: 'Activity name/pattern searched; for meal_sensitivity the flag name',
    }),
    activity_type: activityImpactTypeSchema,
    avg_duration_min: z.number().meta({ description: 'Average session duration in minutes' }),
    comparison: impactComparisonSchema.optional().meta({
      description:
        "For meal_sensitivity only: the meals without the flag on days marked 'meal log completed' (on any other day a meal without the flag does not show the flagged food was left out), analysed like the sessions; no breakdown",
    }),
    comparisons: z.number().int().meta({
      description:
        'How many changes in this response, the whole, every breakdown group and the comparison group, and, with control, the difference from the control of the whole and of every breakdown group, have a p-value: the family p_value_adjusted is adjusted over. At p < 0.05, about one in twenty of them would pass by chance.',
    }),
    control: impactControlSchema.optional().meta({
      description: 'The sessions against their control days; present with control',
    }),
    hr_effect: windowEffectSchema.meta({ description: 'Paired before -> after change of heart rate' }),
    hr_timeline: impactTimelineSchema,
    hrv_effect: windowEffectSchema.meta({ description: 'Paired before -> after change of HRV' }),
    hrv_timeline: impactTimelineSchema,
    metric_effects: z.record(z.string(), windowEffectSchema).optional().meta({
      description:
        'Paired before -> after change of each requested extra metric, by name; present when extras were requested',
    }),
    breakdown: impactBreakdownSchema.optional().meta({
      description:
        'The analysis per group of the requested breakdown dimension; present when one was requested',
    }),
    dimensions: z.array(impactDimensionOptionSchema).optional().meta({
      description:
        'Dimensions available for breakdown and filters, with group keys and counts before filters; present with include_dimensions',
    }),
    flagged_exclusion: flaggedExclusionSchema.optional(),
    occurrences: z.number().int().meta({
      description:
        'Number of sessions the filters keep: matching entries that overlap or are at most 10 minutes apart count as one',
    }),
    stress_effect: windowEffectSchema.meta({ description: 'Paired before -> after change of stress level' }),
    stress_timeline: impactTimelineSchema,
    timeline: z.array(impactBucketSchema).meta({
      description:
        'All three metrics around the sessions, in time order: the before buckets oldest first, then during, then the after buckets. Each side of the window has 2 buckets when window_minutes is under 60 and 4 otherwise, each window_minutes divided by that count long.',
    }),
    total_occurrences: z.number().int().optional().meta({
      description: 'Sessions before filters; occurrences counts the ones the filters keep',
    }),
    window_minutes: z.number().int().meta({ description: 'Minutes before and after each session analyzed' }),
  })
  .meta({ id: 'ActivityImpactData' })

export type ActivityImpactData = z.infer<typeof activityImpactDataSchema>

export const activityImpactResponseSchema = createDataResponseSchema(activityImpactDataSchema).meta({
  id: 'ActivityImpactResponse',
})

export type ActivityImpactResponse = z.infer<typeof activityImpactResponseSchema>

export const eventTriggerTypeSchema = z.enum(['activity', 'tag']).meta({
  description: 'Type of trigger event',
  example: 'activity',
  id: 'EventTriggerType',
})

export type EventTriggerType = z.infer<typeof eventTriggerTypeSchema>

export const eventProbabilityBodySchema = z
  .object({
    lag_windows: z
      .array(z.string())
      .optional()
      .meta({ description: 'Time windows to analyze', example: ['12h', '24h', '36h', '48h'] }),
    outcome_pattern: matchPatternSchema.meta({
      description: 'Regex pattern for outcome tag',
      example: 'painkiller|headache',
    }),
    period_days: periodDaysInputSchema
      .optional()
      .meta({ description: 'Days to analyze (default 365)', example: 365 }),
    trigger_type: eventTriggerTypeSchema,
    trigger_value: z
      .string()
      .meta({ description: 'Trigger activity type or tag pattern', example: 'exercise' }),
  })
  .meta({ id: 'EventProbabilityBody' })

export type EventProbabilityBody = z.infer<typeof eventProbabilityBodySchema>

export const lagWindowResultSchema = z
  .object({
    occurrences: z.number().int(),
    probability: z.number().meta({ description: 'P(outcome | trigger)' }),
    relative_risk: z.number().meta({ description: 'Risk ratio compared to baseline' }),
  })
  .meta({ id: 'LagWindowResult' })

export type LagWindowResult = z.infer<typeof lagWindowResultSchema>

export const eventProbabilityDataSchema = z
  .object({
    baseline: z.object({
      description: z.string(),
      probability: z.number(),
    }),
    outcome: z.object({
      pattern: z.string(),
      type: z.literal('tag'),
    }),
    period: z.object({
      end: z.string(),
      start: z.string(),
    }),
    post_trigger: z.record(z.string(), lagWindowResultSchema).meta({
      description: 'Probability for each lag window',
    }),
    sample_size: z.object({
      days_analyzed: z.number().int(),
      outcome_events: z.number().int(),
      trigger_events: z.number().int(),
    }),
    statistical_significance: z.object({
      chi_squared: z.number().nullable(),
      p_value: z.number().nullable(),
    }),
    trigger: z.object({
      type: eventTriggerTypeSchema,
      value: z.string(),
    }),
  })
  .meta({ id: 'EventProbabilityData' })

export type EventProbabilityData = z.infer<typeof eventProbabilityDataSchema>

export const eventProbabilityResponseSchema = createDataResponseSchema(eventProbabilityDataSchema).meta({
  id: 'EventProbabilityResponse',
})

export type EventProbabilityResponse = z.infer<typeof eventProbabilityResponseSchema>

export const nutrientKeySchema = z.enum(['calories', 'protein', 'carbs', 'fat', 'fiber']).meta({
  description: 'Nutrient with a per-day meal total',
  example: 'carbs',
  id: 'NutrientKey',
})

export type NutrientKey = z.infer<typeof nutrientKeySchema>

/** Threshold that turns a numeric value into a discrete event. */
export const thresholdSpecSchema = z
  .object({
    op: z.enum(['gt', 'gte', 'lt', 'lte']).meta({ description: 'Comparison operator' }),
    value: z.number().meta({ description: 'Threshold value' }),
  })
  .meta({ id: 'ThresholdSpec' })

export type ThresholdSpec = z.infer<typeof thresholdSpecSchema>

export const triggerConditionTypeSchema = z
  .enum(['activity', 'tag', 'productivity_category', 'productivity_app', 'nutrition', 'people'])
  .meta({
    description:
      'Type of trigger event. nutrition and people are daily values (grams or kcal; minutes with people, overlapping activities counted once) turned into an event by threshold, and need an "event" outcome.',
    example: 'tag',
    id: 'TriggerConditionType',
  })

export type TriggerConditionType = z.infer<typeof triggerConditionTypeSchema>

export const triggerConditionSchema = z
  .object({
    min_count: z.number().int().optional().meta({
      description:
        'Minimum occurrences within the window (default: 1). In event-outcome mode (day-granular) this counts distinct days with the event, not raw occurrences.',
      example: 3,
    }),
    nutrient: nutrientKeySchema.optional().meta({ description: 'Nutrient to use when type is "nutrition"' }),
    pattern: matchPatternSchema.optional().meta({
      description:
        'Pattern to match (regex for tags, exact match for activity types). Omit for nutrition and people triggers.',
      example: 'meditation',
    }),
    person_id: z.string().uuid().optional().meta({
      description:
        "Person to use when type is 'people'; omit for time with anyone. A person merged into another reads as the one kept; an unknown or deleted person is refused.",
    }),
    threshold: thresholdSpecSchema.optional().meta({
      description:
        'Threshold turning a daily value into a trigger (default: value > 0). For people the value is minutes, e.g. { op: "gte", value: 60 } for at least an hour.',
    }),
    type: triggerConditionTypeSchema,
    window_days: z.number().int().optional().meta({
      description: 'Rolling window in days for counting occurrences (default: 1)',
      example: 7,
    }),
  })
  .meta({ id: 'TriggerCondition' })

export type TriggerCondition = z.infer<typeof triggerConditionSchema>

export const tagOutcomeSchema = z
  .object({
    pattern: matchPatternSchema.meta({
      description: 'Regex pattern for outcome tag',
      example: 'headache|migraine',
    }),
    type: z.literal('tag'),
  })
  .meta({ id: 'TagOutcome' })

export type TagOutcome = z.infer<typeof tagOutcomeSchema>

export const metricOutcomeSchema = z
  .object({
    aggregation: z
      .enum(['mean', 'min', 'max', 'last'])
      .optional()
      .meta({ description: 'Aggregation method (default: mean)' }),
    metric: z
      .string()
      .meta({ description: 'Metric name (e.g., weight, body_fat, hrv_rmssd)', example: 'weight' }),
    type: z.literal('metric'),
  })
  .meta({ id: 'MetricOutcome' })

export type MetricOutcome = z.infer<typeof metricOutcomeSchema>

export const productivityOutcomeSchema = z
  .object({
    app: matchPatternSchema
      .optional()
      .meta({ description: 'Specific app to measure time in', example: 'vscode' }),
    category: matchPatternSchema.optional().meta({
      description: 'Category to measure time in',
      example: 'Software Development',
    }),
    type: z.literal('productivity'),
  })
  .meta({ id: 'ProductivityOutcome' })

export type ProductivityOutcome = z.infer<typeof productivityOutcomeSchema>

/**
 * Event outcome schema — treats outcome entries as discrete onsets rather than
 * averaging them. Designed for presence-only metrics (e.g. headache) where a
 * row only exists on "bad" days. See issue #792.
 */
export const eventOutcomeSchema = z
  .object({
    collapse_gap_days: z.number().int().optional().meta({
      description: 'Consecutive event days within this gap collapse into one onset (default: 3)',
      example: 3,
    }),
    metric: z.string().optional().meta({
      description: 'Metric name when source is "metric" (e.g. headache)',
      example: 'headache',
    }),
    pattern: matchPatternSchema.optional().meta({
      description: 'Regex for the outcome tag when source is "tag"',
      example: 'migraine',
    }),
    source: z
      .enum(['metric', 'tag'])
      .meta({ description: 'Where outcome events come from', example: 'metric' }),
    threshold: thresholdSpecSchema
      .optional()
      .meta({ description: 'Value threshold defining an event (default: value > 0)' }),
    type: z.literal('event'),
  })
  .meta({ id: 'EventOutcome' })

export type EventOutcome = z.infer<typeof eventOutcomeSchema>

export const outcomeConfigSchema = z.discriminatedUnion('type', [
  tagOutcomeSchema,
  metricOutcomeSchema,
  productivityOutcomeSchema,
  eventOutcomeSchema,
])

export type OutcomeConfig = z.infer<typeof outcomeConfigSchema>

export const denominatorSchema = z.enum(['known', 'all']).meta({
  description:
    'Which days form the denominator: "known" = days where outcome status is known (default), "all" = every day in the window',
  example: 'known',
  id: 'CorrelationDenominator',
})

export type CorrelationDenominator = z.infer<typeof denominatorSchema>

export const MAX_CORRELATION_TRIGGERS = 20

export const genericCorrelationBodySchema = z
  .object({
    denominator: denominatorSchema.optional().meta({
      description: 'Denominator universe for event outcomes (default: known)',
    }),
    lag_windows: z
      .array(z.string())
      .optional()
      .meta({
        description: 'Time windows to analyze (e.g., ["12h", "24h", "7d"])',
        example: ['24h', '48h', '7d'],
      }),
    include_flagged: includeFlaggedBodySchema,
    outcome: outcomeConfigSchema.meta({ description: 'Outcome to measure' }),
    period_days: periodDaysInputSchema.optional().meta({
      description: 'Days to analyze (default: 90). Ignored when period_start is given.',
      example: 90,
    }),
    period_end: z.string().optional().meta({
      description: 'Inclusive end of the analysis regime (YYYY-MM-DD, default: today)',
      example: '2024-12-31',
    }),
    period_start: z.string().optional().meta({
      description: 'Inclusive start of the analysis regime (YYYY-MM-DD). Scopes to a behavioural era.',
      example: '2019-09-28',
    }),
    triggers: z.array(triggerConditionSchema).min(1).max(MAX_CORRELATION_TRIGGERS).meta({
      description: 'Trigger conditions (all must be satisfied for a match)',
    }),
  })
  .meta({ id: 'GenericCorrelationBody' })

export type GenericCorrelationBody = z.infer<typeof genericCorrelationBodySchema>

export const tagLagResultSchema = z
  .object({
    occurrences: z.number().int(),
    probability: z.number().meta({ description: 'P(outcome | trigger)' }),
    relative_risk: z.number().meta({ description: 'Risk ratio compared to baseline' }),
  })
  .meta({ id: 'GenericTagLagResult' })

const genericBinCountSchema = z.number().int().optional().meta({
  description:
    'Number of 5-minute bins the mean and stddev are taken over; present only for a time-weighted outcome metric',
})

const genericSampleCountSchema = z.number().int().meta({ description: 'Number of raw samples pooled' })

export const metricLagResultSchema = z
  .object({
    bin_count: genericBinCountSchema,
    delta_from_baseline: z.number().nullable().meta({ description: 'Difference from baseline mean' }),
    mean: z
      .number()
      .nullable()
      .meta({ description: `Mean value in the lag window. ${timeWeightedAveragesNote}` }),
    sample_count: genericSampleCountSchema,
    stddev: z.number().nullable().meta({ description: 'Standard deviation' }),
  })
  .meta({ id: 'MetricLagResult' })

export const productivityLagResultSchema = z
  .object({
    avg_minutes_per_day: z.number().meta({ description: 'Average minutes per day' }),
    delta_from_baseline: z.number().nullable().meta({ description: 'Difference from baseline' }),
    total_minutes: z.number().meta({ description: 'Total minutes in the lag window' }),
  })
  .meta({ id: 'ProductivityLagResult' })

export const genericLagResultSchema = z.union([
  tagLagResultSchema,
  metricLagResultSchema,
  productivityLagResultSchema,
])

export type GenericLagResult = z.infer<typeof genericLagResultSchema>

export const tagBaselineSchema = z
  .object({
    description: z.string(),
    probability: z.number(),
  })
  .meta({ id: 'TagBaseline' })

export const metricBaselineSchema = z
  .object({
    bin_count: genericBinCountSchema,
    mean: z.number().nullable(),
    sample_count: genericSampleCountSchema,
    stddev: z.number().nullable(),
  })
  .meta({ id: 'MetricBaseline' })

export const productivityBaselineSchema = z
  .object({
    avg_minutes_per_day: z.number(),
    total_minutes: z.number(),
  })
  .meta({ id: 'ProductivityBaseline' })

export const genericBaselineSchema = z.union([
  tagBaselineSchema,
  metricBaselineSchema,
  productivityBaselineSchema,
])

export type GenericBaseline = z.infer<typeof genericBaselineSchema>

/**
 * Exposure-corrected result for a single lag window (event-outcome mode).
 * Reports the reverse conditional P(recent trigger | onset) as the headline,
 * beside the base rate, relative risk + 95% CI, and a significance test.
 */
export const lagExposureResultSchema = z
  .object({
    base_rate: z.number().meta({ description: 'P(a known day is exposed to a recent trigger)' }),
    chi_squared: z.number().nullable().meta({ description: 'Chi-squared statistic (null if Fisher used)' }),
    ci_high: z.number().nullable().meta({ description: 'Upper bound of the 95% CI for relative risk' }),
    ci_low: z.number().nullable().meta({ description: 'Lower bound of the 95% CI for relative risk' }),
    exposed_days: z.number().int().meta({ description: 'Known days within lag of a trigger' }),
    expected_onsets_exposed: z
      .number()
      .meta({ description: 'Onsets expected to be exposed under the base rate' }),
    known_days: z.number().int().meta({ description: 'Known-day denominator size' }),
    lag: z.string().meta({ description: 'Lag window label' }),
    lag_days: z.number().int().meta({ description: 'Lag window length in days' }),
    onsets: z.number().int().meta({ description: 'Onset count after collapsing' }),
    onsets_exposed: z.number().int().meta({ description: 'Onsets that were exposed to a recent trigger' }),
    p_value: z
      .number()
      .meta({ description: 'Raw two-sided p-value for this lag, not corrected for the other lags' }),
    p_value_adjusted: z.number().meta({
      description:
        'Benjamini–Hochberg adjusted p-value over the lags of this analysis (see comparisons): compare this, not p_value, with 0.05',
    }),
    relative_risk: z.number().nullable().meta({ description: 'Onset rate exposed vs unexposed' }),
    reverse_conditional: z.number().meta({ description: 'P(recent trigger | onset) — the headline' }),
    risk_difference: z.number().meta({ description: 'Onset rate difference (exposed minus unexposed)' }),
    test: z.enum(['chi_squared', 'fisher']).meta({ description: 'Significance test used' }),
    unexposed_days: z.number().int().meta({ description: 'Known days not within lag of a trigger' }),
  })
  .meta({ id: 'LagExposureResult' })

export type LagExposureResultData = z.infer<typeof lagExposureResultSchema>

/** Event-outcome analysis block (present when outcome.type === 'event'). */
export const eventOutcomeDataSchema = z
  .object({
    collapse_gap_days: z.number().int(),
    comparisons: z
      .number()
      .int()
      .meta({ description: 'How many lags were tested: the family p_value_adjusted is adjusted over' }),
    denominator: denominatorSchema,
    known_days: z.number().int().meta({ description: 'Known-day denominator size' }),
    onsets: z.number().int().meta({ description: 'Onset count after collapsing' }),
    outcome_days: z.number().int().meta({ description: 'Raw outcome-day count before collapsing' }),
    per_lag: z.array(lagExposureResultSchema).meta({ description: 'Exposure result per lag window' }),
    trigger_days: z.number().int().meta({ description: 'Days all trigger conditions were met' }),
  })
  .meta({ id: 'EventOutcomeData' })

export type EventOutcomeData = z.infer<typeof eventOutcomeDataSchema>

export const genericCorrelationDataSchema = z
  .object({
    baseline: genericBaselineSchema.meta({ description: 'Baseline statistics (periods without triggers)' }),
    event_outcome: eventOutcomeDataSchema
      .optional()
      .meta({ description: 'Exposure-corrected analysis (present when outcome.type === "event")' }),
    flagged_exclusion: flaggedExclusionSchema.optional(),
    outcome: outcomeConfigSchema.meta({ description: 'Outcome configuration' }),
    period: z.object({
      days: z.number().int(),
      end: z.string(),
      start: z.string(),
    }),
    post_trigger: z.record(z.string(), genericLagResultSchema).meta({
      description: 'Results for each lag window',
    }),
    statistical_significance: z.object({
      chi_squared: z.number().nullable(),
      p_value: z.number().nullable(),
    }),
    triggers: z.array(triggerConditionSchema).meta({ description: 'Trigger conditions used' }),
    windows_matched: z
      .number()
      .int()
      .meta({ description: 'Number of windows where all conditions were met' }),
  })
  .meta({ id: 'GenericCorrelationData' })

export type GenericCorrelationData = z.infer<typeof genericCorrelationDataSchema>

export const genericCorrelationResponseSchema = createDataResponseSchema(genericCorrelationDataSchema).meta({
  id: 'GenericCorrelationResponse',
})

export type GenericCorrelationResponse = z.infer<typeof genericCorrelationResponseSchema>

const impactExtraMetricsInputSchema = z
  .array(z.string())
  .max(MAX_IMPACT_EXTRA_METRICS)
  .optional()
  .meta({ description: IMPACT_EXTRA_METRICS_DESCRIPTION, example: ['body_battery', 'respiratory_rate'] })

/** Activity impact MCP input schema (typed numbers instead of query strings) */
export const activityImpactInputSchema = z
  .object({
    activity: z.string().meta({
      description:
        'The activity or tag name to analyze (e.g., "gym", "coffee", "meditation"); for meal_sensitivity the sensitivity flag id',
    }),
    activity_type: activityImpactTypeSchema.meta({ description: 'Type of activity to search for' }),
    breakdown: impactDimensionSchema.optional(),
    control: impactControlModeSchema.optional(),
    duration_buckets: z
      .array(z.number().int())
      .optional()
      .meta({
        description: `Ascending limits in minutes for the duration dimension (1-1440, at most ${MAX_IMPACT_BUCKET_LIMITS}); n limits give n + 1 buckets. Defaults to [${DEFAULT_IMPACT_DURATION_BUCKETS.join(', ')}].`,
        example: [15, 30, 60],
      }),
    end: iso8601DateTimeSchema.optional().meta({
      description:
        'End of a fixed period to analyse (ISO 8601, exclusive). Give with start; replaces period_days.',
    }),
    filters: z
      .array(impactFilterSchema)
      .max(MAX_IMPACT_FILTERS)
      .optional()
      .meta({
        description:
          'Keep only the sessions passing every filter; a session passes a filter when it has any of its keys. Sessions and their windows are formed before filtering.',
        example: [{ dimension: 'duration', keys: ['15-30', '30-60'] }],
      }),
    field_groups: z
      .array(z.string().min(1).max(MAX_IMPACT_FIELD_GROUP_LENGTH))
      .max(MAX_IMPACT_FIELD_GROUPS)
      .optional()
      .meta({
        description: `Words (1-${MAX_IMPACT_FIELD_GROUPS}, each at most ${MAX_IMPACT_FIELD_GROUP_LENGTH} characters) to group a data-field breakdown by; needs breakdown=field:<path>. Each word is a group of the sessions with a value that contains it, ignoring case and accents; sessions with a value containing none of the words are in ${IMPACT_OTHER_KEY}, sessions with no value in ${IMPACT_NO_VALUE_KEY}. A session counts under every group it matches. Groups come in the order given.`,
        example: ['flow', 'yin'],
      }),
    include_dimensions: z.boolean().optional().meta({
      description: 'List the dimensions available for breakdown and filters, with group keys and counts',
    }),
    include_flagged: includeFlaggedBodySchema,
    match: activityImpactMatchSchema.optional(),
    metrics: impactExtraMetricsInputSchema,
    period_days: periodDaysInputSchema
      .optional()
      .meta({ description: 'Number of days to analyze. Defaults to 90.' }),
    start: iso8601DateTimeSchema.optional().meta({
      description:
        'Start of a fixed period to analyse (ISO 8601, inclusive). Give with end; replaces period_days.',
    }),
    time_buckets: z
      .array(z.number().int())
      .optional()
      .meta({
        description: `Ascending local hours (0-23, at most ${MAX_IMPACT_BUCKET_LIMITS}) splitting the day for the time_of_day dimension; the last bucket wraps to the first. Defaults to [${DEFAULT_IMPACT_TIME_BUCKETS.join(', ')}].`,
        example: [6, 22],
      }),
    window_minutes: z
      .number()
      .int()
      .min(10)
      .max(1440)
      .optional()
      .meta({ description: 'Minutes to analyze before/after the activity (10-1440). Defaults to 30.' }),
  })
  .meta({ id: 'ActivityImpactInput' })

export type ActivityImpactInput = z.infer<typeof activityImpactInputSchema>

/** Event probability MCP input schema (typed numbers instead of query strings) */
export const eventProbabilityInputSchema = z
  .object({
    lag_windows: z.array(z.string()).optional().meta({
      description:
        'Time windows to analyze (e.g., ["12h", "24h", "36h", "48h"]). Uses hours (h) or days (d).',
    }),
    outcome_pattern: matchPatternSchema.meta({
      description: 'Regex pattern for outcome tags (e.g., "headache|migraine", "good_sleep")',
    }),
    period_days: periodDaysInputSchema
      .optional()
      .meta({ description: 'Number of days to analyze. Defaults to 365.' }),
    trigger_type: eventTriggerTypeSchema.meta({ description: 'Type of trigger event' }),
    trigger_value: z
      .string()
      .meta({ description: 'Trigger activity type or tag pattern (e.g., "exercise", "gym", "coffee")' }),
  })
  .meta({ id: 'EventProbabilityInput' })

export type EventProbabilityInput = z.infer<typeof eventProbabilityInputSchema>

export const hrvCorrelationInputSchema = z
  .object({
    context_metric: hrvContextMetricSchema
      .optional()
      .meta({ description: 'Autonomic metric to correlate against (default: hrv_rmssd)' }),
    include_flagged: includeFlaggedBodySchema,
    metrics: impactExtraMetricsInputSchema,
    period_days: periodDaysInputSchema
      .optional()
      .meta({ description: 'Number of days to analyze. Defaults to 30.' }),
    window_minutes: z.number().int().min(10).max(1440).optional().meta({
      description:
        'Minutes before and after each occurrence for the *_effect fields (10-1440). Defaults to 30.',
    }),
  })
  .meta({ id: 'HrvCorrelationInput' })

export type HrvCorrelationInput = z.infer<typeof hrvCorrelationInputSchema>

export const impactMetricSchema = z
  .object({
    coverage_hours_per_day: z.number().meta({
      description:
        'Median hours of the day covered by data (15-minute slots with at least one sample, divided by 4), over the days of the period that have data',
      example: 23.5,
    }),
    label: z.string().meta({ description: 'Display name', example: 'Body Battery' }),
    metric: z.string().meta({ description: 'Metric name, as given to the metrics parameter' }),
    samples_per_day: z.number().int().meta({
      description: 'Median number of samples per day, over the days of the period that have data',
    }),
    unit: z.string().nullable().meta({ description: 'Unit of the values, when known' }),
  })
  .meta({
    description:
      'A metric recorded around the clock (at least every 15 minutes for half of the day on most days), so there is data before and after a session for the activity-impact analysis',
    id: 'ImpactMetricOption',
  })

export type ImpactMetricOption = z.infer<typeof impactMetricSchema>

export const impactMetricsQuerySchema = z
  .object({
    period_days: periodDaysQuerySchema
      .optional()
      .meta({ description: 'Number of days to look at (default 30)', example: '30' }),
  })
  .meta({ id: 'ImpactMetricsQuery' })

export type ImpactMetricsQuery = z.infer<typeof impactMetricsQuerySchema>

export const impactMetricsDataSchema = z
  .object({
    metrics: z.array(impactMetricSchema).meta({
      description: 'Sorted by coverage_hours_per_day, then samples_per_day, best covered first',
    }),
  })
  .meta({ id: 'ImpactMetricsData' })

export type ImpactMetricsData = z.infer<typeof impactMetricsDataSchema>

export const impactMetricsResponseSchema = createDataResponseSchema(impactMetricsDataSchema).meta({
  id: 'ImpactMetricsResponse',
})

export type ImpactMetricsResponse = z.infer<typeof impactMetricsResponseSchema>

export const impactMetricsInputSchema = z
  .object({
    period_days: periodDaysInputSchema
      .optional()
      .meta({ description: 'Number of days to look at. Defaults to 30.' }),
  })
  .meta({ id: 'ImpactMetricsInput' })

export type ImpactMetricsInput = z.infer<typeof impactMetricsInputSchema>

export const correlationSelectorKinds = ['selectors', 'impact_metrics'] as const

export const listCorrelationSelectorsToolSchema = z
  .object({
    kind: z.enum(correlationSelectorKinds).optional().meta({
      description:
        'selectors (default): the dimensions to correlate; impact_metrics: the metrics an activity-impact analysis can take',
    }),
    period_days: impactMetricsInputSchema.shape.period_days.meta({
      description: 'Only for impact_metrics: number of days to look at (default 30)',
    }),
  })
  .meta({
    description: 'Input for listing what can be correlated over MCP',
    id: 'ListCorrelationSelectorsToolInput',
  })

/** A data dimension that resolves to events and a daily series. */
export const selectorSchema = z
  .discriminatedUnion('kind', [
    z.object({
      kind: z.literal('tag'),
      pattern: z.string().meta({ description: 'Regex matched against activity_type' }),
    }),
    z.object({
      kind: z.literal('activity'),
      measure: z
        .enum(['count', 'duration_min'])
        .optional()
        .meta({ description: 'Daily measure (default: count)' }),
      pattern: z.string().meta({ description: 'Regex matched against activity_type' }),
    }),
    z.object({
      agg: z.enum(['avg', 'sum']).optional().meta({ description: 'Daily aggregation (default: avg)' }),
      kind: z.literal('metric'),
      metric: z.string().meta({ description: 'Metric name', example: 'sleep_score' }),
      threshold: thresholdSpecSchema.optional(),
    }),
    z.object({
      kind: z.literal('nutrition'),
      nutrient: nutrientKeySchema,
      threshold: thresholdSpecSchema.optional(),
    }),
    z.object({
      kind: z.enum(['productivity_category', 'productivity_app']),
      pattern: z.string().meta({ description: 'Regex matched against category/app' }),
    }),
    z.object({
      flag: z
        .string()
        .meta({ description: 'Sensitivity flag id (see list_correlation_selectors sensitivities)' }),
      kind: z.literal('sensitivity'),
      threshold: thresholdSpecSchema.optional(),
    }),
    z.object({
      kind: z.literal('people'),
      person_id: z.string().uuid().optional().meta({
        description:
          'Person id (see list_correlation_selectors people); absent for the time with anyone. A person merged into another reads as the one kept; an unknown or deleted person is refused',
      }),
      threshold: thresholdSpecSchema.optional(),
    }),
  ])
  .meta({ id: 'CorrelationSelector' })

export type CorrelationSelector = z.infer<typeof selectorSchema>

export const hasMatchPatternWithinLimit = (selector: CorrelationSelector): boolean =>
  !('pattern' in selector) || selector.pattern.length <= MAX_MATCH_PATTERN_LENGTH

export const MATCH_PATTERN_TOO_LONG = `A selector pattern may have at most ${MAX_MATCH_PATTERN_LENGTH} characters`

/**
 * `selectorSchema` for a request; that one also parses stored and federated articles, so it has no
 * limit. A pipe, as a refined copy would lose the reference to `CorrelationSelector` in the OpenAPI
 * document.
 */
const selectorInputSchema = selectorSchema.pipe(
  z.custom<CorrelationSelector>((value) => hasMatchPatternWithinLimit(value as CorrelationSelector), {
    message: MATCH_PATTERN_TOO_LONG,
  }),
)

/**
 * The names a published selector reads by, by id: the sensitivity flags' and the people's. Resolved
 * at read time and never stored; an id missing here reads generically.
 */
export interface SelectorNames {
  flag_names?: Record<string, string>
  person_names?: Record<string, string>
}

/** The name `names` holds for a sensitivity or a one-person people selector, if any. */
export const selectorName = (
  selector: CorrelationSelector,
  names: SelectorNames = {},
): string | undefined => {
  if (selector.kind === 'sensitivity') return names.flag_names?.[selector.flag]
  if (selector.kind === 'people' && selector.person_id) return names.person_names?.[selector.person_id]
  return undefined
}

/**
 * Short axis label for a selector, including its unit where known. Shared single
 * source for the correlation scatter axes on the web (Explore + article blocks)
 * and the backend server-side scatter renderer (article-block PNGs), so an axis
 * reads the same in-app and in a federated/exported image.
 */
export const describeSelectorAxis = (selector: CorrelationSelector, name?: string): string => {
  if (selector.kind === 'sensitivity') return `Meals with ${name || 'a sensitivity flag'} (count)`
  if (selector.kind === 'people') {
    return selector.person_id ? `Time with ${name || 'a person'} (min)` : 'Time with people (min)'
  }
  return describeDataAxis(selector)
}

const describeDataAxis = (
  selector: Exclude<CorrelationSelector, { kind: 'sensitivity' } | { kind: 'people' }>,
): string => {
  switch (selector.kind) {
    case 'metric': {
      if (!isValidMetric(selector.metric)) return selector.metric || 'metric'
      const unit = metricUnits[selector.metric]
      return unit ? `${selector.metric} (${unit})` : selector.metric
    }
    case 'nutrition':
      return `${selector.nutrient} (${selector.nutrient === 'calories' ? 'kcal' : 'g'})`
    case 'activity':
      return `${selector.pattern || 'activity'} (${selector.measure === 'duration_min' ? 'min' : 'count'})`
    case 'productivity_category':
    case 'productivity_app':
      return `${selector.pattern || 'productivity'} (min)`
    case 'tag':
    default:
      return `${selector.pattern || 'tag'} (count)`
  }
}

/** An ordinary-least-squares fit `y = slope·x + intercept`. */
export interface RegressionLine {
  slope: number
  intercept: number
}

/**
 * Ordinary least-squares fit `y = slope·x + intercept`, or null when undefined
 * (fewer than 2 points, mismatched lengths, or zero x-variance). Shared by the
 * web and backend correlation scatter renderers.
 */
export const linearRegression = (xs: number[], ys: number[]): RegressionLine | null => {
  const n = xs.length
  if (n < 2 || xs.length !== ys.length) return null
  let sx = 0
  let sy = 0
  let sxx = 0
  let sxy = 0
  for (let i = 0; i < n; i++) {
    sx += xs[i]
    sy += ys[i]
    sxx += xs[i] * xs[i]
    sxy += xs[i] * ys[i]
  }
  const denom = n * sxx - sx * sx
  if (denom === 0) return null
  const slope = (n * sxy - sx * sy) / denom
  return { intercept: (sy - slope * sx) / n, slope }
}

export const nutritionCompletenessSchema = z.enum(['all', 'complete_only']).meta({
  description:
    "How to treat partial nutrition days: 'all' keeps every known day; 'complete_only' drops days without real macros (flag-only), and for a sensitivity selector the days not marked 'meal log completed'. n_complete is reported either way.",
  id: 'NutritionCompleteness',
})

export type NutritionCompleteness = z.infer<typeof nutritionCompletenessSchema>

export const continuousCorrelationBodySchema = z
  .object({
    include_flagged: includeFlaggedBodySchema,
    lag_days: z.number().int().optional().meta({
      description: 'Days the outcome lags the trigger (default: 0)',
      example: 1,
    }),
    nutrition_completeness: nutritionCompletenessSchema
      .optional()
      .meta({ description: 'Filter for partial nutrition days (default: all)' }),
    outcome: selectorInputSchema.meta({ description: 'Outcome dimension' }),
    period_days: periodDaysInputSchema.optional().meta({ description: 'Days to analyze (default: 90)' }),
    period_end: z.string().optional().meta({ description: 'Inclusive regime end (YYYY-MM-DD)' }),
    period_start: z.string().optional().meta({ description: 'Inclusive regime start (YYYY-MM-DD)' }),
    trigger: selectorInputSchema.meta({ description: 'Trigger / predictor dimension' }),
  })
  .meta({ id: 'ContinuousCorrelationBody' })

export type ContinuousCorrelationBody = z.infer<typeof continuousCorrelationBodySchema>

export const alignedPointSchema = z
  .object({
    date: z.string(),
    outcome: z.number(),
    trigger: z.number(),
  })
  .meta({ id: 'AlignedPoint' })

/** Welch two-sample t-test result. */
export const welchResultSchema = z
  .object({
    df: z.number().meta({ description: 'Welch–Satterthwaite degrees of freedom' }),
    p_value: z.number().meta({ description: 'Two-sided p-value' }),
    t: z.number().meta({ description: 't statistic (positive when present-group mean is higher)' }),
  })
  .meta({ id: 'WelchResult' })

export const mannWhitneyResultSchema = z
  .object({
    p_value: z.number().meta({ description: 'Two-sided p-value (normal approximation)' }),
    rank_biserial: z.number().meta({
      description: 'Rank-biserial effect size in [-1, 1] (positive when present tends to exceed absent)',
    }),
    u: z.number().meta({ description: 'U statistic for the present group' }),
  })
  .meta({ id: 'MannWhitneyResult' })

/**
 * Present-vs-absent comparison of a continuous outcome for a binary/presence
 * trigger — group means, their difference, effect size and group-difference
 * tests. Answers "how much does X change Y?" where a Pearson r on a 0/1 trigger
 * would mislead.
 */
export const groupComparisonSchema = z
  .object({
    cohens_d: z.number().nullable().meta({ description: "Cohen's d (pooled SD)" }),
    difference: z.number().nullable().meta({ description: 'mean_with − mean_without' }),
    mann_whitney: mannWhitneyResultSchema.nullable(),
    mean_with: z.number().nullable().meta({ description: 'Mean outcome on days the trigger was present' }),
    mean_without: z.number().nullable().meta({ description: 'Mean outcome on days the trigger was absent' }),
    n_with: z.number().int().meta({ description: 'Days the trigger was present (value > 0)' }),
    n_without: z.number().int().meta({ description: 'Days the trigger was absent (value 0)' }),
    trigger_is_binary: z.boolean().meta({ description: 'True when every aligned trigger value is 0 or 1' }),
    welch: welchResultSchema.nullable(),
  })
  .meta({ id: 'GroupComparison' })

export type GroupComparison = z.infer<typeof groupComparisonSchema>

export const continuousCorrelationDataSchema = z
  .object({
    group_comparison: groupComparisonSchema
      .nullable()
      .meta({ description: 'Present-vs-absent group comparison; null when there is no split to compare' }),
    flagged_exclusion: flaggedExclusionSchema.optional(),
    lag_days: z.number().int(),
    n: z.number().int().meta({ description: 'Number of aligned day pairs' }),
    n_complete: z.number().int().nullable().meta({
      description:
        "Of the n aligned pairs, how many are complete on every nutrition or sensitivity side (nutrition: a real logged value; sensitivity: a day marked 'meal log completed'); null when neither side is either",
    }),
    outcome: selectorSchema,
    pearson: z.number().nullable().meta({ description: 'Pearson correlation (-1..1)' }),
    pearson_p: z
      .number()
      .nullable()
      .meta({ description: 'Two-sided p-value for the Pearson correlation (null when not estimable)' }),
    period: z.object({ days: z.number().int(), end: z.string(), start: z.string() }),
    series: z.array(alignedPointSchema).meta({ description: 'Aligned daily points for plotting' }),
    spearman: z.number().nullable().meta({ description: 'Spearman rank correlation (-1..1)' }),
    trigger: selectorSchema,
  })
  .meta({ id: 'ContinuousCorrelationData' })

export type ContinuousCorrelationData = z.infer<typeof continuousCorrelationDataSchema>

export const continuousCorrelationResponseSchema = createDataResponseSchema(
  continuousCorrelationDataSchema,
).meta({ id: 'ContinuousCorrelationResponse' })

export type ContinuousCorrelationResponse = z.infer<typeof continuousCorrelationResponseSchema>

export const selectorOptionSchema = z
  .object({
    label: z.string().meta({ description: 'Human-readable label' }),
    value: z.string().meta({ description: 'Selector value (metric name, pattern, nutrient, ...)' }),
  })
  .meta({ id: 'SelectorOption' })

export const correlationSelectorsDataSchema = z
  .object({
    activity_types: z.array(selectorOptionSchema),
    metrics: z.array(selectorOptionSchema),
    nutrients: z.array(selectorOptionSchema),
    productivity_categories: z.array(selectorOptionSchema),
    people: z.array(selectorOptionSchema).meta({
      description:
        'Time with people: the first entry (value "") is the time with anyone (a people selector without person_id), then one per live, non-archived person with a linked activity (value is the person id)',
    }),
    sensitivities: z.array(selectorOptionSchema).meta({
      description: 'Sensitivity flags: value is the flag id for a sensitivity selector, label its name',
    }),
    tags: z.array(selectorOptionSchema),
  })
  .meta({ id: 'CorrelationSelectorsData' })

export type CorrelationSelectorsData = z.infer<typeof correlationSelectorsDataSchema>

export const correlationSelectorsResponseSchema = createDataResponseSchema(
  correlationSelectorsDataSchema,
).meta({ id: 'CorrelationSelectorsResponse' })

export type CorrelationSelectorsResponse = z.infer<typeof correlationSelectorsResponseSchema>
