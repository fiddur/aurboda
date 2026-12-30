import { z } from 'zod'

import { browserSegmentSchema } from './browser-segment.ts'
import {
  baseResponseSchema,
  createDataArrayResponseSchema,
  createDataResponseSchema,
  dataSourceSchema,
  iso8601DateTimeSchema,
  timeRangeQuerySchema,
} from './common.ts'
import { bucketSizeSchema } from './metrics.ts'
import { commentSchema } from './notes.ts'
import { ianaTimezoneSchema } from './timezone.ts'

export const productivityPartSchema = z
  .object({
    context: z.string().optional().meta({ description: 'The site of a browser part' }),
    duration_sec: z.number().int().meta({ description: 'Duration of the part in seconds' }),
    offset_sec: z.number().int().meta({ description: "Seconds from the record's start" }),
    resolved_category: z.array(z.string()).optional().meta({
      description: 'Resolved category path of the part, absent when no category matches',
    }),
    title: z.string().optional().meta({ description: 'Title of the part' }),
  })
  .meta({ id: 'ProductivityPart', description: 'A part of one record categorized on its own' })

export type ProductivityPart = z.infer<typeof productivityPartSchema>

export const productivityRecordSchema = z
  .object({
    browser_segments: z.array(browserSegmentSchema).optional().meta({
      description:
        'Browser details within this foreground event. An empty list means the details were cleared.',
    }),
    activity: z.string().meta({ description: 'Activity/application name' }),
    category: z.string().optional().meta({ description: 'Original category (from RescueTime)' }),
    category_id: z.string().uuid().optional().meta({
      description: 'Screentime category ID (present when merge_by=category)',
    }),
    comments: z.array(commentSchema).optional().meta({ description: 'Attached comments' }),
    deleted_at: iso8601DateTimeSchema.optional().meta({ description: 'Soft-delete timestamp' }),
    device_name: z.string().optional().meta({ description: 'Device name (from ActivityWatch)' }),
    duration_sec: z.number().int().meta({ description: 'Duration in seconds' }),
    end_time: iso8601DateTimeSchema,
    id: z.string().uuid().optional().meta({ description: 'Productivity record ID' }),
    is_mobile: z.boolean().optional().meta({ description: 'Whether activity was on mobile' }),
    parts: z.array(productivityPartSchema).optional().meta({
      description:
        'Parts of the record categorized on their own; present on a single record that has stored parts',
    }),
    productivity: z.number().int().optional().meta({
      description: 'Productivity score (-2 to 2)',
      example: 2,
    }),
    resolved_category: z.array(z.string()).optional().meta({
      description: 'Resolved category path from screentime rules, e.g. ["Work", "Programming"]',
    }),
    source: dataSourceSchema.optional(),
    source_ids: z
      .array(z.string().uuid())
      .optional()
      .meta({ description: 'IDs of all constituent records when spans were merged' }),
    start_time: iso8601DateTimeSchema,
    title: z.string().optional().meta({ description: 'Window title (from ActivityWatch)' }),
  })
  .meta({ id: 'ProductivityRecord' })

export type ProductivityRecord = z.infer<typeof productivityRecordSchema>

export const productivityQuerySchema = timeRangeQuerySchema
  .extend({
    merge_by: z
      .enum(['category'])
      .optional()
      .meta({
        description:
          'Merge strategy: "category" merges by resolved_category with overlap promotion ' +
          '(interleaved subcategories promoted to parent). When set, merge_gap_ms controls gap tolerance.',
      }),
    merge_gap_ms: z
      .string()
      .optional()
      .meta({ description: 'Merge gap tolerance in ms (default 120000 = 2 min)', example: '600000' }),
  })
  .meta({ id: 'ProductivityQuery' })

export type ProductivityQuery = z.infer<typeof productivityQuerySchema>

export const screentimeCategoryInfoSchema = z
  .object({
    color: z.string().optional().meta({ description: 'Category color (hex)' }),
    name: z.array(z.string()).meta({ description: 'Category path, e.g. ["Work & Dev", "Software Dev"]' }),
    score: z.number().int().optional().meta({ description: 'Productivity score (-2 to 2)' }),
  })
  .meta({ id: 'ScreentimeCategoryInfo' })

/** When merge_by=category, includes a `categories` map keyed by category UUID. */
export const productivityResponseSchema = createDataArrayResponseSchema(productivityRecordSchema)
  .extend({
    categories: z
      .record(z.string(), screentimeCategoryInfoSchema)
      .optional()
      .meta({ description: 'Category metadata map keyed by UUID (present when merge_by=category)' }),
  })
  .meta({ id: 'ProductivityResponse' })

export type ProductivityResponse = z.infer<typeof productivityResponseSchema>

