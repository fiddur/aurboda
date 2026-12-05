import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { serverStatusResponseSchema, versionResponseSchema } from '../schemas/admin.ts'
import { changelogQuerySchema, changelogResponseSchema } from '../schemas/changelog.ts'
import { errorResponse } from './responses.ts'

export const paths: ZodOpenApiPathsObject = {
  '/changelog': {
    get: {
      description:
        "What changed in Aurboda's releases, newest first, as written in the server's `CHANGELOG.md`: per release a headline, at most one more sentence and a link to the docs for each change. Page back with `before`. No authentication.",
      requestParams: { query: changelogQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: changelogResponseSchema } },
          description: 'The releases',
        },
        400: errorResponse('Invalid query'),
      },
      summary: 'Get the changelog',
      tags: ['Server'],
      'x-audience': 'public',
    },
  },
  '/status': {
    get: {
      description:
        'Public facts about this server the login and signup pages read: the signup mode, billing, contacts, whether it has an official feed and public tag pages, and whether it sends email (`email_enabled`: the login page offers a password reset or passkey recovery link only then).',
      responses: {
        200: {
          content: { 'application/json': { schema: serverStatusResponseSchema } },
          description: 'Server status',
        },
      },
      summary: 'Server status',
      tags: ['Server'],
      'x-audience': 'login',
    },
  },
  '/version': {
    get: {
      description: "The build commit of the running server, or `dev` for a build that wasn't given one.",
      responses: {
        200: {
          content: { 'application/json': { schema: versionResponseSchema } },
          description: 'The build',
        },
      },
      summary: 'Server version',
      tags: ['Server'],
      'x-audience': 'login',
    },
  },
}
