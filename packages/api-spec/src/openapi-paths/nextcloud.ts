import type { z } from 'zod'
import type { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from 'zod-openapi'

import {
  nextcloudCalendarsResponseSchema,
  nextcloudConnectionResponseSchema,
  nextcloudDisconnectResponseSchema,
  nextcloudLoginPollResponseSchema,
  nextcloudLoginResponseSchema,
  setNextcloudCalendarsBodySchema,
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
        'Disconnect Nextcloud: withdraw the app password at Nextcloud (best effort, `revoked` tells), and delete the connection, a pending sign-in, the chosen calendars and the sync state. Events already synced stay. The same as the disconnect_nextcloud MCP tool.',
      ok: 'Disconnected',
      response: nextcloudDisconnectResponseSchema,
      summary: 'Disconnect Nextcloud',
    }),
    get: operation({
      description:
        'Whether a Nextcloud account is connected, its server and login name, and a sign-in that is waiting to be finished. Asks nothing of Nextcloud. The same as the get_nextcloud_connection MCP tool.',
      ok: 'The connection',
      response: nextcloudConnectionResponseSchema,
      summary: 'Get the Nextcloud connection',
    }),
  },
  '/nextcloud/calendars': {
    get: operation({
      description:
        'The calendars of the connected Nextcloud account as Nextcloud lists them now, each with whether it is synced; task lists, subscriptions and deleted calendars are left out. A synced calendar that is no longer on Nextcloud is listed last with `missing`. The same as the list_nextcloud_calendars MCP tool.',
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
        'Ask Nextcloud once whether the user has finished the sign-in, and store the connection and start a sync when they have. Poll every couple of seconds while it answers pending. Signing in to another server or as another user forgets the chosen calendars. The same as the poll_nextcloud_login MCP tool.',
      errors: { 400: errorResponse('Not an address Aurboda may connect to'), 502: upstreamError() },
      ok: 'How far the sign-in has come',
      response: nextcloudLoginPollResponseSchema,
      summary: 'Check a Nextcloud sign-in',
    }),
  },
}
