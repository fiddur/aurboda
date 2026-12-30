import { z } from 'zod'

/** RFC 4122 canonical form. Test ids with it before they reach a Postgres `uuid` cast, which throws (a 500) on anything else. */
export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const validMetrics = [
  'heart_rate',
  'resting_heart_rate',
  'hrv_rmssd',
  'hrv_sdnn',
  'hrv_sleep',
  'hrv_activity',
  'hrv_awake',
  'weight',
  'body_fat',
  'bone_mass',
  'lean_body_mass',
  'body_water_mass',
  'height',
  'basal_metabolic_rate',
  'steps',
  'distance',
  'floors_climbed',
  'calories_active',
  'calories_total',
  'calories_basal',
  'spo2',
  'respiratory_rate',
  'body_temperature',
  'basal_body_temperature',
  'blood_glucose',
  'blood_pressure_systolic',
  'blood_pressure_diastolic',
  'vo2_max',
  'readiness_score',
  'resilience_score',
  'activity_score',
  'productivity_score',
  'cardiovascular_age',
  'fitness_age',
  'sleep_score',
  'sleep_efficiency',
  'sleep_latency',
  'sleep_restfulness',
  'sleep_timing',
  'sleep_deep_score',
  'sleep_rem_score',
  'sleep_total_score',
  'hr_zone_0_sec',
  'hr_zone_1_sec',
  'hr_zone_2_sec',
  'hr_zone_3_sec',
  'hr_zone_4_sec',
  'hr_zone_5_sec',
  'training_impulse',
  'activity_impulse',
  'stress_level',
  'stress_high_sec',
  'recovery_high_sec',
  'body_battery',
  'training_readiness',
  'intensity_minutes',
  'hydration',
  'speed',
  'power',
  'run_cadence',
  'stride_length',
  'ground_contact_time',
  'vertical_ratio',
  'elevation',
  'vertical_oscillation',
  'vertical_speed',
  'grade',
  'grade_adjusted_speed',
  'performance_condition',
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
  'weather_code',
  'weather_temperature',
  'weather_precipitation',
  'weather_wind_speed',
] as const

export const metricTypeSchema = z.enum(validMetrics).meta({
  description: 'Type of health metric',
  example: 'heart_rate',
  id: 'MetricType',
})

export type MetricType = z.infer<typeof metricTypeSchema>

export const isValidMetric = (metric: string): metric is MetricType =>
  (validMetrics as readonly string[]).includes(metric)

/** The overall strength score and one per score group (`strengthScoreGroups`), stored once per local day. */
export const strengthScoreMetrics = [
  'strength_score',
  'strength_score_chest',
  'strength_score_shoulders',
  'strength_score_back',
  'strength_score_biceps',
  'strength_score_triceps',
  'strength_score_quadriceps',
  'strength_score_hamstrings',
  'strength_score_glutes',
] as const satisfies readonly MetricType[]

/** Fat-free mass index and its height-normalized form, stored once per local day that has a fat-free mass. */
export const ffmiMetrics = ['ffmi', 'ffmi_normalized'] as const satisfies readonly MetricType[]

/** The overall score of the user's fitness scorecard, stored once per local day that has one. */
export const fitnessScoreMetrics = ['fitness_score'] as const satisfies readonly MetricType[]

/**
 * Metrics Aurboda calculates and stores itself. A recalculation replaces their rows, so they are never accepted from a
 * client: no write, delete or merge into them.
 */
export const computedMetrics: readonly MetricType[] = [
  ...strengthScoreMetrics,
  ...ffmiMetrics,
  ...fitnessScoreMetrics,
]

export const isComputedMetric = (metric: string): boolean =>
  (computedMetrics as readonly string[]).includes(metric)

/**
 * HR zone metrics are computed from heart_rate data, not stored directly.
 */
export const hrZoneMetrics = [
  'hr_zone_0_sec',
  'hr_zone_1_sec',
  'hr_zone_2_sec',
  'hr_zone_3_sec',
  'hr_zone_4_sec',
  'hr_zone_5_sec',
] as const

