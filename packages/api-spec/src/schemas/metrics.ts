import { z } from 'zod'

import {
  baseResponseSchema,
  customMetricDefinitionSchema,
  iso8601DateTimeSchema,
  metricAggregationSchema,
  metricBetterSchema,
  metricTypeSchema,
  timeRangeQuerySchema,
  timeWeightedAveragesNote,
  validMetrics,
} from './common.ts'
import { excludeFlaggedSchema, flaggedExclusionSchema } from './flagged-windows.ts'
import { ianaTimezoneSchema } from './timezone.ts'

const metricValueSchema = z.number().meta({ description: 'Metric value' })

const givenUnitSchema = z.string().min(1).max(30).optional().meta({
  description:
    "The unit the value is given in. Converted to the unit the metric is stored in when the metric is a built-in catalogue metric (GET /metric-catalog) and the unit is one it accepts; refused when it cannot be converted. Left out, the value is taken to be in the metric's unit.",
  example: 'mg/dL',
})

/** Validation against the user's custom metrics happens at the service layer. */
const metricNameSchema = z.string().min(1).max(50).meta({
  description:
    'Metric name: a built-in metric, a custom metric, or a name or alias from the built-in metric catalogue (GET /metric-catalog), which is added on first use',
  example: 'heart_rate',
})

export const metricDataPointSchema = z
  .object({
    source: z
      .string()
      .optional()
      .meta({ description: 'Data source (e.g., "manual", "oura", "health_connect")' }),
    time: iso8601DateTimeSchema,
    value: metricValueSchema,
  })
  .meta({ id: 'MetricDataPoint' })

export type MetricDataPoint = z.infer<typeof metricDataPointSchema>

export const queryMetricsResponseSchema = baseResponseSchema
  .extend({
    count: z.number().int().optional().meta({ description: 'Number of data points' }),
    data: z.array(metricDataPointSchema).optional(),
    metric: metricNameSchema.optional(),
    unit: z.string().optional().meta({ description: 'Unit of measurement', example: 'bpm' }),
  })
  .meta({ id: 'QueryMetricsResponse' })

export type QueryMetricsResponse = z.infer<typeof queryMetricsResponseSchema>

export const queryMetricsParamsSchema = z
  .object({
    metric: metricTypeSchema,
  })
  .meta({ id: 'QueryMetricsParams' })

export type QueryMetricsParams = z.infer<typeof queryMetricsParamsSchema>

export const queryMetricsQuerySchema = timeRangeQuerySchema.meta({ id: 'QueryMetricsQuery' })

export type QueryMetricsQuery = z.infer<typeof queryMetricsQuerySchema>

export const addMetricBodySchema = z
  .object({
    metric: metricNameSchema,
    time: iso8601DateTimeSchema.optional().meta({
      description: 'Measurement time (defaults to current time)',
    }),
    unit: givenUnitSchema,
    value: metricValueSchema.meta({ example: 72 }),
  })
  .meta({ id: 'AddMetricBody' })

export type AddMetricBody = z.infer<typeof addMetricBodySchema>

export const addMetricResponseSchema = baseResponseSchema
  .extend({
    entity_id: z.string().optional().meta({
      description: 'Composite entity ID for the created metric point (format: time|metric|source)',
    }),
    metric: z.string().optional().meta({
      description: 'The metric the value was stored under (a catalogue alias resolves to its name)',
    }),
    time: iso8601DateTimeSchema.optional().meta({ description: 'Measurement time' }),
    unit: z.string().optional().meta({ description: 'The unit the value is stored in' }),
    value: z.number().optional().meta({ description: 'The value as stored, after any unit conversion' }),
  })
  .meta({ id: 'AddMetricResponse' })

export type AddMetricResponse = z.infer<typeof addMetricResponseSchema>

export const bulkMetricItemSchema = z
  .object({
    metric: metricNameSchema,
    source: z.string().min(1).max(50).optional().meta({ description: 'Data source (defaults to "aurboda")' }),
    time: iso8601DateTimeSchema.meta({ description: 'Measurement time (required for bulk inserts)' }),
    unit: givenUnitSchema,
    value: metricValueSchema.meta({ example: 36.03 }),
  })
  .meta({ id: 'BulkMetricItem' })

export type BulkMetricItem = z.infer<typeof bulkMetricItemSchema>

