import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import { auditLogQuerySchema, auditLogResponseSchema } from '../schemas/audit-log.ts'
import { baseResponseSchemaMeta } from '../schemas/common.ts'
import { profileAvatarResponseSchema } from '../schemas/profile.ts'
import { uploadIconResponseSchema } from '../schemas/settings.ts'
import { putTagMappingBodySchema, setTagMappingResponseSchema } from '../schemas/tag-mappings.ts'
import { errorResponse } from './responses.ts'

const binary = { schema: z.string().meta({ format: 'binary' }) }

const iconIdSchema = z.string().uuid().meta({ description: 'Icon ID' })

export const paths: ZodOpenApiPathsObject = {
  '/user/tag-mappings/{tag_key}': {
    put: {
      description:
        'Give a programmatic tag key (an Oura tag UUID, a `tag_*` key and the like) a display name and optionally an icon, and move every activity carrying that tag key to the activity type of that name, creating the type (category `other`, or the built-in catalogue type of that name) when the user has none yet. An empty `icon` clears the icon. `PATCH /user/settings` can write `tag_mappings` too, but does not move the activities.',
      requestBody: {
        content: { 'application/json': { schema: putTagMappingBodySchema } },
      },
      requestParams: {
        path: z.object({
          tag_key: z.string().min(1).meta({ description: 'The programmatic tag identifier to map' }),
        }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: setTagMappingResponseSchema } },
          description: 'The tag mappings after the change',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Set a tag mapping',
      tags: ['Settings'],
    },
  },
  '/events/stream': {
    get: {
      description:
        "Server-sent events that tell the client to fetch again: an event named `timeline` when the user's timeline changes and `notification` when their notifications do, each with an empty `{}` payload, plus comment heartbeats every 25 seconds. A 503 means live updates are unavailable, and the client should poll instead; when the stream ends, it should reconnect.",
      responses: {
        200: {
          content: { 'text/event-stream': {} },
          description: 'The event stream, open until the client goes away',
        },
        503: errorResponse('Live updates unavailable'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Stream live update events',
      tags: ['Notifications'],
    },
  },
  '/icons': {
    post: {
      description:
        'Store a custom icon (PNG, JPEG, WebP, GIF or SVG, at most 10 MB) and get back its path, to use as a value in the `item_icons` setting. A raster picture over 256 KB is scaled down to fit 256×256 px, keeping a GIF or PNG animation; an SVG must be at most 256 KB. The type is taken from the content of the file, not from the type it is sent as. An SVG is stored without scripts, event handlers and animation, and without links or references to other files in its markup.',
      requestBody: {
        content: {
          'multipart/form-data': {
            schema: z.object({
              icon: z.string().meta({ description: 'The icon file', format: 'binary' }),
            }),
          },
        },
      },
      responses: {
        201: {
          content: { 'application/json': { schema: uploadIconResponseSchema } },
          description: 'The stored icon',
        },
        400: errorResponse(
          'No file uploaded, a file type other than PNG, JPEG, WebP, GIF or SVG, or a picture that cannot be read',
        ),
        413: errorResponse(
          'The file is over 10 MB, an SVG is over 256 KB, or a picture is still over 256 KB after scaling down',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Upload icon',
      tags: ['Settings'],
    },
  },
  '/icons/{id}': {
    delete: {
      description:
        'Delete a custom icon. An `item_icons` entry that uses its path shows a broken icon afterwards.',
      requestParams: { path: z.object({ id: iconIdSchema }) },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Deleted',
        },
        400: errorResponse('Invalid icon ID'),
        404: errorResponse('Icon not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Delete icon',
      tags: ['Settings'],
    },
  },
  '/icons/{user}/{id}': {
    get: {
      description:
        "A stored custom icon, in the type it was stored as. No authentication: anyone with the path can see it. Cached for a year, since an icon never changes. Served sandboxed (`Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox`, and `X-Content-Type-Options: nosniff`), so an SVG opened as a page cannot run anything.",
      requestParams: {
        path: z.object({
          id: iconIdSchema,
          user: z.string().meta({ description: 'Username of the icon owner' }),
        }),
      },
      responses: {
        200: {
          content: {
            'image/gif': binary,
            'image/jpeg': binary,
            'image/png': binary,
            'image/svg+xml': binary,
            'image/webp': binary,
          },
          description: 'The icon',
        },
        400: errorResponse('Invalid icon ID'),
        404: errorResponse('Icon not found, or no such user'),
      },
      summary: 'Get icon',
      tags: ['Settings'],
      'x-audience': 'public',
    },
  },
  '/profile/avatar': {
    delete: {
      description:
        'Remove the profile picture, so a generated one is shown instead. Followers on other servers are told of the change.',
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Removed, or there was none',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Remove profile picture',
      tags: ['Settings'],
    },
    post: {
      description:
        'Upload a profile picture (PNG, JPEG, WebP or GIF, at most 10 MB), replacing any earlier one. It is shown on the profile and posts, and followers on other servers are told of the change.',
      requestBody: {
        content: {
          'multipart/form-data': {
            schema: z.object({
              avatar: z.string().meta({ description: 'The picture file', format: 'binary' }),
            }),
          },
        },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: profileAvatarResponseSchema } },
          description: 'The new profile picture',
        },
        400: errorResponse(
          'No file uploaded, a file type other than PNG, JPEG, WebP or GIF, or a picture that could not be processed',
        ),
        413: errorResponse('The file is too large'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Upload profile picture',
      tags: ['Settings'],
    },
  },
  '/user/audit-log': {
    get: {
      description:
        'Query the user\'s audit log, newest first: per-user events (sync, auth, settings, data, deduction, system) written by the backend, to confirm whether something ran, what failed, or what was rate-limited. Filters combine freely. Write requests appear as the method and route template (e.g. "PUT /notes/:id") with the body\'s shape and, on failure, the status and a coarse error_type; request content is never stored. `total` counts every matching entry.',
      requestParams: { query: auditLogQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: auditLogResponseSchema } },
          description: 'Successful response',
        },
        400: errorResponse('Invalid query'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Query audit log',
      tags: ['Sync'],
    },
  },
}