export const isHrZoneMetric = (metric: MetricType): boolean =>
  (hrZoneMetrics as readonly string[]).includes(metric)

/**
 * Contextual HRV metrics are computed by filtering hrv_rmssd data by context.
 * - hrv_sleep: HRV during sleep windows
 * - hrv_activity: HRV during exercise sessions
 * - hrv_awake: HRV when not sleeping or exercising
 */
export const contextualHrvMetrics = ['hrv_sleep', 'hrv_activity', 'hrv_awake'] as const

export const isContextualHrvMetric = (metric: MetricType): boolean =>
  (contextualHrvMetrics as readonly string[]).includes(metric)

/**
 * The five core activity types. They are a few of the built-in types: the seed also adds every Health Connect
 * exercise type and some internal ones, all marked by `is_builtin` on their definition.
 */
export const coreActivityTypes = ['sleep', 'exercise', 'meditation', 'nap', 'rest'] as const
export type CoreActivityType = (typeof coreActivityTypes)[number]

/** @deprecated Use coreActivityTypes. Kept for backward compatibility. */
export const activityTypes = coreActivityTypes

export const dataFieldNameSchema = z.string().regex(/^[a-z][a-z0-9_]*$/)

/** A data field name, or a path into a list field's items: `sets.exercise`. */
export const dataFieldPathSchema = z.string().regex(/^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)?$/)

/** Validated against the activity_type_definitions table at runtime. */
export const activityTypeSchema = z
  .string()
  .regex(/^[a-z][a-z0-9_]*$/)
  .meta({
    description: 'Activity type identifier (built-in or custom)',
    example: 'exercise',
    id: 'ActivityType',
  })

export type ActivityType = string

export const displayCategories = [
  'sleep_rest',
  'exercise',
  'meditation',
  'wellness',
  'health',
  'intake',
  'productivity',
  'travel',
  'other',
] as const
export type DisplayCategory = (typeof displayCategories)[number]

export const displayCategorySchema = z.enum(displayCategories).meta({
  description: 'Display category for grouping in timeline',
  id: 'DisplayCategory',
})

export const dataSourceSchema = z
  .enum([
    'activitywatch',
    'aurboda',
    'aurboda_gap_fill',
    'deduction-rule',
    'health_connect',
    'health_connect_aggregate',
    'lab_report',
    'oura',
    'garmin',
    'google_fit',
    'google_health',
    'polar',
    'apple_health',
    'apple_health_aggregate',
    'withings',
    'zero',
    'gravl',
    'home_assistant',
    'rescuetime',
    'owntracks',
    'strava',
    'calendar',
    'check_in',
    'manual',
    'lastfm',
    'lastfm-auto',
    'mpris',
    'location-detection',
    'open_meteo',
    'workout_heart_rate',
    'phone_sensors',
    'sleep_as_android',
    'aurboda_tests',
    'ftms',
  ])
  .meta({
    description: 'Source of the data',
    example: 'health_connect',
    id: 'DataSource',
  })

export type DataSource = z.infer<typeof dataSourceSchema>

/** Measured from a workout's heart rate and stored as one point at its start. */
export const workoutEffortMetrics = ['heart_rate_recovery', 'longest_steady_effort'] as const
export type WorkoutEffortMetric = (typeof workoutEffortMetrics)[number]

export const workoutEffortUnits: Record<WorkoutEffortMetric, string> = {
  heart_rate_recovery: 'bpm',
  longest_steady_effort: 'min',
}

/** Its own source, so the stored values are told from typed ones (source `aurboda`) and never replace them. */
export const workoutEffortSource: DataSource = 'workout_heart_rate'

export const iso8601DateTimeSchema = z.iso.datetime().meta({
  description: 'ISO 8601 date-time string',
  example: '2024-01-15T14:30:00Z',
  id: 'ISO8601DateTime',
})

