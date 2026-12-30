import { z } from 'zod'

import { activityMeasureSchema, recordMeasures } from './activity-measures.ts'
import { chartFilterFieldSchema, chartLookbackAllTimeNote, PEOPLE_BREAKDOWN_NOTE } from './chart-data.ts'
import { activityTypeSchema, baseResponseSchema, dataFieldPathSchema, queryBooleanSchema } from './common.ts'
import { activityImpactTypeSchema } from './correlations.ts'
import { JOURNAL_BREAKDOWN_NOTE, journalChartFilterShape } from './journal-chart.ts'
import { mediaPlaySourceSchema } from './media.ts'
import { ianaTimezoneSchema } from './timezone.ts'
import { trendMeasureShape, trendMissingDaysSchema } from './trends.ts'

export const builtinDashboardMetrics = [
  'hrv_7day',
  'hrv_30day',
  'rhr_7day',
  'rhr_30day',
  'sleep_score',
  'readiness_score',
  'resilience_score',
  'activity_score',
  'steps',
  'zone2_weekly',
  'weight',
  'body_fat',
  'hrv_sleep',
  'heart_rate',
  'hrv_rmssd',
  'resting_heart_rate',
  'hr_zone_2_sec',
  'spo2',
  'vo2_max',
  'calories_active',
  'calories_total',
  'distance',
  'floors_climbed',
  'cardiovascular_age',
  'fitness_age',
  'stress_level',
  'stress_high_sec',
  'recovery_high_sec',
  'body_battery',
  'training_readiness',
  'intensity_minutes',
  'hydration',
  'respiratory_rate',
  'strength_score',
  'strength_score_chest',
  'strength_score_shoulders',
  'strength_score_back',
  'strength_score_biceps',
  'strength_score_triceps',
  'strength_score_quadriceps',
  'strength_score_hamstrings',
  'strength_score_glutes',
  'ffmi',
  'ffmi_normalized',
  'fitness_score',
] as const

/** Dashboard metrics that are a view of a metric with a page of its own. */
export const underlyingDashboardMetrics: Readonly<Record<string, string>> = {
  hrv_7day: 'hrv_rmssd',
  hrv_30day: 'hrv_rmssd',
  rhr_7day: 'resting_heart_rate',
  rhr_30day: 'resting_heart_rate',
  zone2_weekly: 'hr_zone_2_sec',
}

export type BuiltinDashboardMetric = (typeof builtinDashboardMetrics)[number]

/**
 * Days a metric card summarises. HR zone metrics come back from the period
 * summary as one total for the whole window rather than a daily average, so
 * `zone2_weekly` asks for exactly the week it shows.
 */
export const metricCardLookbackDays = (metric: string): number => (metric === 'zone2_weekly' ? 7 : 30)

/** Any non-empty string, so custom metrics work too. */
export const dashboardMetricSchema = z.string().min(1).meta({
  description: 'Metric name (built-in or custom)',
})

export type DashboardMetric = z.infer<typeof dashboardMetricSchema>

export const metricCardConfigSchema = z
  .object({
    metric: dashboardMetricSchema.meta({ description: 'The metric to display' }),
    subtitle: z.string().optional().meta({ description: 'Optional subtitle text' }),
    title: z.string().min(1).meta({ description: 'Display title for the metric' }),
    trend_inverse: z.boolean().optional().meta({ description: 'If true, lower values are better' }),
    unit: z.string().optional().meta({ description: 'Unit label (e.g., "ms", "bpm")' }),
  })
  .meta({ id: 'MetricCardConfig' })

export type MetricCardConfig = z.infer<typeof metricCardConfigSchema>

export const sparklineCardConfigSchema = z
  .object({
    color: z.string().optional().meta({ description: 'Chart line color (CSS color)' }),
    lookback_days: z
      .number()
      .int()
      .positive()
      .optional()
      .meta({ description: 'Days of data to show in sparkline (default: 30)' }),
    metric: dashboardMetricSchema.meta({ description: 'The metric to display' }),
    title: z.string().optional().meta({ description: 'Display title for the metric' }),
  })
  .meta({ id: 'SparklineCardConfig' })

export type SparklineCardConfig = z.infer<typeof sparklineCardConfigSchema>

const chartLookbackDaysSchema = z.number().int().nonnegative()

/** The earliest `since` a chart accepts: older dates only make the trend query walk decades of empty days. */
export const chartSinceMin = '1970-01-01'

const chartSinceSchema = z.iso
  .date()
  .refine((since) => since >= chartSinceMin, { message: `since must be ${chartSinceMin} or later` })
  .optional()
  .meta({
    description:
      "Fixed start date (YYYY-MM-DD, the owner's calendar day, 1970-01-01 or later): the chart covers this date up to today; a later date than today starts today. When set it wins over lookback_days",
  })

