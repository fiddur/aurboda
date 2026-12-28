import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import { serverStatusResponseSchema, versionResponseSchema } from '../schemas/admin.ts'
import { changelogQuerySchema, changelogResponseSchema } from '../schemas/changelog.ts'
import { errorResponse } from './responses.ts'

export const paths: ZodOpenApiPathsObject = {
  '/android/aurboda.apk': {
    get: {
      description:
        'The signed Android app built from the same commit as this server. `android_app` in `GET /status` tells its version, size and SHA-256. The address stays the same from one version to the next, so a cached copy must be revalidated (`ETag`); range requests are supported. No authentication.',
      responses: {
        200: {
          content: {
            'application/vnd.android.package-archive': { schema: z.string().meta({ format: 'binary' }) },
          },
          description: 'The APK',
        },
        404: errorResponse('This server carries no Android app'),
      },
      summary: 'Download the Android app',
      tags: ['Server'],
      'x-audience': 'login',
    },
  },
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
        'Public facts about this server the login and signup pages read: the signup mode, billing, contacts, whether it has an official feed and public tag pages, and whether it sends email (`email_enabled`: the login page offers a password reset or passkey recovery link only then), and which Android app it carries (`android_app`).',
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