export const productivityRecordResponseSchema = createDataResponseSchema(productivityRecordSchema).meta({
  id: 'ProductivityRecordResponse',
})

export type ProductivityRecordResponse = z.infer<typeof productivityRecordResponseSchema>

export const distinctAppSchema = z
  .object({
    activity: z.string().meta({ description: 'Application name' }),
    is_site: z
      .boolean()
      .optional()
      .meta({ description: 'True when `title` is the site of browser time, not a window title' }),
    last_seen: iso8601DateTimeSchema.meta({ description: 'Most recent occurrence' }),
    record_count: z.number().int().meta({ description: 'Number of productivity records' }),
    resolved_category: z.array(z.string()).optional().meta({
      description: 'Resolved category path from screentime rules',
    }),
    title: z.string().optional().meta({
      description: 'Window title, or the site for browser time a device reports',
    }),
    total_duration_sec: z.number().int().meta({ description: 'Total duration in seconds' }),
  })
  .meta({ id: 'DistinctApp' })

export type DistinctApp = z.infer<typeof distinctAppSchema>

export const distinctAppsQuerySchema = z
  .object({
    category_id: z.string().uuid().optional().meta({
      description:
        'Screentime category ID: only the apps resolved to this category or one of its subcategories',
    }),
  })
  .meta({ id: 'DistinctAppsQuery' })

export type DistinctAppsQuery = z.infer<typeof distinctAppsQuerySchema>

export const distinctAppsResponseSchema = createDataArrayResponseSchema(distinctAppSchema).meta({
  id: 'DistinctAppsResponse',
})

export type DistinctAppsResponse = z.infer<typeof distinctAppsResponseSchema>

export const screentimeBucketCategorySchema = z
  .object({
    path: z.array(z.string()).meta({ description: 'Category path, e.g. ["Work", "Programming"]' }),
    total_sec: z.number().int().meta({ description: 'Total duration in seconds for this category' }),
  })
  .meta({ id: 'ScreentimeBucketCategory' })

export const screentimeBucketSchema = z
  .object({
    categories: z.array(screentimeBucketCategorySchema).meta({
      description: 'Duration per resolved category within this bucket',
    }),
    end: iso8601DateTimeSchema.meta({ description: 'Bucket end time' }),
    start: iso8601DateTimeSchema.meta({ description: 'Bucket start time' }),
    total_sec: z.number().int().meta({ description: 'Total screentime duration in seconds' }),
  })
  .meta({ id: 'ScreentimeBucket' })

export type ScreentimeBucket = z.infer<typeof screentimeBucketSchema>

export const screentimeBucketedQuerySchema = timeRangeQuerySchema
  .extend({
    bucket: bucketSizeSchema,
    tz: ianaTimezoneSchema.optional().meta({
      description: 'IANA timezone for bucket alignment (e.g. "Europe/Stockholm"). Defaults to UTC.',
      example: 'Europe/Stockholm',
    }),
  })
  .meta({ id: 'ScreentimeBucketedQuery' })

export type ScreentimeBucketedQuery = z.infer<typeof screentimeBucketedQuerySchema>

export const screentimeBucketedResponseSchema = baseResponseSchema
  .extend({
    bucket: bucketSizeSchema.optional(),
    buckets: z.array(screentimeBucketSchema).optional(),
    end: iso8601DateTimeSchema.optional(),
    start: iso8601DateTimeSchema.optional(),
  })
  .meta({ id: 'ScreentimeBucketedResponse' })

export type ScreentimeBucketedResponse = z.infer<typeof screentimeBucketedResponseSchema>

export const topAppsQuerySchema = timeRangeQuerySchema
  .extend({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(50)
      .default(10)
      .meta({ description: 'Maximum number of apps to return (default 10)' }),
  })
  .meta({ id: 'TopAppsQuery' })

export type TopAppsQuery = z.infer<typeof topAppsQuerySchema>

export const topAppSchema = z
  .object({
    hours: z.number().meta({ description: 'Hours in the window, one decimal' }),
    name: z.string().meta({ description: 'Application or site name' }),
  })
  .meta({ id: 'TopApp' })

export type TopApp = z.infer<typeof topAppSchema>

export const topAppsSchema = z
  .object({
    distinct_apps: z.number().int().meta({ description: 'Distinct apps used in the window' }),
    items: z.array(topAppSchema).meta({ description: 'The most used apps, most hours first' }),
    total_hours: z.number().meta({ description: 'Screen time in the window (hours, one decimal)' }),
  })
  .meta({
    description:
      'Screen time in a window grouped by app, leaving out records in categories excluded from screen time',
    id: 'TopApps',
  })

export type TopApps = z.infer<typeof topAppsSchema>