export const tzSchema = z.string().meta({
  description:
    'IANA timezone (e.g. "Europe/Stockholm"). Required for correct timestamp formatting and date interpretation.',
  example: 'Europe/Stockholm',
  id: 'Timezone',
})

export const dateOnlySchema = z.iso.date().meta({
  description: 'Date in YYYY-MM-DD format',
  example: '2024-01-15',
  id: 'DateOnly',
})

export const metricUnits: Record<MetricType, string> = {
  activity_impulse: 'impulse',
  activity_score: 'score',
  basal_body_temperature: 'celsius',
  basal_metabolic_rate: 'kcal',
  blood_glucose: 'mmol/L',
  blood_pressure_diastolic: 'mmHg',
  blood_pressure_systolic: 'mmHg',
  body_fat: 'percent',
  body_temperature: 'celsius',
  body_water_mass: 'kg',
  bone_mass: 'kg',
  calories_active: 'kcal',
  calories_basal: 'kcal',
  calories_total: 'kcal',
  cardiovascular_age: 'years',
  fitness_age: 'years',
  distance: 'm',
  floors_climbed: 'count',
  heart_rate: 'bpm',
  height: 'm',
  hr_zone_0_sec: 'sec',
  hr_zone_1_sec: 'sec',
  hr_zone_2_sec: 'sec',
  hr_zone_3_sec: 'sec',
  hr_zone_4_sec: 'sec',
  hr_zone_5_sec: 'sec',
  hrv_activity: 'ms',
  hrv_awake: 'ms',
  hrv_rmssd: 'ms',
  hrv_sdnn: 'ms',
  hrv_sleep: 'ms',
  lean_body_mass: 'kg',
  productivity_score: 'score',
  readiness_score: 'score',
  recovery_high_sec: 'sec',
  resilience_score: 'score',
  respiratory_rate: 'brpm',
  resting_heart_rate: 'bpm',
  sleep_deep_score: 'score',
  sleep_efficiency: 'score',
  sleep_latency: 'score',
  sleep_rem_score: 'score',
  sleep_restfulness: 'score',
  sleep_score: 'score',
  sleep_timing: 'score',
  sleep_total_score: 'score',
  spo2: 'percent',
  steps: 'count',
  training_impulse: 'TRIMP',
  stress_level: 'score',
  stress_high_sec: 'sec',
  body_battery: 'score',
  training_readiness: 'score',
  intensity_minutes: 'min',
  hydration: 'mL',
  vo2_max: 'mL/kg/min',
  weight: 'kg',
  speed: 'm/s',
  power: 'W',
  run_cadence: 'spm',
  stride_length: 'm',
  ground_contact_time: 'ms',
  vertical_ratio: 'percent',
  elevation: 'm',
  vertical_oscillation: 'cm',
  vertical_speed: 'm/s',
  grade: '%',
  grade_adjusted_speed: 'm/s',
  performance_condition: 'score',
  strength_score: 'points',
  strength_score_chest: 'points',
  strength_score_shoulders: 'points',
  strength_score_back: 'points',
  strength_score_biceps: 'points',
  strength_score_triceps: 'points',
  strength_score_quadriceps: 'points',
  strength_score_hamstrings: 'points',
  strength_score_glutes: 'points',
  ffmi: 'kg/m²',
  ffmi_normalized: 'kg/m²',
  fitness_score: 'points',
  weather_code: 'wmo',
  weather_temperature: 'celsius',
  weather_precipitation: 'mm',
  weather_wind_speed: 'm/s',
}

export const metricAggregationSchema = z.enum(['avg', 'sum']).meta({
  description:
    "Metric kind. 'sum' for amounts (a dose, steps): a day without samples counts as 0 in trends and bar charts total the day. 'avg' for levels (weight, HR): missing days are skipped.",
  id: 'MetricAggregation',
})

export type MetricAggregation = z.infer<typeof metricAggregationSchema>