export const trendChartConfigSchema = z
  .object({
    aggregation: z.enum(['count', 'sum', 'mean']).optional().meta({ description: 'Aggregation method' }),
    breakdown_fields: z
      .array(z.string())
      .optional()
      .meta({
        description: `Categorical data fields to break the series down by. ${PEOPLE_BREAKDOWN_NOTE} ${JOURNAL_BREAKDOWN_NOTE}`,
      }),
    masked_breakdown_fields: z.array(z.string()).optional().meta({
      description:
        'Subset of breakdown_fields whose values are masked (shown as A, B, C…) to public viewers of a shared board; list @people to show letters instead of names, @tags to show letters instead of tags',
    }),
    display_period: z
      .enum(['daily', 'weekly', 'monthly'])
      .optional()
      .meta({ description: 'Display period for rate' }),
    half_life_days: z.number().int().positive().optional().meta({ description: 'EMA half-life in days' }),
    lookback_days: chartLookbackDaysSchema
      .optional()
      .meta({ description: `Days of data to analyze; ${chartLookbackAllTimeNote}` }),
    missing_days: trendMissingDaysSchema.optional(),
    pattern: z
      .string()
      .min(1)
      .optional()
      .meta({ description: "Tag pattern (regex) or metric name; not used by the 'journal' source" }),
    since: chartSinceSchema,
    source_type: z
      .enum(['tag', 'metric', 'activity_type', 'journal'])
      .meta({ description: 'Data source type' }),
    tag_definition_id: z
      .string()
      .uuid()
      .optional()
      .meta({ description: 'Tag definition ID (alternative to pattern)' }),
    title: z.string().optional().meta({ description: 'Chart title' }),
    ...trendMeasureShape,
    ...journalChartFilterShape,
  })
  .meta({ id: 'TrendChartConfig' })

export const barChartConfigSchema = z
  .object({
    aggregation: z
      .enum(['count', 'sum', 'mean', 'max'])
      .optional()
      .meta({ description: 'Aggregation method' }),
    filter_field: chartFilterFieldSchema.optional().meta({
      description:
        'With measure: item path whose items are measured (sets.exercise), or a muscle-group path (sets.exercise.muscle_group) to measure the exercises training the muscle group in filter_value, weighted by recruitment (summed measures only)',
    }),
    filter_value: z.string().optional().meta({
      description:
        'With filter_field: the item value to keep, or a muscle group key (chest) with a muscle-group path',
    }),
    measure: activityMeasureSchema.optional().meta({
      description: 'For activity_type sources: chart this list-item measure instead of duration or count',
    }),
    breakdown_fields: z
      .array(z.string())
      .optional()
      .meta({
        description: `Categorical data fields to break the series down by. ${PEOPLE_BREAKDOWN_NOTE} ${JOURNAL_BREAKDOWN_NOTE}`,
      }),
    masked_breakdown_fields: z.array(z.string()).optional().meta({
      description:
        'Subset of breakdown_fields whose values are masked (shown as A, B, C…) to public viewers of a shared board; list @people to show letters instead of names, @tags to show letters instead of tags',
    }),
    bucket_size: z
      .enum(['1m', '5m', '15m', '1h', '1d', '1w', '1M'])
      .meta({ description: 'Time bucket size' }),
    lookback_days: chartLookbackDaysSchema.meta({
      description: `Days of data to display; ${chartLookbackAllTimeNote}`,
    }),
    pattern: z
      .string()
      .min(1)
      .optional()
      .meta({ description: "Tag pattern (regex) or metric name; not used by the 'journal' source" }),
    since: chartSinceSchema,
    source_type: z
      .enum(['tag', 'metric', 'productivity_category', 'activity_type', 'journal'])
      .meta({ description: 'Data source type' }),
    tag_definition_id: z
      .string()
      .uuid()
      .optional()
      .meta({ description: 'Tag definition ID (alternative to pattern)' }),
    title: z.string().optional().meta({ description: 'Chart title' }),
    ...journalChartFilterShape,
  })
  .meta({ id: 'BarChartConfig' })

export type BarChartConfig = z.infer<typeof barChartConfigSchema>

export type TrendChartConfig = z.infer<typeof trendChartConfigSchema>

const widgetOnlyFields = {
  breakdown_fields: true,
  lookback_days: true,
  masked_breakdown_fields: true,
  since: true,
  title: true,
} as const

export const combinedChartBarsLayerSchema = barChartConfigSchema
  .omit(widgetOnlyFields)
  .extend({ kind: z.literal('bars') })
  .meta({ description: 'Bars of a bar chart source', id: 'CombinedChartBarsLayer' })

export const combinedChartTrendLayerSchema = trendChartConfigSchema
  .omit(widgetOnlyFields)
  .extend({
    color: z.string().optional().meta({ description: 'Line color (CSS color)' }),
    kind: z.literal('trend'),
  })
  .meta({ description: 'A trend line of a trend chart source', id: 'CombinedChartTrendLayer' })

export const combinedChartLayerSchema = z
  .discriminatedUnion('kind', [combinedChartBarsLayerSchema, combinedChartTrendLayerSchema])
  .meta({
    description: 'One layer of a combined chart: a chart source without its own title, range or breakdown',
    id: 'CombinedChartLayer',
  })

export type CombinedChartLayer = z.infer<typeof combinedChartLayerSchema>

export const combinedChartConfigSchema = z
  .object({
    layers: z.array(combinedChartLayerSchema).min(1).max(4).meta({
      description:
        'The layers, drawn in this order over one time axis. For now exactly one bars layer and one to three trend layers; the rule may be relaxed as more kinds are supported',
    }),
    lookback_days: chartLookbackDaysSchema.meta({
      description: `Days of data shown, shared by every layer; ${chartLookbackAllTimeNote} of the bars layer`,
    }),
    title: z.string().optional().meta({ description: 'Chart title' }),
  })
  .refine(
    (c) => {
      const bars = c.layers.filter((l) => l.kind === 'bars').length
      const trends = c.layers.filter((l) => l.kind === 'trend').length
      return bars === 1 && trends >= 1 && trends <= 3
    },
    { message: 'layers must be exactly one bars layer and one to three trend layers', path: ['layers'] },
  )
  .meta({
    description: 'Bars and trend lines drawn together over one time axis',
    id: 'CombinedChartConfig',
  })

