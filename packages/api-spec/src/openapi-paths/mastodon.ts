/** What a connected app reads and writes statuses with (docs/mastodon-api.md); its sign-in is in `auth.ts` and `site.ts`. */
import type { ZodOpenApiPathsObject, ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

import {
  mastodonAccountSchema,
  mastodonContextSchema,
  mastodonErrorSchema,
  mastodonInstanceSchema,
  mastodonStatusBodySchema,
  mastodonStatusEditBodySchema,
  mastodonStatusSchema,
} from '../schemas/mastodon.ts'
import { errorResponse } from './responses.ts'

const error = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: mastodonErrorSchema } },
  description,
})

const status = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: mastodonStatusSchema } },
  description,
})

const invalidToken = () => error('No access token of a connected app, or a revoked one')
const outsideScopes = () => error('The token lacks the scope')
const readOnlyAccount = () => error('The account is read-only until its plan is renewed')
const gone = () =>
  error('No such post: a malformed id, or a post that is deleted, not public or unlisted, or of another kind')

const statusPath = () =>
  z.object({ id: z.string().meta({ description: 'The status id, as the API answered it' }) })

const token = (scopes: string) =>
  `Authenticates with \`Authorization: Bearer <access token>\` of a connected app (from \`/oauth/token\`) with the scope ${scopes}; a session, API or MCP token is refused. See docs/mastodon-api.md. Rate limited.`

export const paths: ZodOpenApiPathsObject = {
  '/v1/accounts/verify_credentials': {
    get: {
      description: `Who the token publishes as. ${token('`profile` or `read:accounts`')}`,
      responses: {
        200: {
          content: { 'application/json': { schema: mastodonAccountSchema } },
          description: 'The person',
        },
        401: invalidToken(),
        403: outsideScopes(),
        429: errorResponse('Too many requests'),
      },
      summary: 'Get the account of an app token',
      tags: ['Mastodon API'],
      'x-audience': 'webhook',
    },
  },
  '/v1/statuses': {
    post: {
      description: `Publish a plain-text post, or with \`in_reply_to_id\` a reply to a public or unlisted post of this server. It federates as one written in Aurboda does, and gets only the hashtags typed in it. ${token('`write:statuses`')}`,
      requestBody: {
        content: {
          'application/json': { schema: mastodonStatusBodySchema },
          'application/x-www-form-urlencoded': { schema: mastodonStatusBodySchema },
        },
      },
      requestParams: {
        header: z.object({
          'Idempotency-Key': z.string().max(255).optional().meta({
            description:
              'Sent again by the same app, it answers the first post instead of publishing another',
          }),
        }),
      },
      responses: {
        200: status('The published status'),
        400: error('The body could not be read'),
        401: invalidToken(),
        402: readOnlyAccount(),
        403: outsideScopes(),
        422: error(
          'No text or too long a one, visibility `direct`, too long a key, or an `in_reply_to_id` that names no public or unlisted post here',
        ),
        429: errorResponse('Too many requests'),
        502: error("The answered person's server could not be reached; nothing was published"),
      },
      summary: 'Publish a status',
      tags: ['Mastodon API'],
      'x-audience': 'webhook',
    },
  },
  '/v1/statuses/{id}': {
    delete: {
      description: `Delete a status the app published. ${token('`write:statuses`')}`,
      requestParams: { path: statusPath() },
      responses: {
        200: status('The status as it was'),
        401: invalidToken(),
        402: readOnlyAccount(),
        403: error('The token lacks the scope, or this app did not publish the status'),
        404: error("No such status of the token's person"),
        429: errorResponse('Too many requests'),
      },
      summary: 'Delete a status',
      tags: ['Mastodon API'],
      'x-audience': 'webhook',
    },
    get: {
      description:
        'A public or unlisted `text` or `reply` post. A 404 means it is gone for good; a failure to read it is a 5xx. No authentication. Rate limited.',
      requestParams: { path: statusPath() },
      responses: {
        200: status('The status'),
        404: gone(),
        429: errorResponse('Too many requests'),
      },
      summary: 'Get a status',
      tags: ['Mastodon API'],
      'x-audience': 'public',
    },
    put: {
      description: `Replace the text of a status the app published. Its visibility stays. ${token('`write:statuses`')}`,
      requestBody: {
        content: {
          'application/json': { schema: mastodonStatusEditBodySchema },
          'application/x-www-form-urlencoded': { schema: mastodonStatusEditBodySchema },
        },
      },
      requestParams: { path: statusPath() },
      responses: {
        200: status('The edited status'),
        400: error('The body could not be read'),
        401: invalidToken(),
        402: readOnlyAccount(),
        403: error('The token lacks the scope, or this app did not publish the status'),
        404: error("No such status of the token's person"),
        422: error('No text, or too long a one'),
        429: errorResponse('Too many requests'),
      },
      summary: 'Edit a status',
      tags: ['Mastodon API'],
      'x-audience': 'webhook',
    },
  },
  '/v1/statuses/{id}/context': {
    get: {
      description:
        "What a public or unlisted `text` or `reply` post answers, and the public and unlisted replies to it that its author's account holds. Nothing is fetched from other servers. A 404 means the post is gone for good. No authentication. Rate limited.",
      requestParams: { path: statusPath() },
      responses: {
        200: {
          content: { 'application/json': { schema: mastodonContextSchema } },
          description: 'The posts above and the replies below',
        },
        404: gone(),
        429: errorResponse('Too many requests'),
      },
      summary: 'Get the thread around a status',
      tags: ['Mastodon API'],
      'x-audience': 'public',
    },
  },
  '/v2/instance': {
    get: {
      description:
        "The domain of people's handles and the longest text a status may have. Not the rest of what Mastodon answers here. No authentication. Rate limited.",
      responses: {
        200: {
          content: { 'application/json': { schema: mastodonInstanceSchema } },
          description: 'This server',
        },
        429: errorResponse('Too many requests'),
      },
      summary: 'Get what an app needs to know of this server',
      tags: ['Mastodon API'],
      'x-audience': 'public',
    },
  },
}
