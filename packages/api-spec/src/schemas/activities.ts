import { z } from 'zod'

import { activityFeaturesSchema, runCategoryFilterSchema } from './activity-features.ts'
import {
  activityTypeSchema,
  baseResponseSchema,
  createDataArrayResponseSchema,
  createDataResponseSchema,
  durationMinutesSchema,
  hrZoneSecsSchema,
  iso8601DateTimeSchema,
  latSchema,
  lonSchema,
  metricTypeSchema,
  queryBooleanSchema,
  timeRangeQuerySchema,
} from './common.ts'
import { commentSchema, journalEntryRefsSchema } from './notes.ts'
import { activityRouteSummarySchema } from './routes.ts'
import { activitySegmentEffortSchema } from './segments.ts'

/**
 * Health Connect exercise types mapping.
 * Maps friendly names to Health Connect ExerciseSessionRecord type values.
 * @see https://developer.android.com/reference/kotlin/androidx/health/connect/client/records/ExerciseSessionRecord
 */
export const exerciseTypes = {
  badminton: 2,
  baseball: 4,
  basketball: 5,
  biking: 8,
  biking_stationary: 9,
  boot_camp: 10,
  boxing: 11,
  calisthenics: 13,
  cricket: 14,
  dancing: 16,
  elliptical: 25,
  exercise_class: 26,
  fencing: 27,
  football_american: 28,
  football_australian: 29,
  frisbee_disc: 31,
  golf: 32,
  guided_breathing: 33,
  gymnastics: 34,
  handball: 35,
  high_intensity_interval_training: 36,
  hiking: 37,
  ice_hockey: 38,
  ice_skating: 39,
  jump_rope: 41,
  martial_arts: 44,
  other_workout: 0,
  paddling: 46,
  paragliding: 47,
  pilates: 48,
  racquetball: 50,
  rock_climbing: 51,
  roller_hockey: 52,
  rowing: 53,
  rowing_machine: 54,
  rugby: 55,
  running: 56,
  running_treadmill: 57,
  sailing: 58,
  scuba_diving: 59,
  skating: 60,
  skiing: 61,
  snowboarding: 62,
  snowshoeing: 63,
  soccer: 64,
  softball: 65,
  squash: 66,
  stair_climbing: 68,
  stair_climbing_machine: 69,
  strength_training: 70,
  stretching: 71,
  surfing: 72,
  swimming_open_water: 73,
  swimming_pool: 74,
  table_tennis: 75,
  tennis: 76,
  volleyball: 78,
  walking: 79,
  water_polo: 80,
  weightlifting: 81,
  wheelchair: 82,
  yoga: 83,
} as const

export type ExerciseTypeName = keyof typeof exerciseTypes

export const exerciseTypeNames = Object.keys(exerciseTypes) as ExerciseTypeName[]

export const exerciseTypeSchema = z
  .enum(exerciseTypeNames as [ExerciseTypeName, ...ExerciseTypeName[]])
  .meta({
    description: 'Exercise type name',
    example: 'weightlifting',
    id: 'ExerciseTypeName',
  })

export const isValidExerciseType = (name: string): name is ExerciseTypeName => name in exerciseTypes

/**
 * True when an activity_type counts as a workout/exercise — either the generic
 * `'exercise'` bucket or one of the Health Connect exercise subtypes (running,
 * cycling, …). Used by widgets and summaries that count "workouts".
 */
export const isExerciseActivityType = (activityType: string): boolean =>
  activityType === 'exercise' || activityType in exerciseTypes

const exerciseTypesByValue = Object.fromEntries(
  Object.entries(exerciseTypes).map(([name, value]) => [value, name]),
) as Record<number, ExerciseTypeName>

export const getExerciseTypeName = (value: number): ExerciseTypeName | undefined =>
  exerciseTypesByValue[value]

export const getExerciseTypeValue = (name: ExerciseTypeName): number => exerciseTypes[name]