export const bulkMetricsBodySchema = z
  .object({
    data: z
      .array(bulkMetricItemSchema)
      .min(1)
      .max(10_000)
      .meta({ description: 'Array of metric data points (max 10,000 per request)' }),
    source: z
      .string()
      .min(1)
      .max(50)
      .optional()
      .meta({ description: 'Default data source for all items (defaults to "aurboda")' }),
  })
  .meta({
    description: 'Bulk insert metric data points for efficient batch imports.',
    id: 'BulkMetricsBody',
  })

export type BulkMetricsBody = z.infer<typeof bulkMetricsBodySchema>

export const bulkMetricErrorSchema = z
  .object({
    error: z.string().meta({ description: 'Error message' }),
    index: z.number().int().meta({ description: 'Zero-based index of the failed item' }),
  })
  .meta({ id: 'BulkMetricError' })

export type BulkMetricError = z.infer<typeof bulkMetricErrorSchema>

export const bulkMetricsResponseSchema = baseResponseSchema
  .extend({
    errors: z.array(bulkMetricErrorSchema).optional().meta({ description: 'Per-item validation errors' }),
    inserted: z.number().int().optional().meta({ description: 'Number of successfully inserted items' }),
  })
  .meta({ id: 'BulkMetricsResponse' })

export type BulkMetricsResponse = z.infer<typeof bulkMetricsResponseSchema>

export const addCustomMetricBodySchema = customMetricDefinitionSchema
  .extend({
    separate_metric: z.boolean().optional().meta({
      description:
        'Create the metric even when its name is an alias of a built-in catalogue metric (e.g. `ldl`, which is `ldl_cholesterol`); without it such a name is refused with a pointer to the built-in metric',
    }),
  })
  .meta({ id: 'AddCustomMetricBody' })

export type AddCustomMetricBody = z.infer<typeof addCustomMetricBodySchema>

/** All fields are optional; null clears minValue/maxValue. */
export const updateCustomMetricBodySchema = z
  .object({
    aggregation: metricAggregationSchema.optional().meta({
      description: "Metric kind: 'sum' for amounts (missing days count as 0), 'avg' for levels",
    }),
    better: metricBetterSchema.optional().meta({
      description: "Which change is an improvement: 'higher', 'lower' or 'neutral'",
    }),
    description: z.string().optional().meta({ description: 'Human-readable description' }),
    include_in_daily_summary: z.boolean().optional().meta({
      description:
        'When true, surface this metric in get_daily_summary under metrics_today and metrics_latest.',
    }),
    max_value: z
      .number()
      .nullable()
      .optional()
      .meta({ description: 'Maximum allowed value (null to clear)' }),
    min_value: z
      .number()
      .nullable()
      .optional()
      .meta({ description: 'Minimum allowed value (null to clear)' }),
    unit: z
      .string()
      .min(1)
      .max(20)
      .optional()
      .meta({ description: 'Unit of measurement (e.g., "score", "mg")' }),
  })
  .meta({ id: 'UpdateCustomMetricBody' })

export type UpdateCustomMetricBody = z.infer<typeof updateCustomMetricBodySchema>

/** Together with the metric's name, what identifies one measurement. */
export const measurementKeyQuerySchema = z
  .object({
    source: z.string().describe('Data source of the measurement'),
    time: iso8601DateTimeSchema.meta({ description: 'Time of the measurement (must match exactly)' }),
  })
  .meta({ id: 'MeasurementKeyQuery' })

export type MeasurementKeyQuery = z.infer<typeof measurementKeyQuerySchema>

export const deleteMetricQuerySchema = measurementKeyQuerySchema

export type DeleteMetricQuery = MeasurementKeyQuery

export const deleteMetricResponseSchema = baseResponseSchema
  .extend({
    deleted: z.boolean().meta({ description: 'Whether the measurement was deleted' }),
    metric: z.string().optional().meta({ description: 'Metric name' }),
    source: z.string().optional().meta({ description: 'Data source' }),
    time: iso8601DateTimeSchema.optional().meta({ description: 'Measurement time' }),
  })
  .meta({ id: 'DeleteMetricResponse' })

export type DeleteMetricResponse = z.infer<typeof deleteMetricResponseSchema>

export const deleteMetricDataResponseSchema = baseResponseSchema
  .extend({
    deleted_count: z.number().int().optional().meta({ description: 'Number of manual measurements deleted' }),
    metric: z.string().optional().meta({ description: 'Metric name' }),
  })
  .meta({ description: 'The manual measurements of a metric deleted', id: 'DeleteMetricDataResponse' })