export type CombinedChartConfig = z.infer<typeof combinedChartConfigSchema>

export const recordCardConfigSchema = z
  .object({
    filter_field: dataFieldPathSchema
      .optional()
      .meta({ description: 'With filter_value: item path whose items are measured (sets.exercise)' }),
    filter_value: z.string().optional().meta({ description: 'With filter_field: the item value to keep' }),
    lookback_days: z
      .number()
      .int()
      .positive()
      .optional()
      .meta({ description: 'Only sessions in the last this many days; all time when absent' }),
    measure: z.enum(recordMeasures).meta({ description: 'The record measure shown' }),
    pattern: z.string().min(1).meta({ description: 'Activity type name' }),
    source_type: z.enum(['activity_type']).meta({ description: 'Data source type' }),
    title: z.string().optional().meta({ description: 'Card title' }),
  })
  .refine((c) => (c.filter_field === undefined) === (c.filter_value === undefined), {
    message: 'filter_field and filter_value must be given together',
    path: ['filter_value'],
  })
  .meta({
    description: 'The best value of an activity measure, with the date and the set that reached it',
    id: 'RecordCardConfig',
  })

export type RecordCardConfig = z.infer<typeof recordCardConfigSchema>

export const activityTypeCardConfigSchema = z
  .object({
    filter_field: dataFieldPathSchema.optional().meta({
      description: 'With filter_value: data field or item path (sets.exercise) the sessions must match',
    }),
    filter_value: z.string().optional().meta({ description: 'With filter_field: the value to keep' }),
    lookback_days: z.number().int().positive().optional().meta({
      description: 'Days rolled up on a rolling dashboard (default: 30); a period dashboard uses its period',
    }),
    pattern: z.string().min(1).meta({ description: 'Activity type name; its subtypes are included' }),
    speed_display: z.enum(['pace', 'speed']).optional().meta({
      description:
        'With distance: pace (min/km) or speed (km/h); default pace for running, walking and hiking types, else speed',
    }),
    title: z.string().optional().meta({ description: 'Card title (default: the activity type name)' }),
  })
  .refine((c) => (c.filter_field === undefined) === (c.filter_value === undefined), {
    message: 'filter_field and filter_value must be given together',
    path: ['filter_value'],
  })
  .meta({
    description:
      'Roll-up of one activity type: sessions, time, distance and pace or speed; for sleep the average and best night and the stages',
    id: 'ActivityTypeCardConfig',
  })

export type ActivityTypeCardConfig = z.infer<typeof activityTypeCardConfigSchema>

export const topListSourceSchema = z
  .enum(['media_artist', 'media_album', 'media_track', 'screentime_app', 'place'])
  .meta({
    description:
      'What a top list ranks: music plays by artist, album or track, screen time by app, or visits by place',
    id: 'TopListSource',
  })

export type TopListSource = z.infer<typeof topListSourceSchema>

export const topListCardConfigSchema = z
  .object({
    limit: z.number().int().min(1).max(10).default(3).meta({ description: 'Entries listed (default 3)' }),
    lookback_days: z.number().int().positive().optional().meta({
      description: 'Days covered on a rolling dashboard (default: 30); a period dashboard uses its period',
    }),
    media_source: mediaPlaySourceSchema
      .optional()
      .meta({ description: 'With a media_* source: only plays from lastfm or mpris; all plays when absent' }),
    source: topListSourceSchema,
    title: z
      .string()
      .optional()
      .meta({ description: 'Card title (default: "Top artists", "Top apps", ...)' }),
  })
  .meta({
    description:
      "One source's total over the window with the change against the previous period, then its top entries",
    id: 'TopListCardConfig',
  })

export type TopListCardConfig = z.infer<typeof topListCardConfigSchema>

export const placesCardConfigSchema = z
  .object({
    home_location: z.string().min(1).optional().meta({
      description: 'The place that counts as home, matched case-insensitively (default "Home")',
    }),
    lookback_days: z.number().int().positive().optional().meta({
      description: 'Days covered on a rolling dashboard (default: 30); a period dashboard uses its period',
    }),
    title: z.string().optional().meta({ description: 'Card title (default: "Places")' }),
  })
  .meta({
    description: 'Nights at home and away, distinct places and the most visited places',
    id: 'PlacesCardConfig',
  })

export type PlacesCardConfig = z.infer<typeof placesCardConfigSchema>

export const correlationConfigSchema = z
  .object({
    activity: z
      .string()
      .min(1)
      .meta({ description: 'Activity or tag to analyze; for meal_sensitivity, the sensitivity flag id' }),
    activity_type: activityImpactTypeSchema.meta({
      description: 'Type of activity; for meal_sensitivity, activity is the sensitivity flag id',
    }),
    period_days: z.number().int().positive().optional().meta({ description: 'Days of data to analyze' }),
    title: z.string().optional().meta({ description: 'Widget title' }),
    window_minutes: z
      .number()
      .int()
      .positive()
      .optional()
      .meta({ description: 'Minutes before/after to analyze' }),
  })
  .meta({ id: 'CorrelationConfig' })

