import type { ZodOpenApiPathsObject } from 'zod-openapi'

import {
  locationSummaryQuerySchema,
  locationSummaryResponseSchema,
  overnightStaysQuerySchema,
  overnightStaysResponseSchema,
  rawLocationsQuerySchema,
  rawLocationsResponseSchema,
} from '../schemas/locations.ts'
import { errorResponse } from './responses.ts'

export const paths: ZodOpenApiPathsObject = {
  '/locations/overnight-stays': {
    get: {
      description:
        'Overnight stays at a named location. A night between day D and day D+1 counts when a visit overlaps both the evening window (from 17:00 on D, or `departure_after`) and the morning window (until 10:00 on D+1, or `arrival_before`), both read in `tz`. A visit of several nights gives one entry per night, sharing its arrival and departure but each with its own `overnight_date`.',
      requestParams: { query: overnightStaysQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: overnightStaysResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get overnight stays',
      tags: ['Locations'],
    },
  },
  '/locations/raw': {
    get: {
      description:
        'The raw GPS points recorded in a time range, earliest first, from every source or only `source`, and at most `limit` of them.',
      requestParams: { query: rawLocationsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: rawLocationsResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get raw location points',
      tags: ['Locations'],
    },
  },
  '/locations/summary': {
    get: {
      description:
        'Time spent at a named location in a time range: total visits, nights and hours, and with `group_by` a breakdown per day, week, month or year in `tz`. Pairs with the overnight stays, which give the per-night detail.',
      requestParams: { query: locationSummaryQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: locationSummaryResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get location summary',
      tags: ['Locations'],
    },
  },
}
