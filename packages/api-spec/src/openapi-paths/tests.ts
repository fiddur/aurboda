import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import {
  addTestRunBodySchema,
  testRunResponseSchema,
  testRunsQuerySchema,
  testRunsResponseSchema,
} from '../schemas/test-runs.ts'
import { errorResponse } from './responses.ts'

const idPath = z.object({ id: z.string().uuid().meta({ description: 'Test run ID' }) })

export const paths: ZodOpenApiPathsObject = {
  '/test-runs': {
    get: {
      description:
        "The user's runs of Aurboda's built-in tests (reaction-v1: a 3-minute reaction time test), newest first by `started_at`. Each run has the summary the server computed from its trials and `metrics`, the points it wrote (source `aurboda_tests`, at `started_at`). `include_trials` adds every trial's timing; `deleted` lists deleted runs instead, which can be restored for 30 days.",
      requestParams: { query: testRunsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: testRunsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List test runs',
      tags: ['Tests'],
    },
    post: {
      description:
        "Save a finished run of a built-in test. Taking a test needs a screen, so this is what the web page /tests sends when a run ends. The server checks the trials and computes the summary from them; the client sends none. The run's metrics are written with source `aurboda_tests` at `started_at`: for reaction-v1 `reaction_time_median_ms_<input>` (left out when there was no response), `reaction_time_lapses_<input>` and `reaction_time_false_starts_<input>`, each adopted from the metric catalogue on first use. A body with the `id` of a live run answers that run and writes its points again, so a retried POST adds nothing. A run is saved even when a point cannot be written; `metric_errors` lists those.",
      requestBody: { content: { 'application/json': { schema: addTestRunBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: testRunResponseSchema } },
          description: 'The saved run',
        },
        400: errorResponse(
          'Invalid body or trials: finished_at not after started_at, a run shorter than 170 s or longer than 10 minutes, finished_at more than 5 minutes ahead, no response or miss, a trial out of order or after the run, a reaction_ms outside 0–2000 for a response or not null for a false start or miss, or a wait_ms outside its range',
        ),
        409: errorResponse('A deleted run has this ID; restore it with POST /test-runs/{id}/restore'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Save a test run',
      tags: ['Tests'],
    },
  },
  '/test-runs/{id}': {
    delete: {
      description: 'Delete a test run and the metric points it wrote. Restorable for 30 days.',
      requestParams: { path: idPath },
      responses: {
        200: {
          content: { 'application/json': { schema: testRunResponseSchema } },
          description: 'The deleted run',
        },
        404: errorResponse('Test run not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete a test run',
      tags: ['Tests'],
    },
  },
  '/test-runs/{id}/restore': {
    post: {
      description: 'Restore a deleted test run; its metric points are written again.',
      requestParams: { path: idPath },
      responses: {
        200: {
          content: { 'application/json': { schema: testRunResponseSchema } },
          description: 'The restored run',
        },
        404: errorResponse('No deleted test run with that ID'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Restore a test run',
      tags: ['Tests'],
    },
  },
}
