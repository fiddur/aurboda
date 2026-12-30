import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import { timeWeightedAveragesNote } from '../schemas/common.ts'
import {
  goalPreviewBodySchema,
  goalPreviewResponseSchema,
  goalStreaksResponseSchema,
  widgetGoalsProgressResponseSchema,
} from '../schemas/goals.ts'
import {
  measurementsQuerySchema,
  measurementsResponseSchema,
  updateMeasurementBodySchema,
  updateMeasurementResponseSchema,
} from '../schemas/measurements.ts'
import { metricListResponseSchema } from '../schemas/metric-list.ts'
import {
  addCustomMetricBodySchema,
  bulkMetricsBodySchema,
  bulkMetricsResponseSchema,
  customMetricResponseSchema,
  customMetricsListResponseSchema,
  deleteMetricDataResponseSchema,
  deleteMetricQuerySchema,
  deleteMetricResponseSchema,
  latestMetricResponseSchema,
  measurementKeyQuerySchema,
  mergeCustomMetricBodySchema,
  mergeCustomMetricResponseSchema,
  metricsBucketedTzNote,
  queryMetricsBucketedQuerySchema,
  queryMetricsBucketedResponseSchema,
  recalculateCaloriesBodySchema,
  recalculateCaloriesResponseSchema,
  updateCustomMetricBodySchema,
} from '../schemas/metrics.ts'
import { errorResponse } from './responses.ts'

const metricPathSchema = z.object({
  metric: z.string().meta({ description: 'Metric name, built-in or custom' }),
})

const customMetricPathSchema = z.object({
  name: z.string().meta({ description: 'Custom metric name' }),
})

