/**
 * Auto-share rules: "share runs longer than 15 minutes automatically."
 *
 * A rule combines a **predicate** over a settled activity (type set, min/max
 * duration, min distance, source, data conditions) with a **share template** —
 * exactly the fields of a manual share. Rules are **off by default**: auto-publishing
 * physiological/location data is sensitive, so enabling one is a deliberate
 * act, and enabling only affects activities that arrive AFTER the enable
 * (`enabled_at` gates evaluation; nothing is shared retroactively).
 */
import { z } from 'zod'

import { baseResponseSchema, dataFieldNameSchema, iso8601DateTimeSchema, metricTypeSchema } from './common.ts'
import { dataFilterSchema } from './deduction-rules.ts'
import { feedPostMessageMaxLength, feedVisibilitySchema, postTagsInputSchema } from './feed.ts'

const scalarMetricKeySchema = z.string().min(1).max(64)

export const autoshareDataFilterSchema = dataFilterSchema
  .extend({
    field: dataFieldNameSchema.meta({ description: 'Activity data field key, e.g. `session_name`' }),
  })
  .refine((filter) => (filter.operator !== 'eq' && filter.operator !== 'neq') || filter.value !== undefined, {
    message: 'value is required for the eq and neq operators',
    path: ['value'],
  })
  .meta({ id: 'AutoshareDataFilter' })

export type AutoshareDataFilter = z.infer<typeof autoshareDataFilterSchema>

const dataFiltersDescription =
  'Conditions on the activity data fields, all must hold. A blank value counts as missing, so exists means the field has a value.'

const tagsDescription =
  'Hashtags for auto-created posts instead of your default tags (the activity-type tag still follows your settings, and `#tags` typed in the message are added); absent (or null on an update) uses your default tags'

const maxAgeHoursDescription =
  'Share only activities that ended at most this many hours before they arrived (the wait before sharing does not count); protects against history updates and imports publishing old activities'

const delayMinutesDescription =
  'Minutes to wait after the activity arrived before sharing it (10 to 1440). The pending-share notification is raised during the wait.'

/** The predicate + share-template fields shared by the rule, its add body, and its preview body. */
const autoshareRuleFields = {
  activity_types: z.array(z.string().min(1).max(64)).max(32).default([]).meta({
    description: 'Activity types the rule matches (e.g. `running`); empty matches any type',
  }),
  data_filters: z
    .array(autoshareDataFilterSchema)
    .max(16)
    .default([])
    .meta({ description: dataFiltersDescription }),
  delay_minutes: z
    .number()
    .int()
    .min(10)
    .max(1440)
    .default(10)
    .meta({ description: delayMinutesDescription }),
  include_chart: z
    .boolean()
    .default(false)
    .meta({ description: 'Attach the rendered heart-rate chart image to auto-created posts' }),
  include_exercises: z.boolean().default(false).meta({
    description: "Share the session's exercises (sets, e1RM, volume, records) in auto-created posts",
  }),
  include_exercise_trends: z.boolean().default(false).meta({
    description:
      "Also share each exercise's trend (the decaying best of e1RM and volume before and after this session) in auto-created posts; only with `include_exercises`",
  }),
  include_map: z
    .boolean()
    .default(false)
    .meta({ description: 'Attach the rendered route-map image to auto-created posts' }),
  included_metrics: z
    .array(scalarMetricKeySchema)
    .max(64)
    .default([])
    .meta({ description: 'Scalar-summary metric keys the auto-created post shares' }),
  max_age_hours: z.number().int().min(1).max(8760).default(24).meta({ description: maxAgeHoursDescription }),
  max_duration_seconds: z
    .number()
    .int()
    .positive()
    .optional()
    .meta({ description: 'Match only activities at most this long (merged span)' }),
  message: z.string().max(feedPostMessageMaxLength).optional().meta({
    description:
      "Fixed personal message for auto-created posts (plain text). A post's message is the activity's description (its user-written notes) followed by this; with neither, the post shares no text",
  }),
  min_distance_meters: z
    .number()
    .positive()
    .optional()
    .meta({ description: 'Match only activities covering at least this distance' }),
  min_duration_seconds: z
    .number()
    .int()
    .positive()
    .optional()
    .meta({ description: 'Match only activities at least this long (merged span)' }),
  name: z.string().min(1).max(255).meta({ description: 'Rule name' }),
  series_metrics: z.array(metricTypeSchema).max(64).default([]).meta({
    description: 'High-resolution series the auto-created post explicitly shares (off unless listed)',
  }),
  source: z
    .string()
    .min(1)
    .max(64)
    .optional()
    .meta({ description: 'Match only activities from this source (e.g. `garmin`)' }),
  tags: postTagsInputSchema.optional().meta({ description: tagsDescription }),
  visibility: feedVisibilitySchema.default('followers'),
}