export type CorrelationConfig = z.infer<typeof correlationConfigSchema>

export const activitySummaryConfigSchema = z
  .object({
    lookback_days: z
      .number()
      .int()
      .positive()
      .optional()
      .meta({ description: 'Days of activities to summarize (default: 7)' }),
    show_meditation: z.boolean().optional().meta({ description: 'Show meditation count (default: true)' }),
    show_sleep: z.boolean().optional().meta({ description: 'Show average sleep hours (default: true)' }),
    show_workouts: z
      .boolean()
      .optional()
      .meta({ description: 'Show workout count and duration (default: true)' }),
  })
  .meta({ id: 'ActivitySummaryConfig' })

export type ActivitySummaryConfig = z.infer<typeof activitySummaryConfigSchema>

export const quickLinkConfigSchema = z
  .object({
    href: z.string().min(1).meta({ description: 'Target URL path' }),
    icon: z.string().optional().meta({
      description:
        'Icon name (e.g. timeline, sleep, correlations, goals, places, trends, settings, hr-zones)',
    }),
    label: z.string().min(1).meta({ description: 'Link text' }),
  })
  .meta({ id: 'QuickLinkConfig' })

export type QuickLinkConfig = z.infer<typeof quickLinkConfigSchema>

export const hrZonesConfigSchema = z
  .object({
    lookback_days: z
      .number()
      .int()
      .positive()
      .optional()
      .meta({ description: 'Days of data to show (default: 7)' }),
    show_targets: z.boolean().optional().meta({ description: 'Show target percentages (default: true)' }),
  })
  .meta({ id: 'HrZonesConfig' })

export type HrZonesConfig = z.infer<typeof hrZonesConfigSchema>

export const goalProgressConfigSchema = z
  .object({
    compact: z.boolean().optional().meta({ description: 'Hide losing-tomorrow info (default: false)' }),
  })
  .meta({ id: 'GoalProgressConfig' })

export type GoalProgressConfig = z.infer<typeof goalProgressConfigSchema>

export const lastSleepConfigSchema = z
  .object({
    title: z.string().optional().meta({ description: 'Widget title (default: "Last night")' }),
  })
  .meta({ id: 'LastSleepConfig' })

export type LastSleepConfig = z.infer<typeof lastSleepConfigSchema>

export const sleepDebtConfigSchema = z
  .object({
    title: z.string().optional().meta({ description: 'Widget title (default: "Sleep debt")' }),
  })
  .meta({ id: 'SleepDebtConfig' })

export type SleepDebtConfig = z.infer<typeof sleepDebtConfigSchema>

export const dayOverviewWindows = ['rolling_24h', 'yesterday', 'today'] as const

export const dayOverviewWindowSchema = z.enum(dayOverviewWindows).meta({
  description: 'The span shown: the last 24 hours up to now, yesterday, or today so far (local days)',
  id: 'DayOverviewWindow',
})

export type DayOverviewWindow = z.infer<typeof dayOverviewWindowSchema>

export const dayOverviewDefaultMetrics = ['stress_level', 'body_battery'] as const

export const dayOverviewConfigSchema = z
  .object({
    metrics: z
      .array(dashboardMetricSchema)
      .min(1)
      .max(2)
      .default([...dayOverviewDefaultMetrics])
      .meta({
        description:
          'One or two metrics: the first drawn as bars (stress bands for stress_level), the second as a line with a soft area (default: stress_level, body_battery)',
      }),
    title: z
      .string()
      .optional()
      .meta({ description: 'Card title (default: "Last 24 hours", "Yesterday" or "Today" by window)' }),
    visible_to_visitors: z.boolean().optional().meta({
      description:
        'Show the card to visitors of a shared dashboard (default: false, only the owner sees it). Visitors then see the whole day hour by hour: the metrics in 5-minute steps, sleep and naps, and the name and start time of every activity',
    }),
    window: dayOverviewWindowSchema.default('rolling_24h'),
  })
  .meta({
    description:
      'One day at a glance on a single time axis: bars and a line of two metrics, sleep shaded behind, activities as icons. Shown to visitors of a shared dashboard only with visible_to_visitors',
    id: 'DayOverviewConfig',
  })

export type DayOverviewConfig = z.infer<typeof dayOverviewConfigSchema>

export const recentActivitiesWindows = ['today', 'latest'] as const

export const recentActivitiesWindowSchema = z.enum(recentActivitiesWindows).meta({
  description:
    "Which activities are listed: today's so far (the owner's local day), or the latest ones looking back lookback_days",
  id: 'RecentActivitiesWindow',
})

export type RecentActivitiesWindow = z.infer<typeof recentActivitiesWindowSchema>

export const RECENT_ACTIVITIES_LIMIT_RANGE = [1, 20] as const
export const RECENT_ACTIVITIES_LOOKBACK_DAYS_RANGE = [1, 365] as const

const recentActivitiesTypeListSchema = z.array(activityTypeSchema).max(50).optional()