/**
 * Computed/extracted summary metrics for an activity.
 *
 * These are surface-level aggregates derived from per-second time-series data
 * and/or summary fields stored in `data` JSONB. They are data-source-agnostic:
 * any source that populates the underlying time-series (Garmin, Strava,
 * Health Connect, FIT upload, etc.) will produce these values.
 */
export const activitySummaryMetricsSchema = z
  .object({
    avg_cadence: z.number().optional().meta({ description: 'Average run cadence (spm)' }),
    avg_ground_contact_time: z.number().optional().meta({ description: 'Average ground contact time (ms)' }),
    avg_hr: z.number().optional().meta({ description: 'Average heart rate (bpm)' }),
    avg_pace: z.number().optional().meta({ description: 'Average pace (seconds per kilometer)' }),
    avg_power: z.number().optional().meta({ description: 'Average power (W)' }),
    avg_speed: z.number().optional().meta({ description: 'Average speed (m/s)' }),
    avg_stride_length: z.number().optional().meta({ description: 'Average stride length (m)' }),
    body_battery_after: z
      .number()
      .optional()
      .meta({ description: 'Body battery score at activity end (0-100)' }),
    body_battery_before: z
      .number()
      .optional()
      .meta({ description: 'Body battery score at activity start (0-100)' }),
    calories: z.number().optional().meta({ description: 'Total calories burned (kcal)' }),
    distance: z.number().optional().meta({ description: 'Total distance (m)' }),
    elevation_gain: z.number().optional().meta({ description: 'Total elevation gain (m)' }),
    elevation_loss: z.number().optional().meta({ description: 'Total elevation loss (m)' }),
    max_hr: z.number().optional().meta({ description: 'Maximum heart rate (bpm)' }),
    steps: z.number().optional().meta({ description: 'Total step count' }),
    vo2_max: z.number().optional().meta({ description: 'VO2 max (mL/kg/min)' }),
  })
  .meta({
    description:
      'Summary metrics derived from per-second time-series and stored summary fields. Fields are populated only when underlying data is available.',
    id: 'ActivitySummaryMetrics',
  })

export type ActivitySummaryMetrics = z.infer<typeof activitySummaryMetricsSchema>

/**
 * All metrics computed for an activity at query time: HR-zone seconds,
 * average HRV, and the generic summary metrics. Returned by both the
 * single-activity detail endpoint and embedded into list-query results.
 *
 * "Computed" = derived from time-series and/or activity.data, not stored
 * directly on the activities row.
 */
export const activityComputedMetricsSchema = activitySummaryMetricsSchema
  .extend({
    avg_hrv: z.number().optional().meta({ description: 'Average HRV (ms) during the activity' }),
    hr_zone_secs: hrZoneSecsSchema.optional().meta({
      description: 'Time spent in each HR zone (for exercise)',
    }),
    steps_estimated: z.boolean().optional().meta({
      description:
        'True when `steps` was summed from the Health Connect step records the recording app wrote during the activity, because its source gave no step count',
    }),
  })
  .meta({ id: 'ActivityComputedMetrics' })

export type ActivityComputedMetrics = z.infer<typeof activityComputedMetricsSchema>

/** Most people one activity can be with. */
export const ACTIVITY_PEOPLE_MAX = 20

export const activityPersonSchema = z
  .object({
    id: z.string().uuid().meta({ description: 'Person ID' }),
    name: z.string().meta({ description: "The person's name, as it is now" }),
  })
  .meta({ description: 'Someone the activity was with', id: 'ActivityPerson' })

export type ActivityPerson = z.infer<typeof activityPersonSchema>

const activityPeopleInputSchema = z
  .array(z.string())
  .max(ACTIVITY_PEOPLE_MAX)
  .refine((ids) => new Set(ids).size === ids.length, 'People must be unique')
  .meta({
    description: `IDs of the people the activity was with (at most ${ACTIVITY_PEOPLE_MAX}). Private: never shared.`,
  })