export const paths: ZodOpenApiPathsObject = {
  '/goals/preview': {
    post: {
      description:
        'The current value of a goal that is not saved, computed as the progress of a saved one is: send what the goal measures, without its ID, min and max. Nothing is stored.',
      requestBody: { content: { 'application/json': { schema: goalPreviewBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: goalPreviewResponseSchema } },
          description: 'The current value, its unit and the name of the goal',
        },
        400: errorResponse(
          'Invalid body: an unknown kind of goal, a window that is not a duration or is longer than 1000 years, a trend without a pattern or with a half-life that is not in whole days or is over 3650, or a filter without its value',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Preview the value of a goal',
      tags: ['Goals'],
    },
  },
  '/goals/progress/widget': {
    get: {
      description:
        "Progress toward all user goals in a flat shape for home-screen widgets: current value, min/max targets, how much drops off tomorrow, a display title (the metric's display label for metric goals) and unit, and the goal's streak (days, state and, when open, how much more today needs) when it has one. The streak fields are left out when the streak cannot be computed.",
      responses: {
        200: {
          content: { 'application/json': { schema: widgetGoalsProgressResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get goal progress for widgets',
      tags: ['Goals'],
    },
  },
  '/goals/streaks': {
    get: {
      description:
        "Each goal's streak: how many finished days in a row it has been on target, ending yesterday (days before the goal's first data do not count), and with today's progress whether today is open (on target yesterday, short today, with what today needs), locked in (on target and cannot fall before the day ends, with what tomorrow needs) or on target. Separate from /goals/progress because it walks each goal's day-by-day history, which is slow for heart rate zone goals; poll it far less often.",
      responses: {
        200: {
          content: { 'application/json': { schema: goalStreaksResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get goal streaks',
      tags: ['Goals'],
    },
  },
  '/metrics': {
    get: {
      description:
        "List every metric with its latest measurement: the built-in ones, the user's custom metrics, and names that hold measurements without a definition. Each has its display name, unit, group and origin. A metric worked out from another one when it is read (`derived_from`) has no measurements of its own. The built-in metrics that are added on first use are in `GET /metric-catalog`.",
      responses: {
        200: {
          content: { 'application/json': { schema: metricListResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List metrics',
      tags: ['Metrics'],
    },
  },
  '/metrics/bucketed': {
    get: {
      description: `Query pre-aggregated health metrics in time buckets, each with min/max/avg/count per metric; cumulative metrics (steps, calories, ...) also carry a sum. Far smaller than the raw samples: about 96 buckets for a day at 15m. Without \`metrics\` every metric with data in the range is returned, less those in \`exclude\`. The bucket size is {number}{unit}, the unit one of s, m, h, d, w or M (e.g. 10s, 5m, 1h, 1d, 1w, 1M). tz: ${metricsBucketedTzNote} For buckets wider than 5 minutes: ${timeWeightedAveragesNote}`,
      requestParams: { query: queryMetricsBucketedQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: queryMetricsBucketedResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Query bucketed metrics',
      tags: ['Metrics'],
    },
  },
  '/metrics/bulk': {
    post: {
      description:
        'Bulk insert metric data points, up to 10,000 per call. Each item needs metric, value and time. An item metric may be a name or alias from the built-in metric catalogue (`GET /metric-catalog`), added as a custom metric on first use; an item unit is converted to the unit the metric is stored in when it is accepted, and refused otherwise. Items with validation errors are skipped (not inserted), and their errors are returned separately.',
      requestBody: { content: { 'application/json': { schema: bulkMetricsBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: bulkMetricsResponseSchema } },
          description: 'The items inserted, and the errors of those skipped',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add metrics in bulk',
      tags: ['Metrics'],
    },
  },
  '/metrics/custom': {
    get: {
      description: 'List all registered custom metric types of the user.',
      responses: {
        200: {
          content: { 'application/json': { schema: customMetricsListResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List custom metrics',
      tags: ['Metrics'],
    },
    post: {
      description:
        "Register a new custom metric type, for data not covered by the built-in metrics. include_in_daily_summary=true surfaces entries and the latest value in the daily summary. aggregation='sum' is for amounts (a dose, steps), so trends count days without samples as 0; the default 'avg' is for levels (weight, HR). better='higher' or 'lower' shows its trends as better or worse; the default 'neutral' as neither.",
      requestBody: { content: { 'application/json': { schema: addCustomMetricBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: customMetricResponseSchema } },
          description: 'The registered custom metric',
        },
        400: errorResponse(
          'Invalid body, a name that is a built-in metric or already exists, or a name from the metric catalogue (unless separate_metric)',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Add custom metric',
      tags: ['Metrics'],
    },
  },
  '/metrics/custom/merge': {
    post: {
      description:
        'Merge a custom metric into another metric (built-in or custom). All its data points are reassigned to the target metric and the source custom metric definition is deleted. Duplicate data points (same time and source) are skipped.',
      requestBody: { content: { 'application/json': { schema: mergeCustomMetricBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: mergeCustomMetricResponseSchema } },
          description: 'Merged',
        },
        400: errorResponse(
          'Invalid body, the same source and target, a computed metric, or a source or target that does not exist',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Merge custom metric',
      tags: ['Metrics'],
    },
  },
  '/metrics/custom/{name}': {
    delete: {
      description: 'Delete a custom metric type. Existing data for the metric is kept.',
      requestParams: { path: customMetricPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: customMetricResponseSchema } },
          description: 'Deleted',
        },
        404: errorResponse('Custom metric not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete custom metric',
      tags: ['Metrics'],
    },
    patch: {
      description:
        'Update a custom metric definition. Only provided fields are changed; min_value/max_value set to null clears them. include_in_daily_summary surfaces or hides the metric in the daily summary, aggregation sets the metric kind (sum: amount, avg: level), and better which change is an improvement (higher, lower or neutral).',
      requestBody: { content: { 'application/json': { schema: updateCustomMetricBodySchema } } },
      requestParams: { path: customMetricPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: customMetricResponseSchema } },
          description: 'The updated custom metric',
        },
        400: errorResponse('Invalid body'),
        404: errorResponse('Custom metric not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update custom metric',
      tags: ['Metrics'],
    },
  },
  '/metrics/latest/{metric}': {
    get: {
      description:
        'Get the most recent value of any metric regardless of age, such as a lab value that may be months old.',
      requestParams: { path: metricPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: latestMetricResponseSchema } },
          description: 'Successful response',
        },
        404: errorResponse('No value for the metric'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get latest metric value',
      tags: ['Metrics'],
    },
  },
  '/metrics/recalculate-calories': {
    post: {
      description:
        'Recalculate calories burned from heart-rate data for a time range, from the latest weight (any source), height, BMR (measured, or Mifflin-St Jeor) and resting heart rate with heart-rate-zone METs. Missing sex, birth date, weight or height is not an error: the answer is a 200 with `skipped_reason`. Send a JSON object; without both start and end every day is recomputed in the background, and the answer comes at once with `skipped_reason` saying so.',
      requestBody: {
        content: { 'application/json': { schema: recalculateCaloriesBodySchema } },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: recalculateCaloriesResponseSchema } },
          description: 'The points computed and stored, or that the full recomputation started',
        },
        400: errorResponse(
          'Invalid body: not a JSON object, or a start or end that is not an ISO 8601 date-time',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Recalculate calories',
      tags: ['Metrics'],
    },
  },
  '/metrics/{metric}': {
    delete: {
      description:
        'Delete a single measurement of a metric by its time and source (soft delete). Works for any source.',
      requestParams: { path: metricPathSchema, query: deleteMetricQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteMetricResponseSchema } },
          description: 'Deleted',
        },
        400: errorResponse('Invalid query, or a computed metric, which cannot be deleted'),
        404: errorResponse('Measurement not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete metric measurement',
      tags: ['Metrics'],
    },
    patch: {
      description:
        "Edit one measurement, addressed by its time and source: its value, its time or both. The edited value is stored as the user's own (source `aurboda`), whatever the source was, and takes the measurement's place together with its notes. Refused for a metric Aurboda calculates or works out from another one, for a value that belongs to a lab report, a check-in or a test, which is changed there, and for synced steps, distance and floors, which are counted per day (those can be deleted).",
      requestBody: { content: { 'application/json': { schema: updateMeasurementBodySchema } } },
      requestParams: { path: metricPathSchema, query: measurementKeyQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: updateMeasurementResponseSchema } },
          description: 'The measurement as it is now, with its new id',
        },
        400: errorResponse(
          'Invalid query or body, a value outside the range of the custom metric, or a measurement that cannot be edited',
        ),
        404: errorResponse('Measurement not found'),
        409: errorResponse('There is already a value of the user at the new time; nothing was changed'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update metric measurement',
      tags: ['Metrics'],
    },
  },
  '/metrics/{metric}/data': {
    delete: {
      description:
        'Delete all manual measurements of a metric (soft delete). Only manual entries are deleted; synced data is kept.',
      requestParams: { path: metricPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteMetricDataResponseSchema } },
          description: 'Deleted',
        },
        400: errorResponse('A computed metric, which cannot be deleted'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete manual metric data',
      tags: ['Metrics'],
    },
  },
  '/metrics/{metric}/measurements': {
    get: {
      description:
        "A page of a metric's measurements from every source it is read from, newest first, each with the id its notes are attached to. `until` starts the list at a time, `source` limits it to one source, and `next_cursor` of a page is the `cursor` of the next one.",
      requestParams: { path: metricPathSchema, query: measurementsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: measurementsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse(
          'Invalid query or cursor, or a metric that is worked out from another one and so has no measurements',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: "List a metric's measurements",
      tags: ['Metrics'],
    },
  },
}
