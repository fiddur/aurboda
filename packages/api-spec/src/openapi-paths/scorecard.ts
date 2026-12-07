import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { baseResponseSchemaMeta } from '../schemas/common.ts'
import {
  scorecardDefinitionSchema,
  scorecardQuerySchema,
  scorecardResponseSchema,
  scorecardTemplatesResponseSchema,
} from '../schemas/scorecard.ts'
import { errorResponse } from './responses.ts'

export const paths: ZodOpenApiPathsObject = {
  '/scorecard': {
    delete: {
      description: 'Delete the fitness scorecard. It can be restored with POST /scorecard/restore.',
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Scorecard deleted',
        },
        404: errorResponse('The user has no scorecard'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete fitness scorecard',
      tags: ['Activities'],
    },
    get: {
      description:
        "The user's fitness scorecard evaluated at `at` (default now): each row's value read from the metrics and strength sets Aurboda already has, within the row's window, its points against the reference (100 = reasonably fit), each area's score (the mean of its rows' points, each counted with at most 125) and the fitness score (the mean of the area scores). `scorecard` is null when the user has none; then `restorable` is true when a deleted one can be restored with POST /scorecard/restore. Each row with both a minimum and a reference also has `minimum_points`, the points the minimum would score.",
      requestParams: { query: scorecardQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: scorecardResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get fitness scorecard',
      tags: ['Activities'],
    },
    put: {
      description:
        "Create or replace the user's one fitness scorecard. Area ids must be unique among areas and row ids across the scorecard; an `exercise_key` must be a key of the exercise catalogue; `zero_at` must be on the worse side of a fixed reference; a strength record row cannot have `better: lower`; a `remind_days_before` must be shorter than the row's window (`window_months` × 30 days); no row may read the `fitness_score` metric, which is the scorecard's own stored score. To use a template, send its `name` and `areas` from GET /scorecard-templates. Answers the computed scorecard.",
      requestBody: { content: { 'application/json': { schema: scorecardDefinitionSchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: scorecardResponseSchema } },
          description: 'The saved scorecard, computed now',
        },
        400: errorResponse(
          'Invalid body, a duplicate id, an unknown exercise_key, zero_at not on the worse side of the reference, a record row where lower is better, a remind_days_before not shorter than the window or a row reading fitness_score',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Set fitness scorecard',
      tags: ['Activities'],
    },
  },
  '/scorecard-templates': {
    get: {
      description:
        "The built-in fitness scorecard templates. A template's `areas` are a valid definition's areas: send them with its `name` to PUT /scorecard.",
      responses: {
        200: {
          content: { 'application/json': { schema: scorecardTemplatesResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List fitness scorecard templates',
      tags: ['Activities'],
    },
  },
  '/scorecard/restore': {
    post: {
      description: 'Restore the most recently deleted fitness scorecard, when the user has none now.',
      responses: {
        200: {
          content: { 'application/json': { schema: scorecardResponseSchema } },
          description: 'The restored scorecard, computed now',
        },
        404: errorResponse('No deleted scorecard'),
        409: errorResponse('The user already has a scorecard'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Restore fitness scorecard',
      tags: ['Activities'],
    },
  },
}