const activityClientIdSchema = z.string().uuid().optional().meta({
  description:
    'Client-chosen ID that makes the create safe to retry: if an activity with this ID exists it is returned unchanged; if it was deleted the request is refused with 409',
})

export const activitySchema = activityComputedMetricsSchema
  .extend({
    activity_type: z.string().meta({ description: 'Activity type' }),
    comments: z.array(commentSchema).optional().meta({ description: 'Attached comments' }),
    data: z.record(z.string(), z.unknown()).optional(),
    deleted_at: iso8601DateTimeSchema.optional().meta({ description: 'Soft-delete timestamp' }),
    duration: durationMinutesSchema.optional(),
    end_time: iso8601DateTimeSchema.optional(),
    external_id: z.string().optional().meta({ description: 'External ID from source system' }),
    id: z.string().uuid().optional().meta({ description: 'Activity ID' }),
    override_target_ids: z.array(z.string().uuid()).optional().meta({
      description:
        'When non-empty, this activity is a user-edited aurboda override that hides the listed synced activities in merged views (#715, #735). One override may target multiple synced rows when claiming a cross-source merge group as a whole. Each target may be overridden by at most one override.',
    }),
    people: z.array(activityPersonSchema).optional().meta({
      description: 'The people the activity was with, by name; absent when none. Private: never in a share.',
    }),
    source: z.string().optional().meta({ description: 'Data source' }),
    start_time: iso8601DateTimeSchema,
    time_in_bed: durationMinutesSchema.optional().meta({
      description: 'Time in bed in minutes (end_time - start_time). Only present for sleep activities.',
    }),
    title: z.string().optional().meta({ description: 'Activity title' }),
    total_sleep: durationMinutesSchema.optional().meta({
      description:
        'Actual sleep time in minutes, excluding awake periods. Only present for sleep activities with stage data.',
    }),
  })
  .meta({ id: 'Activity' })

export type Activity = z.infer<typeof activitySchema>

export const sourceRecordSchema = z
  .object({
    activity_type: z.string().optional().meta({ description: 'Activity type (e.g. yoga, running)' }),
    data_origin: z.string().optional().meta({ description: 'Health Connect data origin package' }),
    end_time: iso8601DateTimeSchema.optional(),
    id: z.string().uuid().meta({ description: 'Activity ID' }),
    source: z.string().meta({ description: 'Data source' }),
    start_time: iso8601DateTimeSchema,
    title: z.string().optional().meta({ description: 'Activity title' }),
  })
  .meta({ description: 'Individual source record within a merged activity', id: 'SourceRecord' })

export type SourceRecord = z.infer<typeof sourceRecordSchema>

export const activityDetailSchema = activitySchema
  .extend({
    features: activityFeaturesSchema.optional().meta({
      description: 'Computed run features, when the activity has been analysed',
    }),
    has_track: z.boolean().optional().meta({
      description:
        'Whether GET /activities/{id}/track answers a stored GPS track for this activity; when false the track request would answer 404',
    }),
    journal_entries: journalEntryRefsSchema.optional(),
    merged_end_time: iso8601DateTimeSchema
      .optional()
      .meta({ description: 'Merged end time across all overlapping sources' }),
    merged_start_time: iso8601DateTimeSchema
      .optional()
      .meta({ description: 'Merged start time across all overlapping sources' }),
    route: activityRouteSummarySchema.optional().meta({
      description: 'The route the activity was matched to, when it has one',
    }),
    segment_efforts: z.array(activitySegmentEffortSchema).optional().meta({
      description:
        "The activity's timed passes over segments, in order along the activity; absent when it has none",
    }),
    source_records: z
      .array(sourceRecordSchema)
      .optional()
      .meta({ description: 'Individual source records when activity is merged from multiple sources' }),
  })
  .meta({ id: 'ActivityDetail' })

export type ActivityDetail = z.infer<typeof activityDetailSchema>

