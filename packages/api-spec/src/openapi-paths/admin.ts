import type { ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import {
  adminSettingsResponseSchema,
  adminUsersResponseSchema,
  adminUserUsageQuerySchema,
  adminUserUsageResponseSchema,
  cancelInvitationsResponseSchema,
  createInvitationBodySchema,
  invitationResponseSchema,
  updateAdminSettingsBodySchema,
} from '../schemas/admin.ts'
import { baseResponseSchema } from '../schemas/common.ts'
import {
  importJobResponseSchema,
  importJobsQuerySchema,
  importJobsResponseSchema,
} from '../schemas/imports.ts'
import { signInSettingsResponseSchema, updateSignInSettingsBodySchema } from '../schemas/oidc.ts'
import { errorResponse } from './responses.ts'

const notAdmin = errorResponse('Not an admin')

export const paths: ZodOpenApiPathsObject = {
  '/admin/imports': {
    get: {
      description: 'List recent bulk-import jobs into the shared food library, newest first. Admin-only.',
      requestParams: { query: importJobsQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: importJobsResponseSchema } },
          description: 'The jobs, newest first',
        },
        400: errorResponse('Invalid query'),
        403: notAdmin,
      },
      security: [{ bearerAuth: [] }],
      summary: 'List import jobs',
      tags: ['Food items'],
    },
  },
  '/admin/imports/livsmedelsverket': {
    post: {
      description:
        'Start a bulk import of the Livsmedelsverket (Swedish Food Agency) food database into the central shared library. Admin-only. Runs in the background: poll the job for progress.',
      responses: {
        200: {
          content: { 'application/json': { schema: importJobResponseSchema } },
          description: 'The started job',
        },
        403: notAdmin,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Start a Livsmedelsverket import',
      tags: ['Food items'],
    },
  },
  '/admin/imports/{id}': {
    get: {
      description: 'Get one bulk-import job by ID, with its progress. Admin-only.',
      requestParams: { path: z.object({ id: z.string().uuid().meta({ description: 'Import job ID' }) }) },
      responses: {
        200: {
          content: { 'application/json': { schema: importJobResponseSchema } },
          description: 'The job',
        },
        403: notAdmin,
        404: errorResponse('Import job not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get an import job',
      tags: ['Food items'],
    },
  },
  '/admin/invitations': {
    post: {
      description:
        'Create an invitation to sign up with, for a server whose signup mode is invite_only. Answers the token and the signup URL that carries it. Admin-only.',
      requestBody: { content: { 'application/json': { schema: createInvitationBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: invitationResponseSchema } },
          description: 'The invitation',
        },
        400: errorResponse('Invalid body'),
        403: notAdmin,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Create an invitation',
      tags: ['Auth'],
    },
  },
  '/admin/invitations/cancel': {
    post: {
      description:
        'Cancel every invitation created so far: none of them can be used to sign up any more. Invitations created afterwards work. Admin-only.',
      responses: {
        200: {
          content: { 'application/json': { schema: cancelInvitationsResponseSchema } },
          description: 'The invitations are cancelled',
        },
        403: notAdmin,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Cancel the outstanding invitations',
      tags: ['Auth'],
    },
  },
  '/admin/settings': {
    get: {
      description:
        "The server's settings: signup mode, data source credentials (only whether each secret is set), the redirect and push URLs to register with providers, billing, SMTP, the official feed, public tag pages and contacts. Admin-only; REST only.",
      responses: {
        200: {
          content: { 'application/json': { schema: adminSettingsResponseSchema } },
          description: 'The settings',
        },
        403: notAdmin,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get server settings',
      tags: ['Auth'],
    },
    patch: {
      description:
        'Change server settings; only the fields given change, and null clears a credential. Answers all the settings as they now stand. Admin-only; REST only.',
      requestBody: { content: { 'application/json': { schema: updateAdminSettingsBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: adminSettingsResponseSchema } },
          description: 'The updated settings',
        },
        400: errorResponse(
          'Invalid body, an official feed user that does not exist, or official feed authors on other servers without a tag, or the Oura webhook turned on where it cannot run (`oura_webhook_available`)',
        ),
        403: notAdmin,
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update server settings',
      tags: ['Auth'],
    },
  },
  '/admin/sign-in-settings': {
    get: {
      description:
        "The server's sign-in settings: whether sign-in may go through providers found from the email a user types (dynamic client registration), whether passwords sign in, and how many accounts have only a password. Admin-only.",
      responses: {
        200: {
          content: { 'application/json': { schema: signInSettingsResponseSchema } },
          description: 'The sign-in settings',
        },
        403: errorResponse('Not an admin'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get sign-in settings',
      tags: ['Auth'],
    },
    patch: {
      description:
        'Change the sign-in settings; only the fields given change. Turning dynamic registration off registers no new provider and lets no new account or link be made through one; accounts linked already keep signing in. Turning password sign-in off ends password signup and password changes; an account with only a password keeps signing in with it and is asked to add another way in. It is refused unless the acting admin has a passkey or an enabled linked provider. Answers the settings as they now stand. Admin-only.',
      requestBody: { content: { 'application/json': { schema: updateSignInSettingsBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: signInSettingsResponseSchema } },
          description: 'The updated sign-in settings',
        },
        400: errorResponse('Invalid body'),
        403: errorResponse('Not an admin'),
        409: errorResponse(
          'Turning password sign-in off while the acting admin has no passkey and no enabled linked provider',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Update sign-in settings',
      tags: ['Auth'],
    },
  },
  '/admin/users': {
    get: {
      description:
        'List every user on this installation with signup date, database size, how often data comes in (ingest per day over 7 and 30 days, sources) and when and how much they use the web app, Android app, MCP and API. Admin-only.',
      responses: {
        200: {
          content: { 'application/json': { schema: adminUsersResponseSchema } },
          description: 'Every user',
        },
        403: notAdmin,
      },
      security: [{ bearerAuth: [] }],
      summary: 'List users',
      tags: ['Auth'],
    },
  },
  '/admin/users/{username}': {
    get: {
      description:
        "Get one user's daily usage (reads and writes per channel, ingest per data source) over the last `days` days, with database size and largest tables. Admin-only.",
      requestParams: {
        path: z.object({ username: z.string().meta({ description: 'Username' }) }),
        query: adminUserUsageQuerySchema,
      },
      responses: {
        200: {
          content: { 'application/json': { schema: adminUserUsageResponseSchema } },
          description: "The user's usage",
        },
        400: errorResponse('Invalid query'),
        403: notAdmin,
        404: errorResponse('User not found'),
      },
      security: [{ bearerAuth: [] }],
      summary: "Get a user's usage",
      tags: ['Auth'],
    },
  },
  '/admin/users/{username}/sessions/revoke-all': {
    post: {
      description:
        "End every session of a user: every browser and the Android app must sign in again. The user's API tokens, MCP sign-ins and Health Bridge devices keep working. For the admin's own account it ends the calling session too. Written to the user's audit log and the admin's. Admin-only.",
      requestParams: {
        path: z.object({ username: z.string().meta({ description: 'Username' }) }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchema } },
          description: "The user's sessions are ended",
        },
        404: errorResponse('User not found'),
        409: errorResponse('The account has no account record to store the change on'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sign a user out everywhere',
      tags: ['Auth'],
    },
  },
}