export const metricBetterSchema = z.enum(['higher', 'lower', 'neutral']).meta({
  description:
    "Which change of a metric is an improvement: 'higher', 'lower', or 'neutral' (neither, so a trend is shown without better or worse).",
  id: 'MetricBetter',
})

export type MetricBetter = z.infer<typeof metricBetterSchema>

/** Built-in metrics whose change has a better direction; every other built-in metric is neutral. */
export const metricBetterDirections: Partial<Record<MetricType, Exclude<MetricBetter, 'neutral'>>> = {
  activity_score: 'higher',
  body_fat: 'lower',
  fitness_age: 'lower',
  hrv_activity: 'higher',
  hrv_awake: 'higher',
  hrv_rmssd: 'higher',
  hrv_sdnn: 'higher',
  hrv_sleep: 'higher',
  readiness_score: 'higher',
  recovery_high_sec: 'higher',
  resting_heart_rate: 'lower',
  sleep_deep_score: 'higher',
  sleep_efficiency: 'higher',
  sleep_latency: 'higher',
  sleep_rem_score: 'higher',
  sleep_restfulness: 'higher',
  sleep_score: 'higher',
  sleep_timing: 'higher',
  sleep_total_score: 'higher',
  steps: 'higher',
  stress_level: 'lower',
  stress_high_sec: 'lower',
  strength_score: 'higher',
  strength_score_chest: 'higher',
  strength_score_shoulders: 'higher',
  strength_score_back: 'higher',
  strength_score_biceps: 'higher',
  strength_score_triceps: 'higher',
  strength_score_quadriceps: 'higher',
  strength_score_hamstrings: 'higher',
  strength_score_glutes: 'higher',
  fitness_score: 'higher',
}

export const CUSTOM_METRIC_NAME_RE = /^[a-z][a-z0-9_]*$/
export const CUSTOM_METRIC_NAME_MAX_LENGTH = 50
export const CUSTOM_METRIC_NAME_RULE =
  'Must be lowercase letters, numbers, and underscores, starting with a letter'
export const CUSTOM_METRIC_UNIT_MAX_LENGTH = 20

export const customMetricDefinitionSchema = z
  .object({
    better: metricBetterSchema.optional().meta({
      description:
        "Which change is an improvement, for trend indicators: 'higher', 'lower' or 'neutral' (default).",
    }),
    aggregation: metricAggregationSchema.optional().meta({
      description:
        "'sum' for amounts (a dose, steps): a day without samples counts as 0 in trends and bar charts total the day. 'avg' (default) for levels (weight, HR): missing days are skipped.",
    }),
    description: z.string().optional().meta({ description: 'Human-readable description' }),
    include_in_daily_summary: z.boolean().optional().meta({
      description:
        'When true, this metric is surfaced in get_daily_summary under metrics_today (entries logged on the date) and metrics_latest (most recent value, regardless of age). Defaults to false to avoid noise from high-frequency streams.',
    }),
    max_value: z.number().optional().meta({ description: 'Maximum allowed value' }),
    min_value: z.number().optional().meta({ description: 'Minimum allowed value' }),
    name: z
      .string()
      .min(1)
      .max(CUSTOM_METRIC_NAME_MAX_LENGTH)
      .regex(CUSTOM_METRIC_NAME_RE, CUSTOM_METRIC_NAME_RULE)
      .meta({ description: 'Metric name (e.g., "mood", "caffeine_mg")', example: 'mood' }),
    unit: z
      .string()
      .min(1)
      .max(CUSTOM_METRIC_UNIT_MAX_LENGTH)
      .meta({ description: 'Unit of measurement (e.g., "score", "mg")', example: 'score' }),
  })
  .meta({ id: 'CustomMetricDefinition' })

export type CustomMetricDefinition = z.infer<typeof customMetricDefinitionSchema>

