import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import {
  challengeBannerUploadBodySchema,
  challengeMembersResponseSchema,
  challengeOwnTestsResponseSchema,
  challengeParticipationResponseSchema,
  challengePreviewQuerySchema,
  challengeResponseSchema,
  challengeStandingsQuerySchema,
  challengeStandingsResponseSchema,
  createChallengeBodySchema,
  joinChallengeBodySchema,
  updateChallengeParticipationBodySchema,
} from '../schemas/challenges.ts'
import { deleteResponseSchema, errorResponse } from './responses.ts'

const challengeIdPathSchema = z.object({ id: z.string().uuid().meta({ description: 'Challenge ID' }) })

const challengeNotFound = errorResponse('Challenge not found')

export const paths: ZodOpenApiPathsObject = {
  '/challenges': {
    post: {
      description:
        'Create a challenge the authenticated user hosts; the host is a member from the start. Times are ISO 8601 instants: start_ts at the first day midnight and end_ts at the midnight after the last day, in the given timezone. For an activity type with list items (strength sets), spec.measure scores a measure of each session instead of its duration, and filter_field/filter_value narrow it to one exercise. An assessment challenge (spec.source_type scorecard) carries the scorecard every member is scored on; its reminders are dropped, and a test that reads a custom metric or an exercise given by name is refused.',
      requestBody: { content: { 'application/json': { schema: createChallengeBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeResponseSchema } },
          description: 'The new challenge',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Create a challenge',
      tags: ['Challenges'],
    },
  },
  '/challenges/join': {
    post: {
      description:
        'Join a challenge by its URL (e.g. https://aurboda.net/u/alice/abc123), hosted on this or another Aurboda instance. Returns the new participation.',
      requestBody: { content: { 'application/json': { schema: joinChallengeBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeParticipationResponseSchema } },
          description: 'The participation',
        },
        400: errorResponse('Invalid body, or not a challenge URL'),
        404: errorResponse('No such challenge on this instance'),
        502: errorResponse('The host could not be reached, or this instance cannot score its challenge'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Join a challenge by URL',
      tags: ['Challenges'],
    },
  },
  '/challenges/own-tests': {
    get: {
      description:
        "The caller's own results on the tests of an assessment challenge they host or have joined, on this or another instance: value and points now, the points at the start and now as the challenge counts them, and what is missing. Only the caller is ever shown them.",
      requestParams: { query: challengePreviewQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeOwnTestsResponseSchema } },
          description: 'The areas with their tests',
        },
        400: errorResponse('Not a challenge URL, or a challenge without a scorecard'),
        404: errorResponse('Not a challenge the caller hosts or has joined'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'My own tests in an assessment challenge',
      tags: ['Challenges'],
    },
  },
  '/challenges/participations/{id}': {
    delete: {
      description:
        'Leave a joined challenge: the host is told (on this or another instance) and the participation is removed.',
      requestParams: {
        path: z.object({ id: z.string().uuid().meta({ description: 'Participation ID' }) }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteResponseSchema } },
          description: 'Left',
        },
        404: errorResponse('Participation not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Leave a challenge',
      tags: ['Challenges'],
    },
    patch: {
      description:
        "Change the caller's own part in a joined challenge: whether their improvements are posted in its comment thread (announce_updates). The host sets the same on PUT /challenges/{id}.",
      requestBody: { content: { 'application/json': { schema: updateChallengeParticipationBodySchema } } },
      requestParams: {
        path: z.object({ id: z.string().uuid().meta({ description: 'Participation ID' }) }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeParticipationResponseSchema } },
          description: 'The participation as it is now',
        },
        400: errorResponse('Invalid body'),
        404: errorResponse('Participation not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Change a joined challenge',
      tags: ['Challenges'],
    },
  },
  '/challenges/{id}': {
    delete: {
      description: 'Delete a challenge the authenticated user hosts, with its members.',
      requestParams: { path: challengeIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteResponseSchema } },
          description: 'Deleted',
        },
        404: challengeNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete a hosted challenge',
      tags: ['Challenges'],
    },
    get: {
      description: 'One challenge the authenticated user hosts, with its share URL and visibility.',
      requestParams: { path: challengeIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeResponseSchema } },
          description: 'Successful response',
        },
        404: challengeNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get a hosted challenge',
      tags: ['Challenges'],
    },
  },
  '/challenges/{id}/banner': {
    delete: {
      description:
        'Remove the banner image of a hosted challenge, bringing back the themed card. Returns the updated challenge.',
      requestParams: { path: challengeIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeResponseSchema } },
          description: 'The updated challenge',
        },
        404: challengeNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Remove a challenge banner',
      tags: ['Challenges'],
    },
    post: {
      description:
        'Set the banner image of a hosted challenge from a picture (PNG, JPEG, WebP or GIF, at most 10 MB). It is stored as a 1200×630 WebP and replaces any banner set before. Returns the updated challenge.',
      requestBody: { content: { 'multipart/form-data': { schema: challengeBannerUploadBodySchema } } },
      requestParams: { path: challengeIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeResponseSchema } },
          description: 'The updated challenge',
        },
        400: errorResponse(
          'No file uploaded, an unsupported file type, or an image that could not be processed',
        ),
        404: challengeNotFound,
        413: errorResponse('The file is too large'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Set a challenge banner',
      tags: ['Challenges'],
    },
  },
  '/challenges/{id}/members': {
    get: {
      description:
        'The members of a challenge the authenticated user hosts, active and withdrawn, with the member IDs used to remove one.',
      requestParams: { path: challengeIdPathSchema },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeMembersResponseSchema } },
          description: 'Successful response',
        },
        404: challengeNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'List challenge members',
      tags: ['Challenges'],
    },
  },
  '/challenges/{id}/members/{memberId}': {
    delete: {
      description: 'Remove a member from a challenge the authenticated user hosts.',
      requestParams: {
        path: z.object({
          id: z.string().uuid().meta({ description: 'Challenge ID' }),
          memberId: z.string().uuid().meta({ description: 'Member ID, from the member list' }),
        }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: deleteResponseSchema } },
          description: 'Removed',
        },
        404: errorResponse('Member not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Remove a challenge member',
      tags: ['Challenges'],
    },
  },
  '/challenges/{id}/standings': {
    get: {
      description:
        "The standings of a challenge the authenticated user hosts: each member's per-bucket series and score over the window. Members on this instance are computed live; a member on another instance is read from a cache of up to five minutes unless `refresh=1`.",
      requestParams: { path: challengeIdPathSchema, query: challengeStandingsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: challengeStandingsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('`refresh` is not a boolean'),
        404: challengeNotFound,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get challenge standings',
      tags: ['Challenges'],
    },
  },
}