export type DeleteMetricDataResponse = z.infer<typeof deleteMetricDataResponseSchema>

export const customMetricResponseSchema = baseResponseSchema
  .extend({
    data: customMetricDefinitionSchema.optional(),
  })
  .meta({ id: 'CustomMetricResponse' })

export type CustomMetricResponse = z.infer<typeof customMetricResponseSchema>

export const customMetricsListResponseSchema = baseResponseSchema
  .extend({
    data: z.array(customMetricDefinitionSchema).optional(),
  })
  .meta({ id: 'CustomMetricsListResponse' })

export type CustomMetricsListResponse = z.infer<typeof customMetricsListResponseSchema>

export const bucketSizeSchema = z
  .string()
  .regex(/^\d+[smhdwM]$/, 'Must be {number}{unit} where unit is s, m, h, d, w, or M')
  .meta({
    description:
      'Bucket size: {number}{unit} where unit is s (seconds), m (minutes), h (hours), d (days), w (weeks), M (months)',
    example: '15m',
    id: 'BucketSize',
  })

export type BucketSize = z.infer<typeof bucketSizeSchema>

export const bucketMetricStatsSchema = z
  .object({
    avg: z.number().meta({
      description: `Average value in bucket. For buckets wider than 5 minutes: ${timeWeightedAveragesNote}`,
    }),
    count: z.number().int().meta({ description: 'Number of data points' }),
    first_time: iso8601DateTimeSchema.meta({
      description: 'Time of the first measurement in the bucket',
    }),
    last_time: iso8601DateTimeSchema.meta({
      description: 'Time of the last measurement in the bucket',
    }),
    max: z.number().meta({ description: 'Maximum value in bucket' }),
    min: z.number().meta({ description: 'Minimum value in bucket' }),
    sum: z
      .number()
      .optional()
      .meta({ description: 'Sum of values in bucket (present for cumulative metrics)' }),
  })
  .meta({ id: 'BucketMetricStats' })

export type BucketMetricStats = z.infer<typeof bucketMetricStatsSchema>

/** Not all metrics have data in every bucket, so only present metrics are included. */
export const metricBucketSchema = z
  .object({
    end: iso8601DateTimeSchema.meta({ description: 'Bucket end time' }),
    metrics: z.record(z.string(), bucketMetricStatsSchema).meta({
      description: 'Aggregated stats per metric (only metrics with data in this bucket are included)',
    }),
    start: iso8601DateTimeSchema.meta({ description: 'Bucket start time' }),
  })
  .meta({ id: 'MetricBucket' })

export type MetricBucket = z.infer<typeof metricBucketSchema>

export const metricsBucketAlignmentNote =
  "Buckets are laid from the given start in the timezone's wall-clock time: a daily bucket begins at start's local time of day (local midnight only when start is local midnight) and keeps it across daylight-saving changes."

export const metricsBucketedTzNote = `${metricsBucketAlignmentNote} Defaults to UTC.`

export const queryMetricsBucketedQuerySchema = timeRangeQuerySchema
  .extend({
    bucket: bucketSizeSchema,
    exclude: z.string().optional().meta({
      description: 'Comma-separated list of metrics to exclude (useful when fetching all)',
      example: 'training_impulse,activity_impulse',
    }),
    exclude_flagged: excludeFlaggedSchema,
    metrics: z.string().optional().meta({
      description: 'Comma-separated list of metrics (omit to fetch all metrics with data in the range)',
      example: 'heart_rate,hrv_rmssd',
    }),
    tz: ianaTimezoneSchema.optional().meta({
      description: `IANA timezone for bucket alignment (e.g. "Europe/Stockholm"). ${metricsBucketedTzNote}`,
      example: 'Europe/Stockholm',
    }),
  })
  .meta({ id: 'QueryMetricsBucketedQuery' })

export type QueryMetricsBucketedQuery = z.infer<typeof queryMetricsBucketedQuerySchema>