/**
 * Built-in metrics that ship with include_in_daily_summary defaulted to true.
 * These are slow-varying body-state or episodic measurements that an LLM coach
 * benefits from seeing in a single daily-summary fetch. Continuous-stream metrics
 * (heart_rate, hrv_rmssd, body_battery, etc.) are intentionally excluded — they
 * have first-class spots elsewhere or would balloon the response.
 */
export const builtinMetricsForDailySummary: readonly MetricType[] = [
  'weight',
  'body_fat',
  'body_temperature',
  'basal_body_temperature',
  'blood_glucose',
  'blood_pressure_systolic',
  'blood_pressure_diastolic',
] as const

export const isValidCustomMetricName = (name: string): boolean =>
  /^[a-z][a-z0-9_]*$/.test(name) && name.length <= 50 && !isValidMetric(name)

export const getMetricUnit = (
  metric: string,
  customMetrics: CustomMetricDefinition[] = [],
): string | undefined => {
  if (isValidMetric(metric)) return metricUnits[metric]
  return customMetrics.find((m) => m.name === metric)?.unit
}

export const getMetricBetter = (metric: string, customMetrics: CustomMetricDefinition[] = []): MetricBetter =>
  isValidMetric(metric)
    ? (metricBetterDirections[metric] ?? 'neutral')
    : (customMetrics.find((m) => m.name === metric)?.better ?? 'neutral')

/**
 * Friendly display names for built-in metrics. Shared single source used by the
 * web UI (chart titles, pickers, goals) and the backend server-side chart
 * renderer (article-block PNGs), so a metric reads the same everywhere. Falls
 * back to the raw metric name for anything not listed (e.g. custom metrics).
 */
export const metricLabels: Record<string, string> = {
  activity_score: 'Activity Score',
  blood_pressure_diastolic: 'Blood Pressure (Diastolic)',
  blood_pressure_systolic: 'Blood Pressure (Systolic)',
  body_fat: 'Body Fat',
  calories_active: 'Active Calories',
  calories_basal: 'Basal Calories',
  calories_total: 'Total Calories',
  distance: 'Distance',
  floors_climbed: 'Floors Climbed',
  heart_rate: 'Heart Rate',
  hr_zone_0_sec: 'Zone 0 (Below Z1)',
  hr_zone_1_sec: 'Zone 1',
  hr_zone_2_sec: 'Zone 2',
  hr_zone_3_sec: 'Zone 3',
  hr_zone_4_sec: 'Zone 4',
  hr_zone_5_sec: 'Zone 5',
  hrv_7day: 'HRV (7-day)',
  hrv_30day: 'HRV (30-day)',
  hrv_activity: 'HRV (Activity)',
  hrv_awake: 'HRV (Awake)',
  hrv_rmssd: 'HRV (RMSSD)',
  hrv_sdnn: 'HRV (SDNN)',
  hrv_sleep: 'HRV (Sleep)',
  readiness_score: 'Readiness Score',
  recovery_high_sec: 'High Recovery Time',
  resilience_score: 'Resilience Score',
  resting_heart_rate: 'Resting HR',
  rhr_7day: 'Resting HR (7-day)',
  rhr_30day: 'Resting HR (30-day)',
  sleep_deep_score: 'Deep Sleep Score',
  sleep_rem_score: 'REM Sleep Score',
  sleep_score: 'Sleep Score',
  sleep_total_score: 'Total Sleep Score',
  spo2: 'SpO2',
  steps: 'Steps',
  vo2_max: 'VO2 Max',
  weight: 'Weight',
  zone2_weekly: 'Zone 2 (Weekly)',
  stress_level: 'Stress Level',
  stress_high_sec: 'High Stress Time',
  body_battery: 'Body Battery',
  training_readiness: 'Training Readiness',
  intensity_minutes: 'Intensity Minutes',
  respiratory_rate: 'Respiratory Rate',
  cardiovascular_age: 'Cardiovascular Age',
  fitness_age: 'Fitness Age',
  hydration: 'Hydration',
  run_cadence: 'Run Cadence',
  stride_length: 'Stride Length',
  ground_contact_time: 'Ground Contact Time',
  vertical_ratio: 'Vertical Ratio',
  elevation: 'Elevation',
  vertical_oscillation: 'Vertical Oscillation',
  vertical_speed: 'Vertical Speed',
  grade: 'Grade',
  grade_adjusted_speed: 'Grade Adjusted Speed',
  performance_condition: 'Performance Condition',
  strength_score: 'Strength Score',
  strength_score_chest: 'Strength Score (Chest)',
  strength_score_shoulders: 'Strength Score (Shoulders)',
  strength_score_back: 'Strength Score (Back)',
  strength_score_biceps: 'Strength Score (Biceps)',
  strength_score_triceps: 'Strength Score (Triceps)',
  strength_score_quadriceps: 'Strength Score (Quadriceps)',
  strength_score_hamstrings: 'Strength Score (Hamstrings)',
  strength_score_glutes: 'Strength Score (Glutes)',
  ffmi: 'Fat-Free Mass Index',
  ffmi_normalized: 'Fat-Free Mass Index (Normalized)',
  fitness_score: 'Fitness Score',
  weather_code: 'Weather Code (WMO)',
  weather_temperature: 'Outdoor Temperature',
  weather_precipitation: 'Precipitation',
  weather_wind_speed: 'Wind Speed',
}