export const autoshareRuleSchema = z
  .object({
    ...autoshareRuleFields,
    created_at: iso8601DateTimeSchema.meta({ description: 'Creation timestamp (ISO 8601)' }),
    data_filters: z.array(autoshareDataFilterSchema).meta({ description: dataFiltersDescription }),
    delay_minutes: z.number().int().meta({ description: delayMinutesDescription }),
    max_age_hours: z.number().int().meta({ description: maxAgeHoursDescription }),
    // On read, stored keys are plain strings (like FeedPost.series_metrics) —
    // the WRITE bodies validate them against the metric-type enum.
    series_metrics: z
      .array(z.string())
      .meta({ description: 'High-resolution series the auto-created post explicitly shares' }),
    enabled: z.boolean().meta({ description: 'Whether the rule is active (rules start disabled)' }),
    enabled_at: iso8601DateTimeSchema.nullable().meta({
      description:
        'When the rule was last enabled — only activities ingested after this are ever auto-shared',
    }),
    id: z.string().uuid().meta({ description: 'Rule ID' }),
    tags: z.array(z.string()).nullable().meta({ description: tagsDescription }),
    updated_at: iso8601DateTimeSchema.meta({ description: 'Last update timestamp (ISO 8601)' }),
  })
  .meta({ id: 'AutoshareRule' })

export type AutoshareRule = z.infer<typeof autoshareRuleSchema>

/**
 * Body for creating an auto-share rule. Always created DISABLED — enabling is a
 * separate, deliberate update so the UI can state what will leave the instance.
 */
export const addAutoshareRuleBodySchema = z.object(autoshareRuleFields).meta({ id: 'AddAutoshareRuleBody' })

export type AddAutoshareRuleBody = z.infer<typeof addAutoshareRuleBodySchema>

/** Body for updating an auto-share rule (all fields optional; `enabled: true` stamps `enabled_at`). */
export const updateAutoshareRuleBodySchema = z
  .object({
    activity_types: autoshareRuleFields.activity_types.removeDefault().optional(),
    data_filters: z
      .array(autoshareDataFilterSchema)
      .max(16)
      .optional()
      .meta({ description: `${dataFiltersDescription} Replaces the whole list.` }),
    delay_minutes: autoshareRuleFields.delay_minutes.removeDefault().optional(),
    enabled: z.boolean().optional().meta({ description: 'Enable/disable the rule' }),
    include_chart: z.boolean().optional(),
    include_exercises: z.boolean().optional(),
    include_exercise_trends: z.boolean().optional(),
    include_map: z.boolean().optional(),
    included_metrics: z.array(scalarMetricKeySchema).max(64).optional(),
    max_age_hours: autoshareRuleFields.max_age_hours.removeDefault().optional(),
    max_duration_seconds: z.number().int().positive().nullable().optional(),
    message: z.string().max(feedPostMessageMaxLength).nullable().optional(),
    min_distance_meters: z.number().positive().nullable().optional(),
    min_duration_seconds: z.number().int().positive().nullable().optional(),
    name: z.string().min(1).max(255).optional(),
    series_metrics: z.array(metricTypeSchema).max(64).optional(),
    source: z.string().min(1).max(64).nullable().optional(),
    tags: postTagsInputSchema.nullable().optional().meta({ description: tagsDescription }),
    visibility: feedVisibilitySchema.optional(),
  })
  .meta({ id: 'UpdateAutoshareRuleBody' })

export type UpdateAutoshareRuleBody = z.infer<typeof updateAutoshareRuleBodySchema>

export const autoshareRulesResponseSchema = baseResponseSchema
  .extend({
    post_counts: z.record(z.string(), z.number().int()).optional().meta({
      description: 'How many posts each rule has auto-created, keyed by rule id (the audit trail counts)',
    }),
    rules: z.array(autoshareRuleSchema),
  })
  .meta({ id: 'AutoshareRulesResponse' })

export type AutoshareRulesResponse = z.infer<typeof autoshareRulesResponseSchema>

export const autoshareRuleResponseSchema = baseResponseSchema
  .extend({ rule: autoshareRuleSchema.optional() })
  .meta({ id: 'AutoshareRuleResponse' })

export type AutoshareRuleResponse = z.infer<typeof autoshareRuleResponseSchema>

/**
 * Response for the rule preview: how many settled activities in the sample
 * window WOULD have matched the predicate (regardless of shared status and
 * `max_age_hours`) — shown before enabling, so the user knows what a rule
 * reaches.
 */
export const previewAutoshareRuleResponseSchema = baseResponseSchema
  .extend({
    sample_days: z.number().int().optional().meta({ description: 'Days sampled backwards from now' }),
    would_match: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Activities (merge groups) the predicate would have matched' }),
  })
  .meta({ id: 'PreviewAutoshareRuleResponse' })

export type PreviewAutoshareRuleResponse = z.infer<typeof previewAutoshareRuleResponseSchema>

export const skipAutoshareBodySchema = z
  .object({
    activity_id: z.string().uuid().meta({ description: 'The activity not to auto-share' }),
  })
  .meta({ id: 'SkipAutoshareBody' })

export type SkipAutoshareBody = z.infer<typeof skipAutoshareBodySchema>

export const skipAutoshareResponseSchema = baseResponseSchema
  .extend({
    activity_ids: z.array(z.string().uuid()).optional().meta({
      description: 'The activity and the rest of its merge group, none of which will be auto-shared',
    }),
  })
  .meta({ id: 'SkipAutoshareResponse' })

export type SkipAutoshareResponse = z.infer<typeof skipAutoshareResponseSchema>