export const recentActivitiesFilterShape = {
  exclude_types: recentActivitiesTypeListSchema.meta({
    description: 'Activity types left out, with their subtypes',
  }),
  limit: z
    .number()
    .int()
    .min(RECENT_ACTIVITIES_LIMIT_RANGE[0])
    .max(RECENT_ACTIVITIES_LIMIT_RANGE[1])
    .default(5)
    .meta({ description: 'Activities listed (default 5)' }),
  lookback_days: z
    .number()
    .int()
    .min(RECENT_ACTIVITIES_LOOKBACK_DAYS_RANGE[0])
    .max(RECENT_ACTIVITIES_LOOKBACK_DAYS_RANGE[1])
    .optional()
    .meta({
      description: 'With window latest: days looked back (default 30)',
    }),
  manual_only: z.boolean().optional().meta({
    description: 'Only activities logged by hand in Aurboda (an edit of a synced activity does not count)',
  }),
  types: recentActivitiesTypeListSchema.meta({
    description:
      'Activity types listed, with their subtypes, whatever their category. Default: the types a day overview draws as icons (shown on the timeline, an activity category, not sleep)',
  }),
  window: recentActivitiesWindowSchema.default('today'),
}

export const recentActivitiesConfigSchema = z
  .object({
    ...recentActivitiesFilterShape,
    title: z.string().optional().meta({
      description: 'Card title (default: "Today" with window today, else "Latest activities")',
    }),
    visible_to_visitors: z.boolean().optional().meta({
      description:
        "Show the card to visitors of a shared dashboard (default: false, only the owner sees it). Visitors then see each listed activity's name, start time and duration, and its distance, sets, average heart rate and calories where it has them",
    }),
  })
  .meta({
    description:
      'The latest activities as a list: what was logged today, or the most recent ones. On a period dashboard, the latest ones inside the period. Shown to visitors of a shared dashboard only with visible_to_visitors',
    id: 'RecentActivitiesConfig',
  })

export type RecentActivitiesConfig = z.infer<typeof recentActivitiesConfigSchema>

export const fitnessScorecardShows = ['score', 'areas', 'tests'] as const

export const fitnessScorecardShowSchema = z.enum(fitnessScorecardShows).meta({
  description:
    "What the card shows: `score` the fitness score only, `areas` (default) also each area's score, `tests` also each test with its value and points",
  id: 'FitnessScorecardShow',
})

export type FitnessScorecardShow = z.infer<typeof fitnessScorecardShowSchema>

export const fitnessScorecardConfigSchema = z
  .object({
    show: fitnessScorecardShowSchema.default('areas'),
    title: z.string().optional().meta({ description: "Card title (default: the scorecard's name)" }),
    visible_to_visitors: z.boolean().optional().meta({
      description:
        "Show the card to visitors of a shared dashboard (default: false, only the owner sees it). Visitors then see the fitness score and, by `show`, the area scores and each test's value and points",
    }),
  })
  .meta({
    description:
      "The fitness scorecard: the fitness score, its areas and, by `show`, each test. On a period dashboard, the scorecard as it stood at the period's end. Shown to visitors of a shared dashboard only with visible_to_visitors",
    id: 'FitnessScorecardConfig',
  })

export type FitnessScorecardConfig = z.infer<typeof fitnessScorecardConfigSchema>

export const ACTIVITY_TIMER_MAX_TYPES = 4

export const activityTimerConfigSchema = z
  .object({
    activity_types: z
      .array(z.string().min(1))
      .min(1)
      .max(ACTIVITY_TIMER_MAX_TYPES)
      .meta({ description: 'The activity types the card has a start/stop tile for, in order' }),
    open_after_stop: z.boolean().optional().meta({
      description: "Open the activity's page after a timer is stopped or a tap is logged",
    }),
    single_tap: z.boolean().optional().meta({
      description:
        'With exactly one type: each tap logs a point-in-time activity instead of running a timer. Ignored with several types',
    }),
    timer_ids: z.record(z.string(), z.uuid()).optional().meta({
      description:
        "Per activity type, the id of the type's timer with sounds its tile runs; a type left out runs a plain timer. Ignored with single_tap",
    }),
  })
  .meta({
    description:
      'Start and stop a timer for one to four activity types with one tap. Changes data, so it is never shown to visitors of a shared dashboard',
    id: 'ActivityTimerConfig',
  })

export type ActivityTimerConfig = z.infer<typeof activityTimerConfigSchema>

export const challengeCardConfigSchema = z
  .object({
    challenge_url: z.string().url().meta({
      description:
        "The challenge's absolute URL: its share_url when you host it, its challenge_url when you joined it (the same key the Android Challenge widget stores)",
    }),
    title: z.string().optional().meta({ description: "Card title (default: the challenge's name)" }),
  })
  .meta({
    description:
      "One challenge you host or joined: its race chart and leaderboard, as on its page; final standings with medals once it has ended. Shows other members' standings, so it is never shown to visitors of a shared dashboard",
    id: 'ChallengeCardConfig',
  })

export type ChallengeCardConfig = z.infer<typeof challengeCardConfigSchema>

const typeNameListQuerySchema = z.string().max(4000).optional()