export const activitiesQuerySchema = timeRangeQuerySchema
  .extend({
    types: z.string().optional().meta({
      description: 'Comma-separated activity types to include',
      example: 'sleep,exercise',
    }),
    exclude_types: z.string().optional().meta({
      description: 'Comma-separated activity types to exclude',
      example: 'sleep,exercise,nap,rest',
    }),
    data_filter: z.string().optional().meta({
      description:
        'Filter by JSONB data field values. Format: "field:value" (comma-separated for multiple). Use "(none)" for null/empty.',
      example: 'partner:Sara',
    }),
    deduction_rule_id: z.string().uuid().optional().meta({
      description: 'Filter to activities created, enriched or retyped by a specific deduction rule',
    }),
    route_id: z.string().uuid().optional().meta({
      description: 'Filter to the activities matched to a route',
    }),
    category: runCategoryFilterSchema.optional().meta({
      description: 'Filter to activities carrying this run category (data.run_categories)',
    }),
    person_id: z.string().optional().meta({
      description:
        'Filter to the activities the person was with (a link on any row of the activity, through merges and overrides, counts, as on the person page). A person merged into another reads as the one kept; an unknown or deleted person is a 400.',
    }),
  })
  .meta({ id: 'ActivitiesQuery' })

export type ActivitiesQuery = z.infer<typeof activitiesQuerySchema>

export const activitiesResponseSchema = createDataArrayResponseSchema(activitySchema).meta({
  id: 'ActivitiesResponse',
})

export type ActivitiesResponse = z.infer<typeof activitiesResponseSchema>

export const addActivityBodySchema = z
  .object({
    activity_type: activityTypeSchema.meta({
      description:
        "Type of activity: one of the user's types, or a built-in catalogue type not used yet (`GET /activity-type-catalog`), which is then added to the user's types with its fields",
    }),
    data: z.record(z.string(), z.unknown()).optional().meta({
      description:
        "Structured data for this activity: the fields the type's data_schema declares (a `list` field is an array of objects, e.g. strength_training's `sets`), plus any extra keys. A set may carry `exercise_key`, a key from search_exercise_catalog, instead of or next to `exercise`: alone it names the set, next to a new name it maps that name to the catalogue entry; it is not stored on the set. `in_progress: true` marks a session still being logged (no end_time yet): it is not synced to Health Connect until a later update clears it; `POST /activities/start` and `POST /activities/{id}/stop` set and clear it for a timer. `plan_id`, the id of the strength plan the session was started from, must name one of the user's plans when it is set or changed (null clears it)",
    }),
    end_time: iso8601DateTimeSchema.optional().meta({
      description: 'End time (omit for point-in-time activities)',
    }),
    id: activityClientIdSchema,
    merge_span: z.number().int().positive().max(3600).optional().meta({
      description:
        'If provided, merge with existing activity of same type if its end_time is within this many seconds of new start_time. Max 3600.',
    }),
    notes: z.string().optional().meta({
      description:
        'Activity notes. For workouts, use format: "Exercise Name: reps×weight, reps×weight" per line.',
    }),
    people: activityPeopleInputSchema.optional(),
    start_time: iso8601DateTimeSchema.meta({ description: 'Start time of the activity' }),
    title: z
      .string()
      .optional()
      .meta({ description: 'Activity title (e.g., "Upper body", "Morning meditation")' }),
  })
  .meta({ id: 'AddActivityBody' })

export type AddActivityBody = z.infer<typeof addActivityBodySchema>