export const getMetricDisplayName = (metric: string): string => metricLabels[metric] ?? metric

/** A snake_case name in words: `strength_training` is `Strength Training`. */
export const toDisplayName = (name: string): string =>
  name
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')

export const isValidMetricOrCustom = (
  metric: string,
  customMetrics: CustomMetricDefinition[] = [],
): boolean => isValidMetric(metric) || customMetrics.some((m) => m.name === metric)

export const sumMetrics: MetricType[] = [
  'steps',
  'distance',
  'floors_climbed',
  'calories_active',
  'calories_total',
  'calories_basal',
  'hr_zone_0_sec',
  'hr_zone_1_sec',
  'hr_zone_2_sec',
  'hr_zone_3_sec',
  'hr_zone_4_sec',
  'hr_zone_5_sec',
  'stress_high_sec',
  'recovery_high_sec',
  'training_impulse',
  'activity_impulse',
  'hydration',
  'weather_precipitation',
]

export const getMetricAggregation = (
  metric: string,
  customMetrics: CustomMetricDefinition[] = [],
): MetricAggregation => {
  if ((sumMetrics as string[]).includes(metric)) return 'sum'
  if (isValidMetric(metric)) return 'avg'
  return customMetrics.find((m) => m.name === metric)?.aggregation ?? 'avg'
}

/**
 * Cumulative metrics that are summed over a day and can have duplicate sources.
 */
export const cumulativeMetrics: MetricType[] = [
  'steps',
  'distance',
  'floors_climbed',
  'calories_active',
  'calories_total',
]

/**
 * Trusted cumulative sources that hold one total per day:
 * health_connect_aggregate (deduplicated daily totals from Health Connect), apple_health_aggregate (Apple Health's
 * deduplicated daily totals from the Health Bridge iPhone app) and aurboda (computed values).
 */
export const dailyTotalCumulativeSources: DataSource[] = [
  'health_connect_aggregate',
  'apple_health_aggregate',
  'aurboda',
]

/**
 * Trusted cumulative sources that hold per-sample deltas, summed per day: the archive imports (Fitbit
 * history from Google Takeout, Polar Flow's per-minute steps, Withings' daily totals, Apple Health's samples,
 * Google Fit's merged deltas) and the Oura sync's daily step totals, the preferred first. Oura is last, so it
 * only fills days no other trusted source has. An import writes them only for days no daily-total source
 * and no preferred import source covers, taking a day over from a less preferred one; a Health Connect daily
 * total that arrives later retires them for its day. So a day is counted from one of them only.
 */
export const importCumulativeSources: DataSource[] = [
  'google_health',
  'polar',
  'withings',
  'apple_health',
  'google_fit',
  'oura',
]