export const recentActivitiesQuerySchema = z
  .object({
    exclude_types: typeNameListQuerySchema.meta({
      description: 'Comma-separated activity types left out, with their subtypes',
      example: 'walking',
    }),
    limit: z.coerce
      .number()
      .int()
      .min(RECENT_ACTIVITIES_LIMIT_RANGE[0])
      .max(RECENT_ACTIVITIES_LIMIT_RANGE[1])
      .default(5)
      .meta({ description: 'Activities listed (default 5)' }),
    lookback_days: z.coerce
      .number()
      .int()
      .min(RECENT_ACTIVITIES_LOOKBACK_DAYS_RANGE[0])
      .max(RECENT_ACTIVITIES_LOOKBACK_DAYS_RANGE[1])
      .optional()
      .meta({
        description: 'With window latest: days looked back (default 30)',
      }),
    manual_only: queryBooleanSchema.optional().meta({
      description: 'true lists only activities logged by hand in Aurboda',
    }),
    types: typeNameListQuerySchema.meta({
      description:
        'Comma-separated activity types listed, with their subtypes. Default: the types a day overview draws as icons',
      example: 'exercise,meditation',
    }),
    tz: ianaTimezoneSchema.optional().meta({
      description: 'The timezone "today" is cut in and times are shown in; the user\'s setting when absent',
    }),
    window: recentActivitiesWindowSchema.default('today'),
  })
  .meta({ id: 'RecentActivitiesQuery' })

export type RecentActivitiesQuery = z.infer<typeof recentActivitiesQuerySchema>

export const recentActivitiesFilterSchema = z
  .object(recentActivitiesFilterShape)
  .meta({ description: 'Which recent activities to list, with the defaults', id: 'RecentActivitiesFilter' })

/** Without defaults, so that a filter given together with window `running` can be refused. */
export const getRecentActivitiesToolSchema = z
  .object({
    ...recentActivitiesFilterShape,
    limit: recentActivitiesFilterShape.limit.unwrap().optional().meta({
      description: 'Activities listed (1 to 20, default 5)',
    }),
    window: z
      .enum([...recentActivitiesWindows, 'running'])
      .optional()
      .meta({
        description:
          "today (default): today's so far in tz; latest: the most recent ones over lookback_days; running: the timers going now, with no other filter",
      }),
  })
  .meta({ description: 'Input for listing recent activities over MCP', id: 'GetRecentActivitiesToolInput' })

export const widgetTypeSchema = z.enum([
  'metric_card',
  'sparkline_card',
  'trend_chart',
  'bar_chart',
  'correlation',
  'activity_summary',
  'quick_link',
  'hr_zones',
  'goal_progress',
  'last_sleep',
  'sleep_debt',
  'combined_chart',
  'record_card',
  'activity_type_card',
  'top_list_card',
  'places_card',
  'day_overview',
  'recent_activities',
  'activity_timer',
  'fitness_scorecard',
  'challenge_card',
])

export type WidgetType = z.infer<typeof widgetTypeSchema>

export const dashboardWidgetSchema = z.discriminatedUnion('type', [
  z.object({
    config: metricCardConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('metric_card'),
  }),
  z.object({
    config: sparklineCardConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('sparkline_card'),
  }),
  z.object({
    config: trendChartConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('trend_chart'),
  }),
  z.object({
    config: barChartConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('bar_chart'),
  }),
  z.object({
    config: correlationConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('correlation'),
  }),
  z.object({
    config: activitySummaryConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('activity_summary'),
  }),
  z.object({
    config: quickLinkConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('quick_link'),
  }),
  z.object({
    config: hrZonesConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('hr_zones'),
  }),
  z.object({
    config: goalProgressConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('goal_progress'),
  }),
  z.object({
    config: lastSleepConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('last_sleep'),
  }),
  z.object({
    config: sleepDebtConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('sleep_debt'),
  }),
  z.object({
    config: combinedChartConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('combined_chart'),
  }),
  z.object({
    config: recordCardConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('record_card'),
  }),
  z.object({
    config: activityTypeCardConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('activity_type_card'),
  }),
  z.object({
    config: topListCardConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('top_list_card'),
  }),
  z.object({
    config: placesCardConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('places_card'),
  }),
  z.object({
    config: dayOverviewConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('day_overview'),
  }),
  z.object({
    config: recentActivitiesConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('recent_activities'),
  }),
  z.object({
    config: activityTimerConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('activity_timer'),
  }),
  z.object({
    config: fitnessScorecardConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('fitness_scorecard'),
  }),
  z.object({
    config: challengeCardConfigSchema,
    id: z.string().min(1).meta({ description: 'Unique widget ID' }),
    type: z.literal('challenge_card'),
  }),
])

export type DashboardWidget = z.infer<typeof dashboardWidgetSchema>

export const sectionTypeSchema = z.enum(['metrics', 'charts', 'links'])

export type SectionType = z.infer<typeof sectionTypeSchema>

export const dashboardSectionSchema = z
  .object({
    collapsed: z.boolean().optional().meta({ description: 'Whether section is collapsed' }),
    description: z
      .string()
      .optional()
      .meta({ description: 'Optional intro text rendered above the section widgets' }),
    id: z.string().min(1).meta({ description: 'Unique section ID' }),
    title: z.string().min(1).meta({ description: 'Section title' }),
    type: sectionTypeSchema.meta({ description: 'Section type for layout' }),
    widgets: z.array(dashboardWidgetSchema).meta({ description: 'Widgets in this section' }),
  })
  .meta({ id: 'DashboardSection' })

export type DashboardSection = z.infer<typeof dashboardSectionSchema>

export const periodGranularitySchema = z.enum(['week', 'month', 'year']).meta({
  description: 'Calendar period kind: ISO week (Monday start), calendar month or calendar year',
  id: 'PeriodGranularity',
})