export const startActivityBodySchema = z
  .object({
    activity_type: addActivityBodySchema.shape.activity_type,
    data: z.record(z.string(), z.unknown()).optional().meta({
      description:
        'Structured data for this activity, as for `POST /activities`; `in_progress` is set by the server',
    }),
    id: activityClientIdSchema,
    notes: z.string().optional().meta({ description: 'Activity notes' }),
    people: activityPeopleInputSchema.optional(),
    start_time: iso8601DateTimeSchema
      .optional()
      .meta({ description: 'When the timer started; defaults to now' }),
    timer_id: z.uuid().optional().meta({
      description:
        "One of the type's timers with sounds: the server writes timer_id, planned_length_s and stops_at_length into data. The count-in is not logged: call start when the start sound plays",
    }),
    title: z.string().optional().meta({ description: 'Activity title' }),
  })
  .meta({
    description: 'Start a timer: an activity stored running (no end_time, `data.in_progress: true`)',
    id: 'StartActivityBody',
  })

export type StartActivityBody = z.infer<typeof startActivityBodySchema>

export const stopActivityBodySchema = z
  .object({
    data: z.record(z.string(), z.unknown()).optional().meta({
      description: "Structured data merged into the activity's data",
    }),
    end_time: iso8601DateTimeSchema.optional().meta({
      description: 'When the timer stopped; defaults to now, and is never before the start',
    }),
  })
  .meta({ description: 'Stop a running activity', id: 'StopActivityBody' })

export type StopActivityBody = z.infer<typeof stopActivityBodySchema>

export const activityConflictErrorSchema = z
  .object({
    error: z
      .string()
      .meta({ description: 'What went wrong, for a person to read; key on `error_code` instead' }),
    error_code: z.enum(['activity_deleted', 'not_running']).meta({
      description:
        '`activity_deleted`: the client-chosen id names an activity that was deleted; `not_running`: the activity is a point in time, not a timer',
    }),
    success: z.boolean().meta({ description: 'Always false' }),
  })
  .meta({
    description: 'The request conflicts with the state of the activity: nothing was done',
    id: 'ActivityConflictError',
  })

export type ActivityConflictError = z.infer<typeof activityConflictErrorSchema>

export const runningActivitiesResponseSchema = createDataArrayResponseSchema(activitySchema).meta({
  description: 'The running activities, newest first',
  id: 'RunningActivitiesResponse',
})

export type RunningActivitiesResponse = z.infer<typeof runningActivitiesResponseSchema>

const addedActivitySchema = z.object({
  activity_type: activityTypeSchema,
  end_time: iso8601DateTimeSchema.optional(),
  id: z.string().uuid(),
  start_time: iso8601DateTimeSchema,
  title: z.string().optional(),
})

export const addActivityResponseSchema = baseResponseSchema
  .extend({
    data: addedActivitySchema.optional(),
  })
  .meta({ id: 'AddActivityResponse' })

export type AddActivityResponse = z.infer<typeof addActivityResponseSchema>

export const uploadFitResponseSchema = baseResponseSchema
  .extend({
    data: z
      .union([addedActivitySchema, z.array(addedActivitySchema)])
      .optional()
      .meta({
        description: 'The activity the file held, or a list of them when it held more than one',
      }),
  })
  .meta({ description: 'The activities added from an uploaded FIT file', id: 'UploadFitResponse' })

export type UploadFitResponse = z.infer<typeof uploadFitResponseSchema>

export const deleteActivityParamsSchema = z
  .object({
    id: z.string().uuid().meta({ description: 'ID of the activity to delete' }),
  })
  .meta({ id: 'DeleteActivityParams' })

export type DeleteActivityParams = z.infer<typeof deleteActivityParamsSchema>

export const deleteActivityResponseSchema = baseResponseSchema.meta({ id: 'DeleteActivityResponse' })

export type DeleteActivityResponse = z.infer<typeof deleteActivityResponseSchema>