/** Trusted sources for cumulative metrics. */
export const cumulativeSources: DataSource[] = [...dailyTotalCumulativeSources, ...importCumulativeSources]

/**
 * Metrics where aurboda-computed per-minute data is authoritative — daily
 * aggregates from other sources (Garmin direct, Health Connect) are excluded
 * from queries to avoid double-counting against the per-minute series.
 *
 * Aurboda writes per-minute calories_total and calories_active using the
 * user's calibrated HR zones, lab BMR, and HR data. After a full
 * recalculate, these cover every minute of every day with HR data — a
 * complete picture more accurate than any third-party daily total.
 */
export const aurbodaOnlyMetrics: MetricType[] = ['calories_active', 'calories_total']

/**
 * Sources used for aurboda-only metrics: HR-computed values and legacy gap-fill.
 * Gap-fill is kept for back-compat with days not yet re-computed under the
 * zone-METs model; recalculate-calories deletes it.
 */
export const aurbodaOnlySources: DataSource[] = ['aurboda', 'aurboda_gap_fill']

/** Where `aurbodaOnlyMetrics` are read from: Aurboda's own calculation, or one provider's daily totals. */
export const energySources = ['aurboda', 'garmin', 'health_connect', 'apple_health'] as const

export type EnergySource = (typeof energySources)[number]

/**
 * The sources each energy choice reads `aurbodaOnlyMetrics` from. A provider's daily-total source only: its
 * per-record source (`health_connect`) would count twice against the total.
 */
export const energySourceOptions: Record<EnergySource, DataSource[]> = {
  apple_health: ['apple_health_aggregate'],
  aurboda: aurbodaOnlySources,
  garmin: ['garmin'],
  health_connect: ['health_connect_aggregate'],
}

/**
 * Instantaneous-sample metrics recorded at uneven rates: once a second during a recorded activity
 * (Garmin activity detail, a BLE strap) and every few minutes otherwise. Their averages are
 * time-weighted: samples are averaged per 5-minute bin first and then across bins, so a recorded
 * hour weighs the same as any other hour.
 */
export const timeWeightedMetrics: MetricType[] = [
  'heart_rate',
  'stress_level',
  'body_battery',
  'respiratory_rate',
  'spo2',
]

export const isTimeWeightedMetric = (metric: string): boolean =>
  (timeWeightedMetrics as string[]).includes(metric)

/** One sentence for tool and endpoint descriptions whose averages follow `timeWeightedMetrics`. */
export const timeWeightedAveragesNote = `Averages of ${timeWeightedMetrics.join(', ')} are time-weighted: the samples are averaged per 5-minute bin, then across bins, so an hour recorded at 1 Hz weighs the same as any other hour.`

export const placeSourceSchema = z
  .enum(['named', 'detected', 'owntracks', 'home_assistant', 'unknown'])
  .meta({
    description:
      'Source of place identification: a named location, a detected location, a region/zone reported by OwnTracks or Home Assistant, or unknown',
    example: 'named',
    id: 'PlaceSource',
  })

export type PlaceSource = z.infer<typeof placeSourceSchema>

export const geocodeStatusSchema = z.enum(['pending', 'geocoding', 'success', 'failed']).meta({
  description: 'Status of geocoding operation',
  example: 'success',
  id: 'GeocodeStatus',
})

export type GeocodeStatus = z.infer<typeof geocodeStatusSchema>

export const hrZoneSourceSchema = z.enum(['custom', 'age_based', 'default', 'garmin']).meta({
  description:
    'custom (your own), age_based (from your birth date), default, or garmin (the zones Garmin reports, when you chose them)',
  example: 'age_based',
  id: 'HrZoneSource',
})

export type HrZoneSource = z.infer<typeof hrZoneSourceSchema>

const hrZoneSecsValueSchema = z.number()