export type PeriodGranularity = z.infer<typeof periodGranularitySchema>

export const periodKeyPattern = /^\d{4}(-(0[1-9]|1[0-2])|-W(0[1-9]|[1-4]\d|5[0-3]))?$/

export const periodKeySchema = z.string().regex(periodKeyPattern).meta({
  description: 'A calendar period: 2026-10 (month), 2026-W44 (ISO week) or 2026 (year)',
  example: '2026-10',
  id: 'PeriodKey',
})

export type PeriodKey = z.infer<typeof periodKeySchema>

export const dashboardPeriodSchema = z
  .object({
    granularity: periodGranularitySchema,
  })
  .meta({
    description:
      'Makes the dashboard a calendar-period dashboard: every widget shows one finished period, and widget lookbacks are ignored',
    id: 'DashboardPeriod',
  })

export type DashboardPeriod = z.infer<typeof dashboardPeriodSchema>

export const dashboardConfigSchema = z
  .object({
    description: z.string().optional().meta({
      description:
        'Optional author-provided description (plain text). Feeds the shared-page meta description / link preview.',
    }),
    period: dashboardPeriodSchema.optional(),
    sections: z.array(dashboardSectionSchema).meta({ description: 'Dashboard sections' }),
    version: z.literal(1).meta({ description: 'Config version for future migrations' }),
  })
  .meta({ id: 'DashboardConfig' })

export type DashboardConfig = z.infer<typeof dashboardConfigSchema>

export const dashboardResponseSchema = baseResponseSchema
  .extend({
    dashboard: dashboardConfigSchema.meta({ description: 'Dashboard configuration' }),
  })
  .meta({ id: 'DashboardResponse' })

export type DashboardResponse = z.infer<typeof dashboardResponseSchema>

export const dashboardDataQuerySchema = z
  .object({
    period: periodKeySchema.optional().meta({
      description:
        'The finished period to show on a period dashboard (2026-10, 2026-W44 or 2026); the latest finished one when absent. Ignored by a rolling dashboard',
    }),
  })
  .meta({ id: 'DashboardDataQuery' })

export type DashboardDataQuery = z.infer<typeof dashboardDataQuerySchema>

const nameListSchema = z.string().max(4000).optional()

export const dataPresenceQuerySchema = z
  .object({
    activity_types: nameListSchema.meta({
      description: 'Comma-separated activity types; a type counts its subtypes',
      example: 'exercise,sleep',
    }),
    metrics: nameListSchema.meta({
      description: 'Comma-separated metric names (built-in or custom), as stored',
      example: 'hrv_rmssd,steps',
    }),
  })
  .meta({ id: 'DataPresenceQuery' })

export type DataPresenceQuery = z.infer<typeof dataPresenceQuerySchema>

export const dataPresenceSchema = z
  .object({
    activity_types: z.record(z.string(), z.boolean()).meta({
      description: 'Per asked activity type: whether any activity of it or a subtype was ever recorded',
    }),
    metrics: z.record(z.string(), z.boolean()).meta({
      description: 'Per asked metric: whether any sample of it was ever recorded',
    }),
  })
  .meta({
    description:
      'Whether each source has ever delivered anything, at any time. The dashboard hides a widget whose sources never have.',
    id: 'DataPresence',
  })

export type DataPresence = z.infer<typeof dataPresenceSchema>

export const dataPresenceResponseSchema = baseResponseSchema
  .extend(dataPresenceSchema.shape)
  .meta({ id: 'DataPresenceResponse' })

export type DataPresenceResponse = z.infer<typeof dataPresenceResponseSchema>

export const updateDashboardInputSchema = dashboardConfigSchema.meta({ id: 'UpdateDashboardInput' })

export type UpdateDashboardInput = z.infer<typeof updateDashboardInputSchema>

