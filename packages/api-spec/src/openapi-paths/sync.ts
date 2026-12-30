import type { ZodOpenApiOperationObject, ZodOpenApiPathsObject } from 'zod-openapi'

import { z } from 'zod'

import {
  dropboxFolderResponseSchema,
  dropboxSyncResponseSchema,
  dropboxSyncStatusResponseSchema,
  setDropboxFolderBodySchema,
} from '../schemas/dropbox.ts'
import { ownTracksResponseSchema } from '../schemas/locations.ts'
import { nextcloudSyncResponseSchema, nextcloudSyncStatusResponseSchema } from '../schemas/nextcloud.ts'
import {
  outboundSyncFailBodySchema,
  outboundSyncFailResponseSchema,
  outboundSyncHistoryQuerySchema,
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
  syncStateResetQuerySchema,
  syncStravaBodySchema,
  syncWithingsBodySchema,
  withingsSyncResponseSchema,
  withingsSyncStatusResponseSchema,
} from '../schemas/sync.ts'
import { wahooSyncResponseSchema, wahooSyncStatusResponseSchema } from '../schemas/wahoo.ts'
import {
  ouraWebhookBodySchema,
  ouraWebhookChallengeQuerySchema,
  ouraWebhookChallengeResponseSchema,
  stravaWebhookBodySchema,
  stravaWebhookChallengeQuerySchema,
  stravaWebhookChallengeResponseSchema,
  wahooWebhookBodySchema,
  webhookOkSchema,
  withingsNotifyBodySchema,
  withingsNotifyQuerySchema,
} from '../schemas/webhooks.ts'
import { errorResponse } from './responses.ts'