export const updateActivityBodySchema = z
  .object({
    activity_type: activityTypeSchema.optional().meta({
      description:
        "New activity type: one of the user's types, or a built-in catalogue type not used yet (`GET /activity-type-catalog`), which is then added to the user's types with its fields",
    }),
    data: z.record(z.string(), z.unknown()).optional().meta({
      description:
        "Updated structured data fields (merged with existing data). A set may carry `exercise_key`, a key from search_exercise_catalog, instead of or next to `exercise`: alone it names the set, next to a new name it maps that name to the catalogue entry; it is not stored on the set. Set `in_progress: false` (with end_time) to finish a session logged live, as `POST /activities/{id}/stop` does; while the stored data has `in_progress: true` the activity is not synced to Health Connect. `plan_id`, the id of the strength plan the session was started from, must name one of the user's plans when it is set or changed (null clears it)",
    }),
    end_time: iso8601DateTimeSchema
      .nullable()
      .optional()
      .meta({ description: 'New end time of the activity (null to clear)' }),
    notes: z.string().optional().meta({ description: 'New activity notes' }),
    override_target_ids: z.array(z.string().uuid()).min(1).optional().meta({
      description:
        'When the PATCH targets a synced activity from a merged view, the caller passes the full list of source ids the new override should claim. Defaults to just the targeted activity (single-target case).',
    }),
    people: activityPeopleInputSchema.optional().meta({
      description: `Replaces the people the activity was with (IDs, at most ${ACTIVITY_PEOPLE_MAX}); [] clears them, absent leaves them`,
    }),
    start_time: iso8601DateTimeSchema.optional().meta({ description: 'New start time of the activity' }),
    title: z.string().optional().meta({ description: 'New activity title' }),
  })
  .meta({ id: 'UpdateActivityBody' })

export type UpdateActivityBody = z.infer<typeof updateActivityBodySchema>

export const updateActivityParamsSchema = z
  .object({
    id: z.string().uuid().meta({ description: 'ID of the activity to update' }),
  })
  .meta({ id: 'UpdateActivityParams' })

export type UpdateActivityParams = z.infer<typeof updateActivityParamsSchema>

export const updateActivityResponseSchema = baseResponseSchema
  .extend({
    data: addedActivitySchema.optional(),
  })
  .meta({ id: 'UpdateActivityResponse' })

export type UpdateActivityResponse = z.infer<typeof updateActivityResponseSchema>

export const mergeActivitiesBodySchema = z
  .object({
    activity_ids: z
      .array(z.string().uuid())
      .min(2)
      .meta({ description: 'IDs of activities to merge (minimum 2)' }),
    notes: z.string().optional().meta({ description: 'Optional notes override for the merged activity' }),
    title: z.string().optional().meta({ description: 'Optional title override for the merged activity' }),
  })
  .meta({ id: 'MergeActivitiesBody', description: 'Request body for merging multiple activities into one' })

export type MergeActivitiesBody = z.infer<typeof mergeActivitiesBodySchema>

export const mergeActivitiesResponseSchema = baseResponseSchema
  .extend({
    data: activitySchema.optional(),
  })
  .meta({ id: 'MergeActivitiesResponse' })

export type MergeActivitiesResponse = z.infer<typeof mergeActivitiesResponseSchema>

export const nearbyActivitiesQuerySchema = z
  .object({
    hours: z.coerce
      .number()
      .positive()
      .max(168)
      .optional()
      .default(6)
      .meta({ description: 'Hours before/after to search for nearby activities, up to a week' }),
  })
  .meta({ id: 'NearbyActivitiesQuery' })

export type NearbyActivitiesQuery = z.infer<typeof nearbyActivitiesQuerySchema>

export const nearbyActivitiesResponseSchema = createDataArrayResponseSchema(activitySchema).meta({
  id: 'NearbyActivitiesResponse',
})

export type NearbyActivitiesResponse = z.infer<typeof nearbyActivitiesResponseSchema>

export const activityDetailResponseSchema = createDataResponseSchema(activityDetailSchema)
  .extend({
    referenced_rules: z
      .record(z.string(), z.string())
      .optional()
      .meta({ description: 'Map of rule ID to rule name for deduction rules referenced in activity data' }),
  })
  .meta({
    id: 'ActivityDetailResponse',
  })

export type ActivityDetailResponse = z.infer<typeof activityDetailResponseSchema>

