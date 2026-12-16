import type { ZodOpenApiPathsObject } from 'zod-openapi'

import {
  mediaArtistKindsResponseSchema,
  mediaSummaryQuerySchema,
  mediaSummaryResponseSchema,
  setMediaArtistKindBodySchema,
  setMediaArtistKindResponseSchema,
} from '../schemas/media.ts'
import { errorResponse } from './responses.ts'

export const paths: ZodOpenApiPathsObject = {
  '/media/artist-kinds': {
    get: {
      description:
        "Every kind (music, spoken, video) the user set for an artist, ordered by artist. A play's kind is its artist's when one is set.",
      responses: {
        200: {
          content: { 'application/json': { schema: mediaArtistKindsResponseSchema } },
          description: 'Successful response',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'List artist kinds',
      tags: ['Media'],
    },
    put: {
      description:
        'Set the kind of an artist, matched case- and accent-insensitively, so every play of theirs has it; `kind: null` removes the setting, back to the default (music for Last.fm plays and MPRIS plays with an artist and an album, else none). The artist is in the body because names hold `/` and other reserved characters.',
      requestBody: { content: { 'application/json': { schema: setMediaArtistKindBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: setMediaArtistKindResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Set an artist kind',
      tags: ['Media'],
    },
  },
  '/media/summary': {
    get: {
      description:
        "Media plays starting in a window: the total and the total of the window of equal length before it, plays per kind, days with plays, distinct artists, albums and tracks, plays per bucket (local dates in the user's time zone) and the most played artists, albums and tracks. `kinds` narrows what is counted (not `kind_counts`), `artist` narrows everything.",
      requestParams: { query: mediaSummaryQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: mediaSummaryResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Media summary',
      tags: ['Media'],
    },
  },
}
