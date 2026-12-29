import { z } from 'zod'

import type { MetricCatalogGroup, StoredMetricCatalogEntry } from './metric-catalog.ts'

import { searchFold } from '../search-fold.ts'
import {
  aurbodaOnlyMetrics,
  contextualHrvMetrics,
  createDataResponseSchema,
  cumulativeMetrics,
  type CustomMetricDefinition,
  type DataSource,
  hrZoneMetrics,
  isValidMetric,
  iso8601DateTimeSchema,
  metricLabels,
  type MetricType,
} from './common.ts'

/**
 * The groups of the metric list in display order. The ones without a `name` are groups of the metric
 * catalogue, whose file names them.
 */
export const metricListGroups = [
  { key: 'own', name: 'Your own' },
  { key: 'body_composition' },
  { key: 'body_measurements' },
  { key: 'heart', name: 'Heart' },
  { key: 'vitals', name: 'Vital signs' },
  { key: 'sleep', name: 'Sleep' },
  { key: 'recovery', name: 'Recovery and stress' },
  { key: 'activity', name: 'Activity and energy' },
  { key: 'training', name: 'Training' },
  { key: 'workout', name: 'During a workout' },
  { key: 'strength', name: 'Strength scores' },
  { key: 'fitness_tests' },
  { key: 'mobility' },
  { key: 'cognitive_tests' },
  { key: 'lipids' },
  { key: 'glucose' },
  { key: 'blood_count' },
  { key: 'vitamins_minerals' },
  { key: 'thyroid' },
  { key: 'hormones' },
  { key: 'organ_function' },
  { key: 'inflammation' },
  { key: 'wearable' },
  { key: 'environment' },
  { key: 'other', name: 'Other' },
  { key: 'no_definition', name: 'Without a definition' },
] as const satisfies readonly { key: string; name?: string }[]

export type MetricListGroupKey = (typeof metricListGroups)[number]['key']

export const metricListGroupKeySchema = z
  .enum(metricListGroups.map((group) => group.key) as [MetricListGroupKey, ...MetricListGroupKey[]])
  .meta({
    description:
      "A group of the metric list: `own` for the user's custom metrics outside the catalogue, `no_definition` for stored metrics without a definition",
    id: 'MetricListGroupKey',
  })

export const builtInMetricGroupOf: Record<
  MetricType,
  Exclude<MetricListGroupKey, 'own' | 'no_definition'>