export const resyncActivityDetailResponseSchema = baseResponseSchema
  .extend({
    points: z.number().int().meta({ description: 'Number of detail data points synced' }),
  })
  .meta({ id: 'ResyncActivityDetailResponse' })

export type ResyncActivityDetailResponse = z.infer<typeof resyncActivityDetailResponseSchema>

/**
 * Sentinel value for the activity full-detail `metrics` parameter that means
 * "every metric with data in the activity range". Defined as a constant so the
 * schema description, parser, and clients all agree.
 */
export const ALL_METRICS_SENTINEL = 'all'

/**
 * Query parameters for the activity full-detail endpoint.
 *
 * Lets callers opt in/out of expensive payload pieces (GPS, time-series) and
 * restrict to specific metrics to keep responses manageable.
 */
export const activityFullDetailQuerySchema = z
  .object({
    include_gps: queryBooleanSchema.optional().default(true).meta({
      description:
        "Include GPS trace if any locations exist for the activity time range: 'true'/'1' or 'false'/'0'. Default: true.",
    }),
    metrics: z
      .string()
      .optional()
      .meta({
        description: `Comma-separated metric names to include time-series for, or '${ALL_METRICS_SENTINEL}' for every metric with data. Omit for summary + GPS only.`,
        example: 'heart_rate,speed,run_cadence',
      }),
  })
  .meta({ id: 'ActivityFullDetailQuery' })

export type ActivityFullDetailQuery = z.infer<typeof activityFullDetailQuerySchema>

export const activityGpsPointSchema = z
  .object({
    lat: latSchema,
    lon: lonSchema,
    time: iso8601DateTimeSchema,
  })
  .meta({ id: 'ActivityGpsPoint' })

export type ActivityGpsPoint = z.infer<typeof activityGpsPointSchema>

/**
 * Per-metric time-series for an activity.
 *
 * `data` is a packed array of [time, value] tuples sorted by time.
 * If `bucket` was specified in the query the values are bucketed averages.
 */
export const activityMetricSeriesSchema = z
  .object({
    bucket: z.string().optional().meta({ description: 'Bucket size used (omitted for raw samples).' }),
    count: z.number().int().meta({ description: 'Number of points in the series' }),
    data: z
      .array(z.tuple([iso8601DateTimeSchema, z.number()]))
      .meta({ description: 'Array of [time, value] tuples sorted by time' }),
    metric: metricTypeSchema.or(z.string()).meta({ description: 'Metric name' }),
    unit: z.string().meta({ description: 'Unit of measurement' }),
  })
  .meta({ id: 'ActivityMetricSeries' })

export type ActivityMetricSeries = z.infer<typeof activityMetricSeriesSchema>

/**
 * Full activity detail with optional GPS trace and per-metric time-series.
 *
 * Designed for deep-dive analysis (route comparison, form analysis,
 * pace-by-grade studies). Lean fields (summary metrics, HR zones, comments)
 * are inherited from the regular activity-detail schema.
 */
export const activityFullDetailSchema = activityDetailSchema
  .extend({
    gps: z.array(activityGpsPointSchema).optional().meta({
      description: 'GPS trace covering the activity time range, if any locations are available.',
    }),
    metric_series: z.array(activityMetricSeriesSchema).optional().meta({
      description: 'Per-metric time-series during the activity time range.',
    }),
  })
  .meta({ id: 'ActivityFullDetail' })

export type ActivityFullDetail = z.infer<typeof activityFullDetailSchema>

export const activityFullDetailResponseSchema = createDataResponseSchema(activityFullDetailSchema)
  .extend({
    referenced_rules: z
      .record(z.string(), z.string())
      .optional()
      .meta({ description: 'Map of rule ID to rule name for deduction rules referenced in activity data' }),
  })
  .meta({ id: 'ActivityFullDetailResponse' })

export type ActivityFullDetailResponse = z.infer<typeof activityFullDetailResponseSchema>
