import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import { dashboardDataQuerySchema } from '../schemas/dashboard.ts'
import {
  createSharedExerciseBodySchema,
  sharedExerciseResponseSchema,
  sharedExercisesResponseSchema,
  updateSharedExerciseBodySchema,
} from '../schemas/shared-exercises.ts'
import {
  createSharedDashboardBodySchema,
  dashboardDataResponseSchema,
  sharedDashboardResponseSchema,
  sharedDashboardsResponseSchema,
  updateSharedDashboardBodySchema,
} from '../schemas/social.ts'
import { deleteResponseSchema, errorResponse } from './responses.ts'

const dashboardIdPathSchema = z.object({ id: z.string().uuid().meta({ description: 'Shared dashboard ID' }) })
const exerciseIdPathSchema = z.object({ id: z.string().uuid().meta({ description: 'Shared exercise ID' }) })

const dashboardNotFound = errorResponse('Shared dashboard not found')
const exerciseNotFound = errorResponse('Shared exercise not found')

const periodLockHelp =
  'On a period dashboard, `period_lock` sets what visitors of the published dashboard see: `latest` (default) the most recently finished period, with no stepping; `fixed` the one period in `period_fixed`; `browsable` every finished period from `period_from` on. `period_fixed` and `period_from` are period keys of the dashboard granularity (2026-10, 2026-W44 or 2026). A rolling dashboard keeps `latest`.'

const exerciseExposes =
  "A share shows anyone with its link the exercise's records, trend, sets per week and every session's sets (reps, weight, time, set type) with its date; never session titles, notes, locations or heart rate."

export const paths: ZodOpenApiPathsObject = {
  '/shared-dashboards': {
    get: {
      description:
        "List the authenticated user's shared dashboards (published, independently editable copies of a dashboard config), each with its slug, share URL, visibility, period lock and config.",
      responses: {
        200: {
          content: { 'application/json': { schema: sharedDashboardsResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List shared dashboards',
      tags: ['Summary'],
    },
    post: {
      description: `Create a dashboard from either a dashboard config or a preset (\`blank\`, \`home\` = a copy of the home dashboard, \`month_in_data\` = a monthly period dashboard). Visibility \`private\` (default) keeps it to the user; \`unlisted\` makes it reachable by its link; \`public\` also lists it on the public profile. ${periodLockHelp}`,
      requestBody: { content: { 'application/json': { schema: createSharedDashboardBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: sharedDashboardResponseSchema } },
          description: 'The new dashboard',
        },
        400: errorResponse('Invalid body, an invalid config, or an invalid period lock'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Create a shared dashboard',
      tags: ['Summary'],
    },
  },
  '/shared-dashboards/{id}': {
    delete: {
      description: 'Delete a shared dashboard. Its link stops resolving immediately.',
      requestParams: { path: dashboardIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteResponseSchema } },
          description: 'Deleted',
        },
        404: dashboardNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete a shared dashboard',
      tags: ['Summary'],
    },
    get: {
      description:
        'One shared dashboard of the authenticated user, with its config, share URL and visibility.',
      requestParams: { path: dashboardIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: sharedDashboardResponseSchema } },
          description: 'Successful response',
        },
        404: dashboardNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get a shared dashboard',
      tags: ['Summary'],
    },
    put: {
      description: `Update a shared dashboard's name, config, visibility and/or period lock; fields left out stay as they are, and the slug never changes. \`period_fixed\` and \`period_from\` count only together with \`period_lock\`. ${periodLockHelp}`,
      requestBody: { content: { 'application/json': { schema: updateSharedDashboardBodySchema } } },
      requestParams: { path: dashboardIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: sharedDashboardResponseSchema } },
          description: 'The updated dashboard',
        },
        400: errorResponse('Invalid body, an invalid config, or an invalid period lock'),
        404: dashboardNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update a shared dashboard',
      tags: ['Summary'],
    },
  },
  '/shared-dashboards/{id}/data': {
    get: {
      description:
        'The data each widget of a shared dashboard renders, keyed by widget id, as its owner sees it. A rolling dashboard answers each widget over its own lookback ending now (`period` and `window` are null). A calendar-period dashboard answers the latest finished period unless `period` is given (2026-10, 2026-W44 or 2026; it must be finished and match the granularity), with each figure compared against the previous period.',
      requestParams: { path: dashboardIdPathSchema, query: dashboardDataQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: dashboardDataResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse(
          'Invalid query, or a period that is not finished or does not match the granularity',
        ),
        404: dashboardNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get shared dashboard data',
      tags: ['Summary'],
    },
  },
  '/shared-exercises': {
    get: {
      description: `List the authenticated user's shared exercises: one item value of one activity type (an exercise such as \`sets.exercise\` = Bench Press), published at its share URL. ${exerciseExposes}`,
      responses: {
        200: {
          content: { 'application/json': { schema: sharedExercisesResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List shared exercises',
      tags: ['Activities'],
    },
    post: {
      description: `Share one exercise's progress: an activity type, its categorical item path (\`sets.exercise\`) and the value. An item is shared at most once. Visibility \`public\` lists it on the public profile; \`unlisted\` (default) keeps it reachable only by its link. ${exerciseExposes}`,
      requestBody: { content: { 'application/json': { schema: createSharedExerciseBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: sharedExerciseResponseSchema } },
          description: 'The new shared exercise',
        },
        400: errorResponse('Invalid body, or a field that is not a categorical item field of a list field'),
        404: errorResponse('Activity type not found'),
        409: errorResponse('This exercise is already shared'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Share an exercise',
      tags: ['Activities'],
    },
  },
  '/shared-exercises/{id}': {
    delete: {
      description: 'Stop sharing an exercise. Its link stops resolving immediately.',
      requestParams: { path: exerciseIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteResponseSchema } },
          description: 'Deleted',
        },
        404: exerciseNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete a shared exercise',
      tags: ['Activities'],
    },
    get: {
      description: 'One shared exercise of the authenticated user, with its share URL and visibility.',
      requestParams: { path: exerciseIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: sharedExerciseResponseSchema } },
          description: 'Successful response',
        },
        404: exerciseNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get a shared exercise',
      tags: ['Activities'],
    },
    put: {
      description:
        'Rename a shared exercise or change its visibility; fields left out stay as they are. The slug and the shared item never change.',
      requestBody: { content: { 'application/json': { schema: updateSharedExerciseBodySchema } } },
      requestParams: { path: exerciseIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: sharedExerciseResponseSchema } },
          description: 'The updated shared exercise',
        },
        400: errorResponse('Invalid body'),
        404: exerciseNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update a shared exercise',
      tags: ['Activities'],
    },
  },
}