> = {
  activity_impulse: 'training',
  activity_score: 'activity',
  basal_body_temperature: 'vitals',
  basal_metabolic_rate: 'body_composition',
  blood_glucose: 'vitals',
  blood_pressure_diastolic: 'vitals',
  blood_pressure_systolic: 'vitals',
  body_battery: 'recovery',
  body_fat: 'body_composition',
  body_temperature: 'vitals',
  body_water_mass: 'body_composition',
  bone_mass: 'body_composition',
  calories_active: 'activity',
  calories_basal: 'activity',
  calories_total: 'activity',
  cardiovascular_age: 'heart',
  distance: 'activity',
  elevation: 'workout',
  ffmi: 'body_composition',
  ffmi_normalized: 'body_composition',
  fitness_age: 'training',
  fitness_score: 'training',
  floors_climbed: 'activity',
  grade: 'workout',
  grade_adjusted_speed: 'workout',
  ground_contact_time: 'workout',
  heart_rate: 'heart',
  height: 'body_composition',
  hr_zone_0_sec: 'training',
  hr_zone_1_sec: 'training',
  hr_zone_2_sec: 'training',
  hr_zone_3_sec: 'training',
  hr_zone_4_sec: 'training',
  hr_zone_5_sec: 'training',
  hrv_activity: 'heart',
  hrv_awake: 'heart',
  hrv_rmssd: 'heart',
  hrv_sdnn: 'heart',
  hrv_sleep: 'heart',
  hydration: 'other',
  intensity_minutes: 'activity',
  lean_body_mass: 'body_composition',
  performance_condition: 'workout',
  power: 'workout',
  productivity_score: 'other',
  readiness_score: 'recovery',
  recovery_high_sec: 'recovery',
  resilience_score: 'recovery',
  respiratory_rate: 'vitals',
  resting_heart_rate: 'heart',
  run_cadence: 'workout',
  sleep_deep_score: 'sleep',
  sleep_efficiency: 'sleep',
  sleep_latency: 'sleep',
  sleep_rem_score: 'sleep',
  sleep_restfulness: 'sleep',
  sleep_score: 'sleep',
  sleep_timing: 'sleep',
  sleep_total_score: 'sleep',
  speed: 'workout',
  spo2: 'vitals',
  steps: 'activity',
  strength_score: 'strength',
  strength_score_back: 'strength',
  strength_score_biceps: 'strength',
  strength_score_chest: 'strength',
  strength_score_glutes: 'strength',
  strength_score_hamstrings: 'strength',
  strength_score_quadriceps: 'strength',
  strength_score_shoulders: 'strength',
  strength_score_triceps: 'strength',
  stress_high_sec: 'recovery',
  stress_level: 'recovery',
  stride_length: 'workout',
  training_impulse: 'training',
  training_readiness: 'recovery',
  vertical_oscillation: 'workout',
  vertical_ratio: 'workout',
  vertical_speed: 'workout',
  vo2_max: 'training',
  weather_code: 'environment',
  weather_precipitation: 'environment',
  weather_temperature: 'environment',
  weather_wind_speed: 'environment',
  weight: 'body_composition',
}

/** The groups in display order, the catalogue's named by `catalogGroups`. */
export const namedMetricListGroups = (
  catalogGroups: readonly { key: MetricCatalogGroup; name: string }[],
): MetricListGroup[] =>
  metricListGroups.map((group) => ({
    key: group.key,
    name: 'name' in group ? group.name : (catalogGroups.find((g) => g.key === group.key)?.name ?? group.key),
  }))

/** The metric whose measurements `metric` is worked out from when it is read; it has no measurements itself. */
export const metricDerivedFrom = (metric: string): MetricType | undefined => {
  if ((contextualHrvMetrics as readonly string[]).includes(metric)) return 'hrv_rmssd'
  if ((hrZoneMetrics as readonly string[]).includes(metric)) return 'heart_rate'
  return undefined
}

/** A metric's identifier as words, for one that has no name of its own. */
export const titleCaseMetric = (metric: string): string =>
  metric.replaceAll('_', ' ').replaceAll(/\b\w/g, (c) => c.toUpperCase())

/** The identifier a metric of this name gets. */
export const metricNameFrom = (displayName: string): string =>
  searchFold(displayName)
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_|_$/g, '')

/** A definition has no display name: a description that only writes the identifier out, "Kaffe på morgonen", is one. */
const describedTitle = (
  metric: string,
  customMetrics: readonly Pick<CustomMetricDefinition, 'description' | 'name'>[],
): string | undefined => {
  const description = customMetrics.find(({ name }) => name === metric)?.description?.trim()
  return description && metricNameFrom(description) === metric ? description : undefined
}

/** What a metric is called: a built-in metric's label, its name in the catalogue, the user's own, or its identifier as words. */
export const metricTitle = (
  metric: string,
  catalogEntries: readonly Pick<StoredMetricCatalogEntry, 'display_name' | 'name'>[] = [],
  customMetrics: readonly Pick<CustomMetricDefinition, 'description' | 'name'>[] = [],
): string =>
  (isValidMetric(metric)
    ? metricLabels[metric]
    : (catalogEntries.find((entry) => entry.name === metric)?.display_name ??
      describedTitle(metric, customMetrics))) ?? titleCaseMetric(metric)

export interface MeasurementOwner {
  label: string
  path: string
}

