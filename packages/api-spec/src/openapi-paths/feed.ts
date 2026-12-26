import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { resolveFediverseBodySchema, resolveFediverseResponseSchema } from '../schemas/feed.ts'
import { errorResponse } from './responses.ts'

export const paths: ZodOpenApiPathsObject = {
  '/feed/resolve': {
    post: {
      description:
        'Look up a post or account on another server by its URL or handle. An account is answered with your follow of it, if any; follow it with POST /feed/following. A post is stored, kept out of the home timeline, and answered as a timeline entry to like, boost or reply to by its `id`. Nothing is sent to the other server but the signed fetch.',
      requestBody: { content: { 'application/json': { schema: resolveFediverseBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: resolveFediverseResponseSchema } },
          description: 'The account or the post',
        },
        400: errorResponse('Invalid body, or neither an https URL nor a handle'),
        404: errorResponse('No post or account could be fetched from the address'),
        422: errorResponse('An address on this server, or something that cannot be shown here'),
        502: errorResponse('The author of the post could not be fetched'),
        503: errorResponse('Federation is not available'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Open a remote post or account',
      tags: ['Feed'],
    },
  },
}