export const hrZoneSecsSchema = z
  .object({
    0: hrZoneSecsValueSchema.meta({ description: 'Seconds below zone 1' }),
    1: hrZoneSecsValueSchema.meta({ description: 'Seconds in zone 1' }),
    2: hrZoneSecsValueSchema.meta({ description: 'Seconds in zone 2' }),
    3: hrZoneSecsValueSchema.meta({ description: 'Seconds in zone 3' }),
    4: hrZoneSecsValueSchema.meta({ description: 'Seconds in zone 4' }),
    5: hrZoneSecsValueSchema.meta({ description: 'Seconds in zone 5' }),
  })
  .meta({ id: 'HrZoneSecs' })

export type HrZoneSecs = z.infer<typeof hrZoneSecsSchema>

export const syncStatusSchema = z.enum(['idle', 'syncing', 'error', 'rate_limited']).meta({
  description: 'Status of sync operation',
  example: 'idle',
  id: 'SyncStatus',
})

export type SyncStatus = z.infer<typeof syncStatusSchema>

/** Use addressNullableSchema when geocoding might have been attempted but returned no result. */
export const addressSchema = z.string().meta({ description: 'Geocoded address' })
export const addressNullableSchema = z.string().nullable().meta({ description: 'Geocoded address' })

/**
 * Use for response schemas where data is already validated.
 * @see latWithValidationSchema for input validation with -90 to 90 range check
 */
export const latSchema = z.number().meta({ description: 'Latitude', example: 59.3293 })

/**
 * Use for request/input schemas where user-provided data needs validation.
 * @see latSchema for response schemas without validation
 */
export const latWithValidationSchema = z.number().min(-90).max(90).meta({ description: 'Latitude' })

/**
 * Use for response schemas where data is already validated.
 * @see lonWithValidationSchema for input validation with -180 to 180 range check
 */
export const lonSchema = z.number().meta({ description: 'Longitude', example: 18.0686 })

/**
 * Use for request/input schemas where user-provided data needs validation.
 * @see lonSchema for response schemas without validation
 */
export const lonWithValidationSchema = z.number().min(-180).max(180).meta({ description: 'Longitude' })

export const tagTextSchema = z.string().meta({ description: 'Tag/label text', example: 'coffee' })

export const detectedLocationIdSchema = z.string().uuid().meta({
  description: 'ID of detected location if source is detected',
})

export const radiusSchema = z.number().int().meta({ description: 'Radius in meters', example: 200 })

export const durationMinutesSchema = z.number().meta({ description: 'Duration in minutes' })

export const startDateTimeQuerySchema = iso8601DateTimeSchema.meta({ description: 'Start date/time' })
export const endDateTimeQuerySchema = iso8601DateTimeSchema.meta({ description: 'End date/time' })

/**
 * A boolean flag that arrives as a query string over REST and as a real
 * boolean over MCP. Not `z.coerce.boolean()`, which is `Boolean(value)` and so
 * reads every non-empty string, `'false'` included, as true.
 */
export const queryBooleanSchema = z
  .union([z.boolean(), z.enum(['true', 'false', '1', '0'])])
  .transform((v) => v === true || v === 'true' || v === '1')

export const timeRangeQuerySchema = z.object({
  end: endDateTimeQuerySchema,
  start: startDateTimeQuerySchema,
})

export const successSchema = z.boolean()

export const errorSchema = z.string().optional()

export const baseResponseSchema = z.object({
  error: errorSchema,
  success: successSchema,
})

export type BaseResponse = z.infer<typeof baseResponseSchema>
export const baseResponseSchemaMeta = baseResponseSchema.meta({ id: 'BaseResponse' })

export const createDataArrayResponseSchema = <T extends z.ZodTypeAny>(itemSchema: T) =>
  baseResponseSchema.extend({
    data: z.array(itemSchema).optional(),
  })

export const createDataResponseSchema = <T extends z.ZodTypeAny>(itemSchema: T) =>
  baseResponseSchema.extend({
    data: itemSchema.optional(),
  })