export const topAppsResponseSchema = createDataResponseSchema(topAppsSchema).meta({ id: 'TopAppsResponse' })

export type TopAppsResponse = z.infer<typeof topAppsResponseSchema>

export const uncategorizedAppsQuerySchema = timeRangeQuerySchema
  .extend({
    limit: z.coerce
      .number()
      .int()
      .min(1)
      .max(500)
      .default(50)
      .meta({ description: 'Maximum number of apps to return (default 50)' }),
    titles: z.coerce
      .number()
      .int()
      .min(0)
      .max(50)
      .default(5)
      .meta({ description: 'Most used window titles to return per app (default 5, 0 for none)' }),
  })
  .meta({ id: 'UncategorizedAppsQuery' })

export type UncategorizedAppsQuery = z.infer<typeof uncategorizedAppsQuerySchema>

export const screenTimeViews = ['records', 'buckets', 'top_apps', 'uncategorized_apps'] as const

export type ScreenTimeView = (typeof screenTimeViews)[number]

/** `limit` admits what `uncategorized_apps` does; `top_apps` takes fewer, which its own schema checks. */
export const queryScreenTimeToolSchema = timeRangeQuerySchema
  .extend({
    bucket: bucketSizeSchema.optional().meta({
      description:
        'Only for buckets, which needs it: the bucket size, {number}{unit} where unit is s (seconds), m (minutes), h (hours), d (days), w (weeks) or M (months), e.g. 15m',
    }),
    limit: uncategorizedAppsQuerySchema.shape.limit.unwrap().optional().meta({
      description:
        'How many apps to return: for top_apps default 10, at most 50; for uncategorized_apps default 50, at most 500',
    }),
    titles: uncategorizedAppsQuerySchema.shape.titles.unwrap().optional().meta({
      description:
        'Only for uncategorized_apps: most used window titles to return per app (default 5, 0 for none, at most 50)',
    }),
    view: z.enum(screenTimeViews).optional().meta({
      description:
        'records (default); buckets: time per category and bucket; top_apps: time per app; uncategorized_apps: apps no category matches',
    }),
  })
  .meta({ description: 'Input for querying screen time over MCP', id: 'QueryScreenTimeToolInput' })

export const uncategorizedAppTitleSchema = z
  .object({
    is_site: z
      .boolean()
      .optional()
      .meta({ description: 'True when `title` is the site of browser time, not a window title' }),
    last_seen: iso8601DateTimeSchema.meta({ description: 'Most recent occurrence in the window' }),
    record_count: z.number().int().meta({ description: 'Number of productivity records in the window' }),
    title: z.string().meta({ description: 'Window title, or the site for browser time a device reports' }),
    total_duration_sec: z.number().int().meta({ description: 'Total duration in the window, in seconds' }),
  })
  .meta({ id: 'UncategorizedAppTitle' })

export type UncategorizedAppTitle = z.infer<typeof uncategorizedAppTitleSchema>

export const uncategorizedAppSchema = z
  .object({
    activity: z.string().meta({ description: 'Application or site name' }),
    last_seen: iso8601DateTimeSchema.meta({ description: 'Most recent occurrence in the window' }),
    record_count: z.number().int().meta({ description: 'Number of productivity records in the window' }),
    title_count: z
      .number()
      .int()
      .meta({ description: 'Distinct window titles and sites of this app in the window' }),
    titles: z.array(uncategorizedAppTitleSchema).meta({
      description: 'The most used window titles and sites, most time first, at most `titles` of them',
    }),
    total_duration_sec: z.number().int().meta({ description: 'Total duration in the window, in seconds' }),
  })
  .meta({ id: 'UncategorizedApp' })

export type UncategorizedApp = z.infer<typeof uncategorizedAppSchema>

export const uncategorizedAppsSchema = z
  .object({
    distinct_apps: z
      .number()
      .int()
      .meta({ description: 'All uncategorized apps in the window, before `limit`' }),
    items: z.array(uncategorizedAppSchema).meta({ description: 'The uncategorized apps, most time first' }),
    total_duration_sec: z
      .number()
      .int()
      .meta({ description: 'All uncategorized screen time in the window, in seconds, before `limit`' }),
  })
  .meta({
    description: 'Screen time in a window that no screen-time category matches, grouped by app',
    id: 'UncategorizedApps',
  })

export type UncategorizedApps = z.infer<typeof uncategorizedAppsSchema>

export const uncategorizedAppsResponseSchema = createDataResponseSchema(uncategorizedAppsSchema).meta({
  id: 'UncategorizedAppsResponse',
})

export type UncategorizedAppsResponse = z.infer<typeof uncategorizedAppsResponseSchema>
