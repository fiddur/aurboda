import type { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import { baseResponseSchema } from '../schemas/common.ts'
import {
  linkNextcloudContactsBodySchema,
  linkNextcloudContactsResponseSchema,
  nextcloudCalendarsResponseSchema,
  nextcloudConnectionResponseSchema,
  nextcloudContactsResponseSchema,
  nextcloudDisconnectResponseSchema,
  nextcloudFilesFolderResponseSchema,
  nextcloudFoldersQuerySchema,
  nextcloudFoldersResponseSchema,
  nextcloudLoginPollResponseSchema,
  nextcloudLoginResponseSchema,
  setNextcloudCalendarsBodySchema,
  setNextcloudFilesFolderBodySchema,
  startNextcloudLoginBodySchema,
} from '../schemas/nextcloud.ts'
import { errorResponse } from './responses.ts'

const operation = ({
  body,
  description,
  errors = {},
  ok,
  response,
  summary,
}: {
  body?: z.ZodType
  description: string
  errors?: ZodOpenApiOperationObject['responses']
  ok: string
  response: z.ZodType
  summary: string
}): ZodOpenApiOperationObject => ({
  description,
  ...(body ? { requestBody: { content: { 'application/json': { schema: body } } } } : {}),
  responses: { 200: { content: { 'application/json': { schema: response } }, description: ok }, ...errors },
  security: [{ bearerAuth: [] }],
  summary,
  tags: ['Sync'],
})

// A function: one shared object becomes a YAML alias per use, and the Kotlin generator refuses a
// document with more than 50 of them.
const upstreamError = () => errorResponse('Nextcloud could not be reached, or did not answer as expected')

export const paths: ZodOpenApiPathsObject = {
  '/nextcloud': {
    delete: operation({
      description:
        'Disconnect Nextcloud: withdraw the app password at Nextcloud (best effort, `revoked` tells), and delete the connection, a pending sign-in, the chosen calendars, the links between people and contacts, the folder activity files are imported from, and the sync state. Events and activities already imported stay, and so do the people and their dates. The same as the disconnect_nextcloud MCP tool.',
      ok: 'Disconnected',
      response: nextcloudDisconnectResponseSchema,
      summary: 'Disconnect Nextcloud',
    }),
    get: operation({
      description:
        'Whether a Nextcloud account is connected, its server and login name, and a sign-in that is waiting to be finished. Asks nothing of Nextcloud. The same as the get_source_connection MCP tool with `provider` nextcloud.',
      ok: 'The connection',
      response: nextcloudConnectionResponseSchema,
      summary: 'Get the Nextcloud connection',
    }),
  },
  '/nextcloud/calendars': {
    get: operation({
      description:
        'The calendars of the connected Nextcloud account as Nextcloud lists them now, each with whether it is synced; task lists, subscriptions and deleted calendars are left out. A synced calendar that is no longer on Nextcloud is listed last with `missing`. The same as the list_nextcloud MCP tool with `kind` calendars.',
      errors: { 400: errorResponse('Nextcloud is not connected'), 502: upstreamError() },
      ok: 'The calendars',
      response: nextcloudCalendarsResponseSchema,
      summary: 'List the Nextcloud calendars',
    }),
    put: operation({
      body: setNextcloudCalendarsBodySchema,
      description:
        'Choose which Nextcloud calendars are synced. The list is the whole selection: a calendar left out is no longer synced, and its events stay. A newly chosen calendar gets the name its events carry in Aurboda, its Nextcloud name with an addition when another calendar has that name. Does not start a sync; use `POST /sync/nextcloud`. The same as the set_nextcloud_calendars MCP tool.',
      errors: {
        400: errorResponse('Nextcloud is not connected, or an href is not one of its calendars'),
        502: upstreamError(),
      },
      ok: 'The calendars after the change',
      response: nextcloudCalendarsResponseSchema,
      summary: 'Choose the Nextcloud calendars to sync',
    }),
  },
  '/nextcloud/contacts': {
    get: operation({
      description:
        'The contacts in every address book of the connected Nextcloud account as Nextcloud has them now, each with its birthday and other dates, the person it is linked to, or else the person of the same name to link it to. An address book that could not be read has an `error` and the others are listed all the same. The same as the list_nextcloud MCP tool with `kind` contacts.',
      errors: { 400: errorResponse('Nextcloud is not connected'), 502: upstreamError() },
      ok: 'The contacts and their address books',
      response: nextcloudContactsResponseSchema,
      summary: 'List the Nextcloud contacts',
    }),
  },
  '/nextcloud/contacts/links': {
    post: operation({
      body: linkNextcloudContactsBodySchema,
      description:
        "Link contacts to people: each to the person given, or to a new one with the contact's name. The birthday and dates of the contact are added to the person right away, and later syncs carry changes from Nextcloud. A date the person already has, or that is changed in Aurboda afterwards, is left alone. Nothing is ever written to Nextcloud. A contact that cannot be linked is in `failed` and does not stop the others. The same as the link_nextcloud_contacts MCP tool.",
      errors: {
        400: errorResponse('Nextcloud is not connected, or the body is not valid'),
        502: upstreamError(),
      },
      ok: 'Which contacts were linked, and which could not be',
      response: linkNextcloudContactsResponseSchema,
      summary: 'Link Nextcloud contacts to people',
    }),
  },
  '/nextcloud/contacts/links/{person_id}': {
    delete: {
      ...operation({
        description:
          'Unlink a person from their Nextcloud contact. The person and all their dates stay, and no longer follow the contact. Asks nothing of Nextcloud. The same as the unlink_nextcloud_contact MCP tool.',
        errors: { 404: errorResponse('The person is not linked to a contact') },
        ok: 'Unlinked',
        response: baseResponseSchema,
        summary: 'Unlink a person from their Nextcloud contact',
      }),
      requestParams: { path: z.object({ person_id: z.string().uuid() }) },
    },
  },
  '/nextcloud/files/folder': {
    get: operation({
      description:
        'The folder in Nextcloud whose FIT, GPX and TCX files are imported as activities, with its subfolders; null when none is chosen. Asks nothing of Nextcloud. The same as the get_nextcloud_files_folder MCP tool.',
      ok: 'The folder',
      response: nextcloudFilesFolderResponseSchema,
      summary: 'Get the Nextcloud folder of activity files',
    }),
    put: operation({
      body: setNextcloudFilesFolderBodySchema,
      description:
        'Choose the one folder in Nextcloud whose FIT, GPX and TCX files are imported as activities, with its subfolders, or null to import none. Another folder is read from the start, and a file that was imported before is recognised by its content. Activities already imported stay, and nothing is ever written to Nextcloud. Does not start a sync; use `POST /sync/nextcloud`. The same as the set_import_folder MCP tool with `provider` nextcloud.',
      errors: {
        400: errorResponse('Nextcloud is not connected, or has no such folder'),
        502: upstreamError(),
      },
      ok: 'The folder after the change',
      response: nextcloudFilesFolderResponseSchema,
      summary: 'Choose the Nextcloud folder of activity files',
    }),
  },
  '/nextcloud/files/folders': {
    get: {
      ...operation({
        description:
          'The folders directly in a folder of the connected Nextcloud account, by name, to browse to the one to import activity files from. The same as the list_nextcloud MCP tool with `kind` folders.',
        errors: {
          400: errorResponse('Nextcloud is not connected, or has no such folder'),
          502: upstreamError(),
        },
        ok: 'The folders',
        response: nextcloudFoldersResponseSchema,
        summary: 'List the folders in a Nextcloud folder',
      }),
      requestParams: { query: nextcloudFoldersQuerySchema },
    },
  },
  '/nextcloud/login': {
    post: operation({
      body: startNextcloudLoginBodySchema,
      description:
        'Start a sign-in at a Nextcloud server (Login Flow v2): open `login_url` in a browser, sign in and allow Aurboda, and poll `POST /nextcloud/login/poll` until it answers connected. The password is never given to Aurboda, which gets an app password of its own. Replaces a sign-in that was waiting; an existing connection stays until the new one is made. The same as the start_nextcloud_login MCP tool.',
      errors: {
        400: errorResponse('Not an address of a server Aurboda may connect to'),
        502: upstreamError(),
      },
      ok: 'The sign-in to finish in a browser',
      response: nextcloudLoginResponseSchema,
      summary: 'Start signing in to Nextcloud',
    }),
  },
  '/nextcloud/login/poll': {
    post: operation({
      description:
        'Ask Nextcloud once whether the user has finished the sign-in, and store the connection and start a sync when they have. Poll every couple of seconds while it answers pending. Signing in to another server or as another user forgets the chosen calendars, the links between people and contacts, and the folder activity files are imported from. The same as the poll_nextcloud_login MCP tool.',
      errors: { 400: errorResponse('Not an address Aurboda may connect to'), 502: upstreamError() },
      ok: 'How far the sign-in has come',
      response: nextcloudLoginPollResponseSchema,
      summary: 'Check a Nextcloud sign-in',
    }),
  },
}