export const queryMetricsToolSchema = timeRangeQuerySchema
  .extend({
    bucket: bucketSizeSchema.optional().meta({
      description:
        'Aggregate into time buckets of this size: {number}{unit}, e.g. 15m, 1h or 1d. Without it single samples are returned',
    }),
    exclude: z.array(z.string()).optional().meta({
      description: 'Only with bucket: metrics to leave out (useful when fetching all)',
    }),
    exclude_flagged: excludeFlaggedSchema.meta({
      description:
        'Only with bucket: leave out the samples inside activities flagged exclude_from_baseline (a gathering, a festival); kept by default',
    }),
    metric: z
      .string()
      .optional()
      .meta({
        description: `Metric name; needed without bucket. Valid metrics: ${validMetrics.join(', ')}`,
      }),
    metrics: z.array(z.string()).optional().meta({
      description: 'Only with bucket: several metric names, valid as for metric. Omit both for all metrics',
    }),
  })
  .meta({ description: 'Input for querying metrics over MCP', id: 'QueryMetricsToolInput' })

export const queryMetricsBucketedResponseSchema = baseResponseSchema
  .extend({
    bucket: bucketSizeSchema.optional(),
    buckets: z.array(metricBucketSchema).optional(),
    end: iso8601DateTimeSchema.optional(),
    flagged_exclusion: flaggedExclusionSchema.optional(),
    start: iso8601DateTimeSchema.optional(),
  })
  .meta({ id: 'QueryMetricsBucketedResponse' })

export type QueryMetricsBucketedResponse = z.infer<typeof queryMetricsBucketedResponseSchema>

export const recalculateCaloriesBodySchema = z
  .object({
    end: iso8601DateTimeSchema.optional().meta({ description: 'End date/time' }),
    start: iso8601DateTimeSchema.optional().meta({ description: 'Start date/time' }),
  })
  .meta({
    description:
      'Recalculate calories burned from HR data for a time range. Without both start and end every day is recomputed in the background.',
    id: 'RecalculateCaloriesBody',
  })

export type RecalculateCaloriesBody = z.infer<typeof recalculateCaloriesBodySchema>

export const recalculateCaloriesResponseSchema = baseResponseSchema
  .extend({
    points_computed: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Total per-minute calorie points computed' }),
    points_stored: z
      .number()
      .int()
      .optional()
      .meta({ description: 'New points stored (excluding already-computed)' }),
    skipped_reason: z.string().optional().meta({ description: 'Reason computation was skipped, if any' }),
    bmr_source: z.enum(['lab', 'mifflin_st_jeor']).optional().meta({
      description: 'Source of BMR used: lab metric (basal_metabolic_rate) or Mifflin-St Jeor formula',
    }),
  })
  .meta({ id: 'RecalculateCaloriesResponse' })

export type RecalculateCaloriesResponse = z.infer<typeof recalculateCaloriesResponseSchema>

/**
 * Returns the most recent value for a metric regardless of age — useful for lab
 * data that may be months old (e.g. "what was the last VO2 max?").
 */
export const latestMetricQuerySchema = z
  .object({
    metric: metricNameSchema,
  })
  .meta({
    description: 'Query the most recent value for a metric regardless of age',
    id: 'LatestMetricQuery',
  })

export type LatestMetricQuery = z.infer<typeof latestMetricQuerySchema>

export const latestMetricResponseSchema = baseResponseSchema
  .extend({
    metric: metricNameSchema.optional(),
    source: z.string().optional().meta({ description: 'Data source of the latest value' }),
    time: iso8601DateTimeSchema.optional().meta({ description: 'Timestamp of the latest value' }),
    unit: z.string().optional().meta({ description: 'Unit of measurement' }),
    value: z.number().optional().meta({ description: 'The most recent value' }),
  })
  .meta({ id: 'LatestMetricResponse' })

export type LatestMetricResponse = z.infer<typeof latestMetricResponseSchema>

/** All time_series data is reassigned; the source definition is deleted. */
export const mergeCustomMetricBodySchema = z
  .object({
    source: metricNameSchema.meta({ description: 'Custom metric to merge away' }),
    target: metricNameSchema.meta({ description: 'Target metric to merge into (built-in or custom)' }),
  })
  .meta({ id: 'MergeCustomMetricBody' })

export type MergeCustomMetricBody = z.infer<typeof mergeCustomMetricBodySchema>

export const mergeCustomMetricResponseSchema = baseResponseSchema
  .extend({
    rows_reassigned: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Number of time_series rows moved to the target metric' }),
    rows_skipped: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Number of rows skipped due to duplicate (time, source) conflicts' }),
  })
  .meta({ id: 'MergeCustomMetricResponse' })

export type MergeCustomMetricResponse = z.infer<typeof mergeCustomMetricResponseSchema>
