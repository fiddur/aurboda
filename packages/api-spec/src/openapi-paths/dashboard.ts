import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import {
  chartDataHttpQuerySchema,
  chartDataResponseSchema,
  chartFirstDayQuerySchema,
  chartFirstDayResponseSchema,
} from '../schemas/chart-data.ts'
import {
  dashboardDataQuerySchema,
  dashboardResponseSchema,
  dataPresenceQuerySchema,
  dataPresenceResponseSchema,
  updateDashboardInputSchema,
} from '../schemas/dashboard.ts'
import { notesResponseSchema } from '../schemas/journal-context.ts'
import { notesQueryRangeSchema, notesQuerySchema } from '../schemas/notes.ts'
import { queryRawRecordsQuerySchema, queryRawRecordsResponseSchema } from '../schemas/raw-records.ts'
import { dashboardDataResponseSchema } from '../schemas/social.ts'
import { trainingLoadQuerySchema, trainingLoadResponseSchema } from '../schemas/training-load.ts'
import { trendQuerySchema, trendResponseSchema } from '../schemas/trends.ts'
import { errorResponse } from './responses.ts'

const notesListQuerySchema = z.object({
  ...notesQuerySchema.partial().shape,
  ...notesQueryRangeSchema.partial().shape,
})

export const paths: ZodOpenApiPathsObject = {
  '/chart-data': {
    get: {
      description:
        'Bucketed chart data for tags, metrics, productivity categories, activity types or journal entries: time-bucketed aggregated values (count, sum, mean or max) suited to bar charts. A source other than the journal needs `pattern` or `activity_type_id` (`tag_definition_id` is its deprecated alias). With a `measure` (activity types with list items, such as strength sets), each session contributes that measure instead of its duration or count; `filter_field`/`filter_value` narrow it to one exercise or muscle group, and `breakdown_fields` (comma-separated) gives one series per value of each field, `@people` one per person, and for the journal `@tags`. Pass `tz` so days, weeks and months start at local midnight; omitted means UTC.',
      requestParams: { query: chartDataHttpQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: chartDataResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query, no source given, or a breakdown or filter the source cannot take'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get chart data',
      tags: ['Metrics'],
    },
  },
  '/chart-data/first-day': {
    get: {
      description:
        "The first local day (YYYY-MM-DD) with data for a chart source, where an all-time chart starts. Takes the source parameters the chart data and trend take, and `tz` (the user's setting when omitted). `first_day` is absent when the source has no data.",
      requestParams: { query: chartFirstDayQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: chartFirstDayResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get the first day of a chart source',
      tags: ['Metrics'],
    },
  },
  '/dashboard': {
    get: {
      description:
        "The authenticated user's home dashboard configuration, or the default one when none is saved.",
      responses: {
        200: {
          content: { 'application/json': { schema: dashboardResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get dashboard configuration',
      tags: ['Settings'],
    },
    put: {
      description: 'Replace the home dashboard configuration with the one given.',
      requestBody: { content: { 'application/json': { schema: updateDashboardInputSchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: dashboardResponseSchema } },
          description: 'The saved configuration',
        },
        400: errorResponse('Invalid configuration'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Save dashboard configuration',
      tags: ['Settings'],
    },
  },
  '/dashboard/data': {
    get: {
      description:
        'The data each widget of the home dashboard renders, keyed by widget id. A rolling dashboard answers each widget over its own lookback ending now, or, for a chart widget with a fixed `since` date, from that date to now (`period` and `window` are null). A calendar-period dashboard answers the latest finished period unless `period` is given (2026-10, 2026-W44 or 2026; it must be finished and match the granularity), with each figure compared against the previous period.',
      requestParams: { query: dashboardDataQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: dashboardDataResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse(
          'Invalid query, or a period that is not finished or does not match the granularity',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get dashboard data',
      tags: ['Summary'],
    },
  },
  '/dashboard/data-presence': {
    get: {
      description:
        'Whether each named metric and activity type has ever recorded anything for the user, at any time: `metrics` and `activity_types` are comma-separated names, and an activity type counts its subtypes. The dashboard hides a widget whose sources never have.',
      requestParams: { query: dataPresenceQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: dataPresenceResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get data presence',
      tags: ['Summary'],
    },
  },
  '/dashboard/reset': {
    post: {
      description: 'Drop the saved home dashboard configuration, so the default one is used again.',
      responses: {
        200: {
          content: { 'application/json': { schema: dashboardResponseSchema } },
          description: 'The default configuration',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Reset dashboard configuration',
      tags: ['Settings'],
    },
  },
  '/notes': {
    get: {
      description:
        'List comments in one of two ways. With `entity_type` and `entity_id`: every comment on that entity (for a metric, `entity_type` "metric" with `entity_id` "<iso_time>|<metric>|<source>"). With `from` and `to`: every comment anchored in the window — comments on entities, which inherit the entity\'s times, free-standing `time` comments, and `day` journal entries whose date is one of the window\'s local dates in `tz`; `include_context` adds each journal entry\'s context line and `needs_text` keeps only entries with a picture and no text. Each comment carries its thread in `replies`, oldest first; replies are never listed as top-level comments.',
      requestParams: { query: notesListQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: notesResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Neither an entity nor a complete window given, or an invalid value'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List comments',
      tags: ['Notes'],
    },
  },
  '/raw-records': {
    get: {
      description:
        'The upstream JSON payloads the sync integrations have stored, newest `recorded_at` first: to see what an external API actually returned when a sync ran clean but no activity or metric landed. Each record lists its top-level `data_keys`; `include_data=true` adds the full payload.',
      requestParams: { query: queryRawRecordsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: queryRawRecordsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Query raw sync records',
      tags: ['Sync'],
    },
  },
  '/training-load': {
    get: {
      description:
        'Training load from the Banister impulse-response model: ATL (fatigue, 7-day EMA), CTL (fitness, 42-day EMA) and TSB (form, CTL − ATL) per bucket, with the per-bucket training impulse (exercise TRIMP) and activity impulse (scaled active calories), per-workout TRIMP scores, how much of the TRIMP is estimated from duration rather than heart rate, and recovery zone thresholds from historical CTL.',
      requestParams: { query: trainingLoadQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: trainingLoadResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query or date'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get training load',
      tags: ['Activities'],
    },
  },
  '/trends': {
    get: {
      description:
        "Time-weighted trend of a tag, metric, activity type, productivity category or the journal, as an exponential moving average whose weight halves every `half_life_days`. A source other than the journal needs `pattern` or `activity_type_id` (`tag_definition_id` is its deprecated alias). `lookback_days` 0 starts the trend on the first day the source has data. With a `measure` (activity types only), the trend is the decaying best of that measure per session. `breakdown_fields` gives one trend per value of each field. `missing_days` (metrics only) counts days without samples as zero or skips them. `tz` defaults to the user's setting.",
      requestParams: { query: trendQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: trendResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query, or no source given'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get trend',
      tags: ['Metrics'],
    },
  },
}