const resetState = (
  provider: string,
  { keepsLastSync = false, withDataType = false }: { keepsLastSync?: boolean; withDataType?: boolean } = {},
): ZodOpenApiOperationObject => ({
  description: keepsLastSync
    ? `Reset the ${provider} sync state${withDataType ? ', of one data type or all of them' : ''} to idle, clearing the error message and rate-limit hold; the last sync time is kept, so the next sync continues from it. Use it to recover from a sync stuck in "syncing". Stored data is kept.`
    : `Forget the ${provider} sync state${withDataType ? ', of one data type or all of them' : ''}: status, error message, rate-limit hold and last sync time, so the next sync is a first sync. Use it to recover from a sync stuck in "syncing" or to force a full sync. Stored data is kept.`,
  ...(withDataType ? { requestParams: { query: syncStateResetQuerySchema } } : {}),
  responses: {
    200: {
      content: { 'application/json': { schema: syncResponseSchema } },
      description: 'Successful response',
    },
    ...(withDataType ? { 400: errorResponse('Invalid query') } : {}),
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

const stravaWebhookPath = z.object({
  token: z.string().meta({ description: 'The webhook secret in the callback path' }),
})

export const paths: ZodOpenApiPathsObject = {
  '/agents/activitywatch.ps1': { get: agentScript('Windows (PowerShell)', 'text/plain') },
  '/agents/activitywatch.sh': { get: agentScript('Linux and macOS (bash)', 'text/x-shellscript') },
  '/ownTracks': {
    post: {
      description:
        "The OwnTracks HTTP endpoint: point the OwnTracks app's HTTP mode here. Authenticates with HTTP Basic auth, not a bearer token: the Aurboda username, and as the password the account password or an API token (`POST /auth/tokens`). A passkey-only account uses an API token. A token limited to `source:owntracks` is enough. A `location` message is stored as a location point with source owntracks (its `inregions` becoming the point's regions), a `waypoint` message as a place, and a `status` message is accepted and dropped; other message types are ignored. Answers an empty JSON array, the empty list of messages OwnTracks expects back.",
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
                id: 'OwnTracksMessage',
              }),
          },
        },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: ownTracksResponseSchema } },
          description: 'Accepted; an empty list of messages back',
        },
        401: errorResponse(
          'No Basic credentials, the username, password or API token is wrong, or the API token has expired',
        ),
        402: {
          content: { 'application/json': { schema: accountReadOnlyResponseSchema } },
          description:
            'The account is read-only: its plan expired past the grace period, so no new data is stored until it is renewed',
        },
        403: errorResponse('The API token is limited to another data source'),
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
        "Push ActivityWatch window events from a device, as the ActivityWatch push agent does. Events are stored as screen time per device (`device_name`; existing records are matched by their source, start time, app and device) and categorised by the user's screen time categories. When the batch inserts or extends records, triggers deduction rule evaluation over the submitted events' time range. An API token limited to `source:activitywatch` is enough.",
      requestBody: { content: { 'application/json': { schema: syncActivityWatchBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: activityWatchSyncResponseSchema } },
          description: 'The import transaction committed',
        },
        400: errorResponse('Invalid body'),
        401: errorResponse('Not authenticated, or the API token has expired'),
        403: errorResponse('The API token is limited to another data source'),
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
  '/dropbox/folder': {
    get: {
      description:
        'The Dropbox folder whose activity files are imported (default /Apps/WahooFitness, where the Wahoo app saves rides), whether a Dropbox account is connected, and its email when Dropbox answers. The same as the get_source_connection MCP tool with `provider` dropbox.',
      responses: {
        200: {
          content: { 'application/json': { schema: dropboxFolderResponseSchema } },
          description: 'The folder and the connection',
        },
      },
      security: [{ bearerAuth: [] }],
      summary: 'Get the Dropbox import folder',
      tags: ['Sync'],
    },
    put: {
      description:
        'Choose the Dropbox folder whose activity files (FIT, GPX and TCX, gzipped or not, in it and its subfolders) are imported. Changing it lists the new folder from the start at the next sync; files already imported are recognised by their content and not imported twice. The same as the set_import_folder MCP tool with `provider` dropbox.',
      requestBody: { content: { 'application/json': { schema: setDropboxFolderBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: dropboxFolderResponseSchema } },
          description: 'The folder after the change',
        },
        400: errorResponse('Not a folder path starting with /'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Set the Dropbox import folder',
      tags: ['Sync'],
    },
  },
  '/sync/dropbox': {
    post: {
      description:
        'Import the activity files new in the chosen Dropbox folder since the last sync (on the first sync, every file in it), each through an archive import of the source activity_files, so a pass shows in the import history. The pass runs in the background: the answer is 202 with `status` syncing, already_syncing when a pass is running already, or not_connected. Follow it with `GET /sync/dropbox/status`. The same as the sync_source MCP tool with `provider` dropbox.',
      responses: {
        202: {
          content: { 'application/json': { schema: dropboxSyncResponseSchema } },
          description: 'Sync started in the background, one was already running, or Dropbox is not connected',
        },
        400: errorResponse('Dropbox integration unavailable'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sync Dropbox activity files',
      tags: ['Sync'],
    },
  },
  '/sync/dropbox/state': { delete: resetState('Dropbox') },
  '/sync/dropbox/status': { get: syncStatus('Dropbox', dropboxSyncStatusResponseSchema) },
  '/sync/nextcloud': {
    post: {
      description:
        'Sync the chosen Nextcloud calendars: each that changed since the last sync, and each at least once a day, is read and stored like an ICS calendar. Then the address books with contacts that people are linked to: each that changed is read, and its birthdays and dates are carried to those people. Then the folder of activity files, when one is chosen: each FIT, GPX and TCX file in it or below it that is new or changed goes through an archive import of the source activity_files, one run per sync. Runs in the background: the answer is 202 with `status` syncing, already_syncing when a sync is running already, or not_connected. Follow it with `GET /sync/nextcloud/status`. The same as the sync_source MCP tool with `provider` nextcloud.',
      responses: {
        202: {
          content: { 'application/json': { schema: nextcloudSyncResponseSchema } },
          description:
            'Sync started in the background, one was already running, or Nextcloud is not connected',
        },
        400: errorResponse('Nextcloud integration unavailable'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sync Nextcloud calendars, contacts and activity files',
      tags: ['Sync'],
    },
  },
  '/sync/nextcloud/state': { delete: resetState('Nextcloud') },
  '/sync/nextcloud/status': { get: syncStatus('Nextcloud', nextcloudSyncStatusResponseSchema) },
  '/sync/wahoo': {
    post: {
      description:
        "Import the Wahoo workouts not imported yet (on the first sync, the whole history): each workout's FIT file goes through an archive import of the source activity_files, one run per pass, so a pass shows in the import history. A workout Wahoo has no file for yet is tried again for three days. The pass stops early, keeping what it did, when Wahoo's rate limit runs low, and the next pass goes on from there. It runs in the background: the answer is 202 with `status` syncing, already_syncing when a pass is running already, or not_connected. Follow it with `GET /sync/wahoo/status`. The same as the sync_source MCP tool with `provider` wahoo.",
      responses: {
        202: {
          content: { 'application/json': { schema: wahooSyncResponseSchema } },
          description: 'Sync started in the background, one was already running, or Wahoo is not connected',
        },
        400: errorResponse('Wahoo integration unavailable'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sync Wahoo workouts',
      tags: ['Sync'],
    },
  },
  '/sync/wahoo/state': {
    delete: {
      ...resetState('Wahoo'),
      description:
        'Forget the Wahoo sync state: status, error message, rate-limit hold and last sync time. Which workouts were already imported is kept, so the next sync does not fetch them again. Use it to recover from a sync stuck in "syncing" or to clear a rate-limit hold. Stored data is kept.',
    },
  },
  '/sync/wahoo/status': { get: syncStatus('Wahoo', wahooSyncStatusResponseSchema) },
  '/sync/garmin': {
    post: {
      description:
        'Sync data from Garmin, through the Garmin Connect login, a Personal API key, or both: daily summary, heart rate, HRV, sleep, stress, body battery, activities, SpO2, respiration, training readiness and intensity minutes, and with a Personal API key also weight and body composition, hydration, fitness age, heart rate zones, nutrition (as meals) and menstrual cycle, skipping the data types disabled in user settings. The sync runs in the background: the answer is 202 with `status` syncing, or already_syncing when a Garmin sync is running already. Follow it with `GET /sync/garmin/status`.',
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
      requestParams: { query: outboundSyncHistoryQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: outboundSyncResponseSchema } },
          description: 'Outbound sync entries, newest first',
        },
        400: errorResponse('`limit` is not an integer from 1 to 500'),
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
  '/sync/withings': {
    post: {
      description:
        'Sync body measurements from Withings: weight and body composition, blood pressure, heart rate, SpO2, temperature and VO2 max. Without full_resync it reads what Withings created or changed since a day before the last sync; a first sync or full_resync reads the last 365 days (or from start_date), and the background sync then walks the older history a year at a time. A measurement already in Aurboda, or deleted here, is left as it is. The same as the sync_source MCP tool with `provider` withings.',
      requestBody: { content: { 'application/json': { schema: syncWithingsBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: withingsSyncResponseSchema } },
          description: 'Sync result; `success` is false when `result.status` is anything but success',
        },
        400: errorResponse('Invalid body, Withings not connected, or the integration is not available'),
        500: errorResponse('The sync failed unexpectedly'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Sync Withings measurements',
      tags: ['Sync'],
    },
  },
  '/sync/withings/state': { delete: resetState('Withings', { keepsLastSync: true }) },
  '/sync/withings/status': {
    get: syncStatus(
      'Withings',
      withingsSyncStatusResponseSchema,
      ' `push` tells whether Withings notifies this server of new measurements, and why it does not when the subscription failed.',
    ),
  },
  '/webhooks/garmin/{token}': {
    post: {
      description:
        "The Connect with Garmin push endpoint, which Garmin's Developer Program posts every summary type and connection notice to. The path carries a server secret (the URL is shown to admins setting up the Garmin app); a request without it is answered 404 before its body is read. Answered with an empty body. Pushed records are stored and queued for processing; an unreadable body is answered 200 and dropped, since Garmin resends anything not answered 200.",
      requestBody: {
        content: {
          'application/json': {
            schema: z.record(z.string(), z.array(z.unknown())).meta({
              description: 'Garmin push payload: summary type → list of summaries or notices',
              id: 'GarminPushBody',
            }),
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
        "Oura's webhook subscription verification: answers the `challenge` Oura sends back to it when `verification_token` is the token this server subscribed with. Served only while the Oura webhook is enabled by an admin.",
      requestParams: { query: ouraWebhookChallengeQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: ouraWebhookChallengeResponseSchema } },
          description: 'The challenge echoed back',
        },
        400: errorResponse('No challenge given'),
        401: errorResponse("The verification token is not this server's"),
        404: errorResponse('The Oura webhook is not enabled'),
      },
      summary: 'Verify the Oura webhook subscription',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
    post: {
      description:
        "Oura's webhook event receiver: a create or update of a user's data schedules a sync of that data type for the user Oura names, a few seconds later so bursts are coalesced. Oura signs each event: `x-oura-signature` is the uppercase hex HMAC-SHA256 of `x-oura-timestamp` followed by the body, under the Oura app's client secret, and the timestamp must be within 15 minutes of now. An event without those headers is refused. Events for unknown users or data types are acknowledged and ignored. Served only while the Oura webhook is enabled by an admin.",
      requestBody: { content: { 'application/json': { schema: ouraWebhookBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: webhookOkSchema } },
          description: 'Event acknowledged',
        },
        400: errorResponse('Invalid body'),
        401: errorResponse(
          'The signature is missing or does not match, or its timestamp is too far from now',
        ),
        404: errorResponse('The Oura webhook is not enabled'),
      },
      summary: 'Receive an Oura webhook event',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
  },
  '/webhooks/strava/{token}': {
    get: {
      description:
        "Strava's webhook subscription validation: answers `hub.challenge` when `hub.mode` is subscribe and `hub.verify_token` is this server's token. The path carries a server secret; any other is answered 404.",
      requestParams: { path: stravaWebhookPath, query: stravaWebhookChallengeQuerySchema },
      responses: {
        200: {
          content: { 'application/json': { schema: stravaWebhookChallengeResponseSchema } },
          description: 'The challenge echoed back',
        },
        400: errorResponse('A `hub.` parameter is missing, or `hub.mode` is not subscribe'),
        403: errorResponse("The verify token is not this server's"),
        404: errorResponse('Wrong path token'),
      },
      summary: 'Verify the Strava webhook subscription',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
    post: {
      description:
        "Strava's webhook event receiver, answered at once with EVENT_RECEIVED. An activity created or updated is queued for fetching, an activity deleted is soft-deleted, and an athlete deauthorizing disconnects Strava for that user. Events for unknown athletes, or naming another subscription than this server's, are ignored. The path carries a server secret; any other is answered 404 before the body is read.",
      requestBody: { content: { 'application/json': { schema: stravaWebhookBodySchema } } },
      requestParams: { path: stravaWebhookPath },
      responses: {
        200: {
          content: { 'text/html': { schema: z.literal('EVENT_RECEIVED') } },
          description: 'Event received',
        },
        404: errorResponse('Wrong path token'),
      },
      summary: 'Receive a Strava webhook event',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
  },
  '/webhooks/wahoo': {
    post: {
      description:
        "Wahoo's webhook event receiver. The body's `webhook_token` must equal the token an admin set as `wahoo_webhook_token` (and typed into the Wahoo app's settings); without one configured, or with another, the event is answered 401. A `workout_summary` event for a connected user is answered 200 at once and its FIT file (`workout_summary.file.url`) is then imported in the background through an archive import of the source activity_files, one run per event; a workout already imported is skipped, and one without a file yet is left for the scheduled sync. Other events, unknown users and bodies without a workout are answered 200 and ignored, so Wahoo does not send them again.",
      requestBody: { content: { 'application/json': { schema: wahooWebhookBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: webhookOkSchema } },
          description: 'Event acknowledged',
        },
        401: errorResponse('No webhook token configured, or the event carries another'),
        413: errorResponse('Body too large'),
      },
      summary: 'Receive a Wahoo webhook event',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
  },
  '/webhooks/withings': {
    get: {
      description:
        'Answers 200 with an empty body, as Withings requires of the notify URL before it accepts a subscription (it checks with HEAD, which is served the same way).',
      responses: { 200: { description: 'Reachable' } },
      summary: 'Check the Withings notify URL',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
    post: {
      description:
        "Withings' data notification receiver, answered at once with 200 whatever the body, so Withings neither retries nor drops the subscription. Notifications are unsigned and only name a user, so each user's callback URL carries a `token`: one for a connected user with that user's token schedules that user's incremental sync a few seconds later (bursts are coalesced), whose window the notified range may widen by up to 30 days. A profile notice of unlink or delete only makes the server check the user's grant with Withings. Unknown users, wrong or missing tokens and unreadable bodies are ignored.",
      requestParams: { query: withingsNotifyQuerySchema },
      requestBody: {
        content: { 'application/x-www-form-urlencoded': { schema: withingsNotifyBodySchema } },
      },
      responses: {
        200: {
          content: { 'application/json': { schema: webhookOkSchema } },
          description: 'Notification acknowledged',
        },
      },
      summary: 'Receive a Withings notification',
      tags: ['Sync'],
      'x-audience': 'webhook',
    },
  },
}
