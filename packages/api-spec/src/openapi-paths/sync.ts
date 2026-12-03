import type { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import {
  outboundSyncFailBodySchema,
  outboundSyncFailResponseSchema,
  outboundSyncRequeueBodySchema,
  outboundSyncRequeueResponseSchema,
  outboundSyncResponseSchema,
} from '../schemas/outbound-sync.ts'
import { accountReadOnlyResponseSchema } from '../schemas/plans.ts'
import {
  activityWatchSyncResponseSchema,
  activityWatchSyncStatusResponseSchema,
  calendarSyncResponseSchema,
  calendarSyncStatusResponseSchema,
  garminSyncResponseSchema,
  garminSyncStatusResponseSchema,
  lastFmSyncResponseSchema,
  lastFmSyncStatusResponseSchema,
  ouraSyncStatusResponseSchema,
  rescueTimeSyncStatusResponseSchema,
  stravaSyncResponseSchema,
  stravaSyncStatusResponseSchema,
  syncActivityWatchBodySchema,
  syncCalendarsBodySchema,
  syncGarminBodySchema,
  syncLastFmBodySchema,
  syncResponseSchema,
  syncStravaBodySchema,
} from '../schemas/sync.ts'
import { errorResponse } from './responses.ts'

const dataTypeQuerySchema = z.object({
  dataType: z.string().optional().meta({
    description:
      'Only reset this data type (e.g. "activities"); every data type of the provider when omitted',
  }),
})

const resetState = (
  provider: string,
  { keepsLastSync = false, withDataType = false }: { keepsLastSync?: boolean; withDataType?: boolean } = {},
): ZodOpenApiOperationObject => ({
  description: keepsLastSync
    ? `Reset the ${provider} sync state${withDataType ? ', of one data type or all of them' : ''} to idle, clearing the error message and rate-limit hold; the last sync time is kept, so the next sync continues from it. Use it to recover from a sync stuck in "syncing". Stored data is kept.`
    : `Forget the ${provider} sync state${withDataType ? ', of one data type or all of them' : ''}: status, error message, rate-limit hold and last sync time, so the next sync is a first sync. Use it to recover from a sync stuck in "syncing" or to force a full sync. Stored data is kept.`,
  ...(withDataType ? { requestParams: { query: dataTypeQuerySchema } } : {}),
  responses: {
    200: {
      content: { 'application/json': { schema: syncResponseSchema } },
      description: 'Successful response',
    },
  },
  security: [{ bearerAuth: [] }],
  summary: `Reset ${provider} sync state`,
  tags: ['Sync'],
})

const syncStatus = (provider: string, schema: z.ZodType, extra = ''): ZodOpenApiOperationObject => ({
  description: `Current ${provider} sync state per data type: last sync time, status, error and rate-limit hold.${extra}`,
  responses: {
    200: {
      content: { 'application/json': { schema } },
      description: 'Successful response',
    },
  },
  security: [{ bearerAuth: [] }],
  summary: `Get ${provider} sync status`,
  tags: ['Sync'],
})

const agentScript = (shell: string, contentType: string): ZodOpenApiOperationObject => ({
  description: `The ${shell} installer for the ActivityWatch push agent, with this server's API base URL filled in, to pipe into a shell. It installs an agent that runs every 5 minutes, reads the local ActivityWatch server and pushes its window events to \`POST /sync/activitywatch\`. Public; cached for five minutes.`,
  responses: {
    200: {
      content: { [contentType]: { schema: z.string() } },
      description: 'The installer script',
    },
  },
  summary: `Get the ActivityWatch agent installer (${shell})`,
  tags: ['Sync'],
  'x-audience': 'public',
})

const webhookOkSchema = z.object({ status: z.literal('ok') })

export const paths: ZodOpenApiPathsObject = {
  '/agents/activitywatch.ps1': { get: agentScript('Windows (PowerShell)', 'text/plain') },
  '/agents/activitywatch.sh': { get: agentScript('Linux and macOS (bash)', 'text/x-shellscript') },
  '/ownTracks': {
    post: {
      description:
        "The OwnTracks HTTP endpoint: point the OwnTracks app's HTTP mode here. Authenticates with HTTP Basic auth, not a bearer token: the Aurboda username, and as the password the account password or an API token (`POST /auth/tokens`). A passkey-only account uses an API token. A `location` message is stored as a location point with source owntracks (its `inregions` becoming the point's regions), a `waypoint` message as a place, and a `status` message is accepted and dropped; other message types are ignored. Answers an empty JSON array, the empty list of messages OwnTracks expects back.",
      requestBody: {
        content: {
          'application/json': {
            schema: z
              .object({
                _type: z.string().meta({ description: 'Message type: location, waypoint, status, …' }),
              })
              .catchall(z.unknown())
              .meta({
                description:
                  'An OwnTracks JSON message, as the OwnTracks app sends it (see the OwnTracks JSON format). For `location`: lat, lon, tst (epoch seconds), and optionally acc, alt, vel and inregions; for `waypoint`: lat, lon, desc, rad and rid.',
              }),
          },
        },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: z.array(z.unknown()).meta({ example: [] }) } },
          description: 'Accepted; an empty list of messages back',
        },
        401: errorResponse('No Basic credentials, or the username, password or API token is wrong'),
        402: {
          content: { 'application/json': { schema: accountReadOnlyResponseSchema } },
          description:
            'The account is read-only: its plan expired past the grace period, so no new data is stored until it is renewed',
        },
        500: errorResponse('Storing the message failed'),
      },
      summary: 'Receive an OwnTracks message',
      tags: ['Locations'],
      'x-audience': 'webhook',
    },
  },
  '/sync/activitywatch': {
    post: {
      description:
        "Push ActivityWatch window events from a device, as the ActivityWatch push agent does. Events are stored as screen time per device (`device_name`; existing records are matched by their source, start time, app and device) and categorised by the user's screen time categories. When the batch inserts or extends records, triggers deduction rule evaluation over the submitted events' time range.",
      requestBody: { content: { 'application/json': { schema: syncActivityWatchBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: activityWatchSyncResponseSchema } },
          description: 'The import transaction committed',
        },
        400: errorResponse('Invalid body'),
        500: errorResponse('Import failed and the batch can be retried'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Push ActivityWatch events',
      tags: ['Sync'],
    },
  },
  '/sync/activitywatch/status': {
    get: syncStatus('ActivityWatch', activityWatchSyncStatusResponseSchema),
  },
  '/sync/calendars': {
    post: {
      description:
        'Sync events from the calendar ICS URLs configured in user settings. Fetches each calendar and stores its events as tags for correlation analysis.',
      requestBody: { content: { 'application/json': { schema: syncCalendarsBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: calendarSyncResponseSchema } },
          description: 'Sync result per calendar',
        },
        400: errorResponse('Invalid body, or no calendars configured in user settings'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sync calendars',
      tags: ['Sync'],
    },
  },
  '/sync/calendars/state': { delete: resetState('calendar') },
  '/sync/calendars/status': { get: syncStatus('calendar', calendarSyncStatusResponseSchema) },
  '/sync/garmin': {
    post: {
      description:
        'Sync data from Garmin, through the Garmin Connect login, a Personal API key, or both: daily summary, heart rate, HRV, sleep, stress, body battery, activities, SpO2, respiration, training readiness and intensity minutes, skipping the data types disabled in user settings. The sync runs in the background: the answer is 202 with `status` syncing, or already_syncing when a Garmin sync is running already. Follow it with `GET /sync/garmin/status`.',
      requestBody: { content: { 'application/json': { schema: syncGarminBodySchema } } },
      responses: {
        202: {
          content: { 'application/json': { schema: garminSyncResponseSchema } },
          description: 'Sync started in the background, or one was already running',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sync Garmin data',
      tags: ['Sync'],
    },
  },
  '/sync/garmin/state': { delete: resetState('Garmin', { withDataType: true }) },
  '/sync/garmin/status': { get: syncStatus('Garmin', garminSyncStatusResponseSchema) },
  '/sync/gravl/state': { delete: resetState('Gravl', { keepsLastSync: true }) },
  '/sync/home-assistant/state': { delete: resetState('Home Assistant') },
  '/sync/lastfm': {
    post: {
      description:
        'Sync scrobbles from Last.fm for the username in user settings, and apply the auto-tagging rules. Without full_resync it continues from the last sync; a first sync or full_resync covers the last 30 days, or from start_date. Triggers deduction rule evaluation over the synced span.',
      requestBody: { content: { 'application/json': { schema: syncLastFmBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: lastFmSyncResponseSchema } },
          description: 'Sync result',
        },
        400: errorResponse(
          'Invalid body, no Last.fm API key configured on the server, or no Last.fm username in user settings',
        ),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sync Last.fm scrobbles',
      tags: ['Sync'],
    },
  },
  '/sync/lastfm/state': { delete: resetState('Last.fm') },
  '/sync/lastfm/status': { get: syncStatus('Last.fm', lastFmSyncStatusResponseSchema) },
  '/sync/oura/state': { delete: resetState('Oura', { withDataType: true }) },
  '/sync/oura/status': { get: syncStatus('Oura', ouraSyncStatusResponseSchema) },
  '/sync/outbound/fail': {
    post: {
      description:
        'Report outbound sync entries that the Android app could not write to Health Connect, with the reason. Only pending entries count. Each failure counts against the entry and keeps it pending for a retry; at the fifth it is marked failed and is no longer offered, until it is re-queued.',
      requestBody: { content: { 'application/json': { schema: outboundSyncFailBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: outboundSyncFailResponseSchema } },
          description: 'How many failures were recorded',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Report outbound sync failures',
      tags: ['Sync'],
    },
  },
  '/sync/outbound/history': {
    get: {
      description:
        'Outbound sync history, newest first: pending, completed and failed entries, with fail_count and fail_reason for debugging sync to Health Connect.',
      requestParams: {
        query: z.object({
          limit: z.coerce
            .number()
            .int()
            .min(1)
            .optional()
            .meta({ description: 'Max entries to return (default 50)' }),
        }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: outboundSyncResponseSchema } },
          description: 'Outbound sync entries, newest first',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get outbound sync history',
      tags: ['Sync'],
    },
  },
  '/sync/outbound/requeue': {
    post: {
      description:
        'Queue a failed or synced outbound sync entry again, so the Android app writes it to Health Connect once more. `requeued` is false when there is no such entry or it is still pending.',
      requestBody: { content: { 'application/json': { schema: outboundSyncRequeueBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: outboundSyncRequeueResponseSchema } },
          description: 'Whether the entry was queued again',
        },
        400: errorResponse('Invalid body'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Re-queue an outbound sync entry',
      tags: ['Sync'],
    },
  },
  '/sync/rescuetime/state': { delete: resetState('RescueTime') },
  '/sync/rescuetime/status': { get: syncStatus('RescueTime', rescueTimeSyncStatusResponseSchema) },
  '/sync/strava': {
    post: {
      description:
        'Sync activities from Strava: the activity list, detailed metrics (heart rate, cadence, power) and GPS routes. The sync is queued with rate limiting and runs in the background; the answer is 202 with its `result.status`. Follow it with `GET /sync/strava/status`.',
      requestBody: { content: { 'application/json': { schema: syncStravaBodySchema } } },
      responses: {
        202: {
          content: { 'application/json': { schema: stravaSyncResponseSchema } },
          description: 'Sync queued, already running, or not connected',
        },
        400: errorResponse('Invalid body'),
        500: errorResponse('The Strava integration is not configured on this server'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sync Strava activities',
      tags: ['Sync'],
    },
  },
  '/sync/strava/state': { delete: resetState('Strava', { keepsLastSync: true, withDataType: true }) },
  '/sync/strava/status': {
    get: syncStatus(
      'Strava',
      stravaSyncStatusResponseSchema,
      " `queue` has the Strava job queue's counts when the queue runs on this server.",
    ),
  },
  '/webhooks/garmin/{token}': {
    post: {
      description:
        "The Connect with Garmin push endpoint, which Garmin's Developer Program posts every summary type and connection notice to. The path carries a server secret (the URL is shown to admins setting up the Garmin app); a request without it is answered 404 before its body is read. Answered with an empty body. Pushed records are stored and queued for processing; an unreadable body is answered 200 and dropped, since Garmin resends anything not answered 200.",
      requestBody: {
        content: {
          'application/json': {
            schema: z
              .record(z.string(), z.array(z.unknown()))
              .meta({ description: 'Garmin push payload: summary type → list of summaries or notices' }),
          },
        },
      },
      requestParams: {
        path: z.object({ token: z.string().meta({ description: 'The push endpoint secret' }) }),
      },
      responses: {
        200: { description: 'Received (or dropped as unreadable)' },
        403: { description: 'The garmin-client-id header names another Garmin app' },
        404: { description: 'Wrong token, or Garmin is not configured on this server' },
        413: { description: 'Body too large' },
        500: { description: 'Storing the push failed; Garmin sends it again' },
      },
      summary: 'Receive a Garmin push',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
  },
  '/webhooks/oura': {
    get: {
      description:
        "Oura's webhook subscription verification: answers the `challenge` Oura sends back to it. Served only while the Oura webhook is enabled by an admin.",
      requestParams: {
        query: z.object({
          challenge: z.string().meta({ description: 'The challenge to echo back' }),
        }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: z.object({ challenge: z.string() }) } },
          description: 'The challenge echoed back',
        },
        400: { description: 'No challenge given' },
        404: { description: 'The Oura webhook is not enabled' },
      },
      summary: 'Verify the Oura webhook subscription',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
    post: {
      description:
        "Oura's webhook event receiver: a create or update of a user's data schedules a sync of that data type for the user Oura names, a few seconds later so bursts are coalesced. Events for unknown users or data types are acknowledged and ignored. Served only while the Oura webhook is enabled by an admin.",
      requestBody: {
        content: {
          'application/json': {
            schema: z
              .object({
                data_type: z.string().meta({ description: 'Oura data type, e.g. daily_sleep' }),
                event_type: z.string().meta({ description: 'create or update' }),
                user_id: z.string().meta({ description: 'Oura user id' }),
                verification_token: z.string().meta({ description: "This server's verification token" }),
              })
              .catchall(z.unknown()),
          },
        },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: webhookOkSchema } },
          description: 'Event acknowledged',
        },
        403: { description: 'Wrong verification token' },
        404: { description: 'The Oura webhook is not enabled' },
      },
      summary: 'Receive an Oura webhook event',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
  },
  '/webhooks/strava': {
    get: {
      description:
        "Strava's webhook subscription validation: answers `hub.challenge` when `hub.mode` is subscribe and `hub.verify_token` is this server's token.",
      requestParams: {
        query: z.object({
          'hub.challenge': z.string().meta({ description: 'The challenge to echo back' }),
          'hub.mode': z.literal('subscribe'),
          'hub.verify_token': z.string().meta({ description: "This server's verify token" }),
        }),
      },
      responses: {
        200: {
          content: { 'application/json': { schema: z.object({ 'hub.challenge': z.string() }) } },
          description: 'The challenge echoed back',
        },
        403: { description: 'Wrong mode or verify token' },
      },
      summary: 'Verify the Strava webhook subscription',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
    post: {
      description:
        "Strava's webhook event receiver, answered at once with EVENT_RECEIVED. An activity created or updated is queued for fetching, an activity deleted is soft-deleted, and an athlete deauthorizing disconnects Strava for that user. Events for unknown athletes are ignored.",
      requestBody: {
        content: {
          'application/json': {
            schema: z.object({
              aspect_type: z.enum(['create', 'update', 'delete']),
              event_time: z.number().int().meta({ description: 'Epoch seconds' }),
              object_id: z.number().int().meta({ description: 'Activity or athlete id' }),
              object_type: z.enum(['activity', 'athlete']),
              owner_id: z.number().int().meta({ description: 'Athlete id' }),
              subscription_id: z.number().int(),
              updates: z.record(z.string(), z.string()).optional(),
            }),
          },
        },
      },
      responses: {
        200: {
          content: { 'text/html': { schema: z.literal('EVENT_RECEIVED') } },
          description: 'Event received',
        },
      },
      summary: 'Receive a Strava webhook event',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
  },
}