/** The sources whose values belong to another record, which is where they are changed. */
export const ownedMeasurementSources: Partial<Record<DataSource, MeasurementOwner>> = {
  aurboda_tests: { label: 'a test', path: '/tests' },
  check_in: { label: 'a check-in', path: '/check-ins' },
  lab_report: { label: 'a lab report', path: '/reports' },
}

export const measurementOwnerOf = (source: string): MeasurementOwner | undefined =>
  Object.hasOwn(ownedMeasurementSources, source) ? ownedMeasurementSources[source as DataSource] : undefined

/**
 * A synced value of a metric that is counted per day (steps, distance, floors). A value of the user's own is taken for
 * the whole day, so a synced one, which may be a minute of it, cannot become one by an edit.
 */
export const isSyncedDayCount = (metric: string, source: string): boolean =>
  source !== 'aurboda' &&
  isValidMetric(metric) &&
  cumulativeMetrics.includes(metric) &&
  !aurbodaOnlyMetrics.includes(metric)

export const metricOriginSchema = z.enum(['built_in', 'custom', 'no_definition']).meta({
  description:
    "Where the metric comes from: Aurboda (`built_in`), the user's custom metrics (`custom`), or only stored values, as when its custom metric was deleted (`no_definition`)",
  id: 'MetricOrigin',
})

export type MetricOrigin = z.infer<typeof metricOriginSchema>

export const measurementSchema = z
  .object({
    id: z.string().meta({
      description: 'Composite entity ID of the measurement (format: time|metric|source)',
      example: '2024-01-15T14:30:00.000Z|weight|withings',
    }),
    source: z.string().meta({ description: 'Data source of the measurement' }),
    time: iso8601DateTimeSchema.meta({ description: 'Measurement time' }),
    value: z.number().meta({ description: "The value, in the metric's unit" }),
  })
  .meta({ description: 'One measurement of a metric', id: 'Measurement' })

export type Measurement = z.infer<typeof measurementSchema>

export const metricListEntrySchema = z
  .object({
    calculated: z.boolean().meta({
      description:
        'Aurboda calculates and stores the values itself, so they cannot be written, edited or deleted',
    }),
    derived_from: z.string().optional().meta({
      description:
        'The metric this one is worked out from when it is read; it then has no measurements of its own, and no `latest`',
    }),
    description: z.string().optional().meta({ description: "A custom metric's own description" }),
    display_name: z.string().meta({ description: 'What the metric is called' }),
    first_time: iso8601DateTimeSchema.optional().meta({ description: 'Time of the first measurement' }),
    group: metricListGroupKeySchema,
    latest: measurementSchema.optional().meta({ description: 'The latest measurement; absent without one' }),
    name: z.string().meta({ description: 'Metric name, as every other operation takes it' }),
    origin: metricOriginSchema,
    unit: z.string().meta({ description: 'The unit the metric is stored in' }),
  })
  .meta({ description: 'A metric with its latest measurement', id: 'MetricListEntry' })

export type MetricListEntry = z.infer<typeof metricListEntrySchema>

export const metricListGroupSchema = z
  .object({
    key: metricListGroupKeySchema,
    name: z.string().meta({ description: 'Display name' }),
  })
  .meta({ description: 'A group of the metric list', id: 'MetricListGroup' })

export type MetricListGroup = z.infer<typeof metricListGroupSchema>

export const metricListSchema = z
  .object({
    groups: z.array(metricListGroupSchema).meta({
      description: 'The groups that have a metric, in display order',
    }),
    metrics: z.array(metricListEntrySchema).meta({
      description: 'Every metric, by group in that order and then by display name',
    }),
  })
  .meta({
    description: "Every metric: built-in, the user's own, and stored without a definition",
    id: 'MetricList',
  })

export type MetricList = z.infer<typeof metricListSchema>

export const metricListResponseSchema = createDataResponseSchema(metricListSchema).meta({
  id: 'MetricListResponse',
})

export type MetricListResponse = z.infer<typeof metricListResponseSchema>