export const defaultDashboardConfig: DashboardConfig = {
  sections: [
    {
      id: 'today',
      title: 'Today',
      type: 'charts',
      widgets: [
        {
          config: { limit: 5, title: 'Activities', window: 'today' },
          id: 'recent-activities',
          type: 'recent_activities',
        },
      ],
    },
    {
      id: 'baseline',
      title: 'Your Baseline',
      type: 'metrics',
      widgets: [
        {
          config: {
            metric: 'hrv_7day',
            subtitle: 'Heart Rate Variability',
            title: 'HRV (7-day)',
            unit: 'ms',
          },
          id: 'hrv-7d',
          type: 'metric_card',
        },
        {
          config: { metric: 'hrv_30day', subtitle: 'Long-term average', title: 'HRV (30-day)', unit: 'ms' },
          id: 'hrv-30d',
          type: 'metric_card',
        },
        {
          config: {
            metric: 'rhr_7day',
            subtitle: 'Lower is generally better',
            title: 'Resting HR (7-day)',
            trend_inverse: true,
            unit: 'bpm',
          },
          id: 'rhr-7d',
          type: 'metric_card',
        },
        {
          config: {
            metric: 'rhr_30day',
            subtitle: 'Long-term average',
            title: 'Resting HR (30-day)',
            unit: 'bpm',
          },
          id: 'rhr-30d',
          type: 'metric_card',
        },
      ],
    },
    {
      id: 'summary',
      title: '30-Day Summary',
      type: 'metrics',
      widgets: [
        { config: {}, id: 'last-sleep', type: 'last_sleep' },
        {
          config: { color: '#3b82f6', lookback_days: 30, metric: 'sleep_score' },
          id: 'sleep',
          type: 'sparkline_card',
        },
        {
          config: { metric: 'readiness_score', title: 'Readiness Score' },
          id: 'readiness',
          type: 'metric_card',
        },
        {
          config: { metric: 'steps', title: 'Daily Steps' },
          id: 'steps',
          type: 'metric_card',
        },
        {
          config: {
            metric: 'zone2_weekly',
            subtitle: 'Target: 150-200 min/week',
            title: 'Zone 2 (Weekly)',
            unit: 'min',
          },
          id: 'zone2',
          type: 'metric_card',
        },
      ],
    },
    {
      id: 'activity',
      title: 'Activity',
      type: 'charts',
      widgets: [
        {
          config: { lookback_days: 7 },
          id: 'activity-summary',
          type: 'activity_summary',
        },
        {
          config: { lookback_days: 7, show_targets: true },
          id: 'hr-zones-widget',
          type: 'hr_zones',
        },
      ],
    },
    {
      id: 'links',
      title: 'Explore',
      type: 'links',
      widgets: [
        {
          config: { href: '/timeline', icon: 'timeline', label: 'Timeline' },
          id: 'link-timeline',
          type: 'quick_link',
        },
        { config: { href: '/sleep', icon: 'sleep', label: 'Sleep' }, id: 'link-sleep', type: 'quick_link' },
        {
          config: { href: '/correlations', icon: 'correlations', label: 'Correlations' },
          id: 'link-correlations',
          type: 'quick_link',
        },
        { config: { href: '/goals', icon: 'goals', label: 'Goals' }, id: 'link-goals', type: 'quick_link' },
        {
          config: { href: '/places', icon: 'places', label: 'Places' },
          id: 'link-places',
          type: 'quick_link',
        },
      ],
    },
  ],
  version: 1,
}

export const dashboardPresetSchema = z.enum(['blank', 'home', 'month_in_data']).meta({
  description:
    'A starting point for a new dashboard: blank (no sections), home (a copy of your home dashboard) or month_in_data (a monthly period dashboard)',
  id: 'DashboardPreset',
})

export type DashboardPreset = z.infer<typeof dashboardPresetSchema>

const monthInDataConfig: DashboardConfig = {
  description: 'One finished month at a glance, compared with the month before.',
  period: { granularity: 'month' },
  sections: [
    {
      id: 'month-body',
      title: 'Body',
      type: 'metrics',
      widgets: [
        {
          config: { metric: 'sleep_score', title: 'Sleep score' },
          id: 'month-sleep-score',
          type: 'sparkline_card',
        },
        {
          config: { pattern: 'sleep', title: 'Sleep' },
          id: 'month-sleep',
          type: 'activity_type_card',
        },
        { config: { metric: 'steps', title: 'Steps per day' }, id: 'month-steps', type: 'metric_card' },
        { config: { metric: 'hrv_rmssd', title: 'HRV', unit: 'ms' }, id: 'month-hrv', type: 'metric_card' },
        {
          config: { metric: 'resting_heart_rate', title: 'Resting HR', trend_inverse: true, unit: 'bpm' },
          id: 'month-resting-hr',
          type: 'metric_card',
        },
        {
          config: { metric: 'weight', title: 'Weight', unit: 'kg' },
          id: 'month-weight',
          type: 'metric_card',
        },
        {
          config: { metric: 'body_fat', title: 'Body fat', unit: '%' },
          id: 'month-body-fat',
          type: 'metric_card',
        },
      ],
    },
    {
      id: 'month-training',
      title: 'Training',
      type: 'charts',
      widgets: [
        {
          config: { show_meditation: true, show_sleep: true, show_workouts: true },
          id: 'month-activity-summary',
          type: 'activity_summary',
        },
        { config: { show_targets: false }, id: 'month-hr-zones', type: 'hr_zones' },
        {
          config: { pattern: 'exercise', title: 'Workouts' },
          id: 'month-workouts',
          type: 'activity_type_card',
        },
        {
          config: {
            aggregation: 'count',
            bucket_size: '1w',
            lookback_days: 31,
            pattern: 'exercise',
            source_type: 'activity_type',
            title: 'Workouts per week',
          },
          id: 'month-workouts-per-week',
          type: 'bar_chart',
        },
      ],
    },
    {
      id: 'month-life',
      title: 'Life',
      type: 'metrics',
      widgets: [
        {
          config: { limit: 3, source: 'media_artist', title: 'Music' },
          id: 'month-music',
          type: 'top_list_card',
        },
        {
          config: { limit: 3, source: 'screentime_app', title: 'Screen time' },
          id: 'month-screen-time',
          type: 'top_list_card',
        },
        { config: { title: 'Places' }, id: 'month-places', type: 'places_card' },
      ],
    },
  ],
  version: 1,
}

/** The presets a client can build without the user's own settings; `home` is resolved server-side. */
export const dashboardPresetConfigs: Record<
  Exclude<DashboardPreset, 'home'>,
  { config: DashboardConfig; name: string }
> = {
  blank: { config: { sections: [], version: 1 }, name: 'New dashboard' },
  month_in_data: { config: monthInDataConfig, name: 'Month in data' },
}
