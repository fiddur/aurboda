import { z } from 'zod'

import { browserSegmentSchema } from './browser-segment.ts'
import {
  baseResponseSchema,
  cumulativeMetrics,
  dateOnlySchema,
  iso8601DateTimeSchema,
  syncStatusSchema,
} from './common.ts'

const fullResyncSchema = z.boolean().optional().meta({
  description: 'If true, fetches all historical data',
})
const startDateSyncSchema = dateOnlySchema.optional().meta({
  description: 'Start date for sync (only used with full_resync)',
})

export const providerSyncStatusSchema = z
  .object({
    error_message: z.string().nullable().meta({ description: 'Error message if status is error' }),
    last_sync_time: iso8601DateTimeSchema.nullable().meta({
      description: 'Last successful sync time',
    }),
    provider: z.string().meta({ description: 'Provider name', example: 'oura' }),
    retry_after: iso8601DateTimeSchema.nullable().meta({
      description: 'Time when retry is allowed',
    }),
    status: syncStatusSchema,
  })
  .meta({ id: 'ProviderSyncStatus' })

export type ProviderSyncStatus = z.infer<typeof providerSyncStatusSchema>

export const syncStatusQuerySchema = z
  .object({
    provider: z
      .enum([
        'oura',
        'garmin',
        'strava',
        'rescuetime',
        'calendar',
        'lastfm',
        'activitywatch',
        'gravl',
        'home_assistant',
        'weather',
        'dropbox',
        'withings',
        'wahoo',
        'nextcloud',
        'all',
      ])
      .optional()
      .meta({
        description: 'Provider to check (defaults to all)',
      }),
  })
  .meta({ id: 'SyncStatusQuery' })

export type SyncStatusQuery = z.infer<typeof syncStatusQuerySchema>

export const syncProviderSchema = z
  .enum([
    'oura',
    'garmin',
    'strava',
    'rescuetime',
    'calendar',
    'lastfm',
    'activitywatch',
    'gravl',
    'home_assistant',
    'weather',
    'dropbox',
    'withings',
    'wahoo',
    'nextcloud',
    'all',
  ])
  .meta({
    description: 'Which provider to check',
  })

export type SyncProviderType = z.infer<typeof syncProviderSchema>

/** The sources Aurboda fetches from by itself, so each can be synced now and have its sync state reset. */
export const resettableSyncProviders = [
  'oura',
  'garmin',
  'strava',
  'gravl',
  'rescuetime',
  'calendar',
  'lastfm',
  'home_assistant',
  'weather',
  'dropbox',
  'withings',
  'wahoo',
  'nextcloud',
] as const

export type ResettableSyncProvider = (typeof resettableSyncProviders)[number]

export const syncSourceToolSchema = z
  .object({
    full_resync: z.boolean().optional().meta({
      description:
        'Read again from start_date, or from as far back as a first sync does. Not for dropbox, wahoo and nextcloud',
    }),
    provider: z.enum(resettableSyncProviders).meta({ description: 'Which source to sync' }),
    start_date: dateOnlySchema.optional().meta({
      description:
        'How far back a first sync or full_resync reads; weather reads from it any time. Not for strava, calendar, dropbox, wahoo and nextcloud',
    }),
  })
  .meta({ description: 'Input for syncing a data source over MCP', id: 'SyncSourceToolInput' })

const resetDataTypeSchema = z.string().min(1).max(64)

export const syncStateResetQuerySchema = z
  .object({
    data_type: resetDataTypeSchema.optional().meta({
      description:
        'Only reset this data type (e.g. "activities"); every data type of the provider when omitted',
    }),
    dataType: resetDataTypeSchema.optional().meta({
      deprecated: true,
      description: 'Deprecated spelling of `data_type`, read only when `data_type` is absent',
    }),
  })
  .meta({ description: 'Which data type of a provider to reset', id: 'SyncStateResetQuery' })

export type SyncStateResetQuery = z.infer<typeof syncStateResetQuerySchema>

export const syncOuraBodySchema = z
  .object({
    full_resync: fullResyncSchema,
    start_date: startDateSyncSchema,
  })
  .meta({ id: 'SyncOuraBody' })

export type SyncOuraBody = z.infer<typeof syncOuraBodySchema>

export const syncGarminBodySchema = z
  .object({
    full_resync: fullResyncSchema,
    start_date: startDateSyncSchema,
  })
  .meta({ id: 'SyncGarminBody' })

export type SyncGarminBody = z.infer<typeof syncGarminBodySchema>

export const reprocessGarminPushesBodySchema = z
  .object({
    since: iso8601DateTimeSchema.optional().meta({
      description:
        'Process again what Connect with Garmin pushed since this time (default 7 days ago; at most 90 days back, an earlier time is taken as 90 days ago)',
    }),
  })
  .meta({
    description:
      'Process the stored Connect with Garmin pushes again, the same way a fresh push is processed',
    id: 'ReprocessGarminPushesBody',
  })

export type ReprocessGarminPushesBody = z.infer<typeof reprocessGarminPushesBodySchema>

export const reprocessGarminPushesResponseSchema = baseResponseSchema
  .extend({
    queued: z.number().int().optional().meta({ description: 'How many stored push records were queued' }),
  })
  .meta({ id: 'ReprocessGarminPushesResponse' })

export type ReprocessGarminPushesResponse = z.infer<typeof reprocessGarminPushesResponseSchema>

export const sourceTasks = ['reprocess_garmin_pushes', 'subscribe_withings_push'] as const

export type SourceTask = (typeof sourceTasks)[number]

export const runSourceTaskToolSchema = z
  .object({
    since: reprocessGarminPushesBodySchema.shape.since.meta({
      description:
        'For reprocess_garmin_pushes: process what was pushed since this time (default 7 days ago; at most 90 days back, an earlier time is taken as 90 days ago)',
    }),
    task: z.enum(sourceTasks).meta({
      description:
        'reprocess_garmin_pushes: process the stored Connect with Garmin pushes again; subscribe_withings_push: ask Withings again to notify this server of new measurements',
    }),
  })
  .meta({ description: 'Input for a repair task of a data source over MCP', id: 'RunSourceTaskToolInput' })

export const connectGarminPersonalKeyBodySchema = z
  .object({
    api_key: z.string().trim().min(1).max(4096).meta({
      description: 'Garmin Personal API key, created in Garmin Connect (Settings → Personal API token)',
    }),
    expires_at: dateOnlySchema.meta({
      description: 'The date the key expires, as chosen when it was created in Garmin Connect',
    }),
  })
  .meta({
    description: "Connect Garmin with a Personal API key from Garmin's official Personal API",
    id: 'ConnectGarminPersonalKeyBody',
  })

export type ConnectGarminPersonalKeyBody = z.infer<typeof connectGarminPersonalKeyBodySchema>

export const authActionResponseSchema = z
  .object({
    error: z.string().optional().meta({ description: 'Why the action failed, when it did' }),
    success: z.boolean(),
  })
  .meta({
    description: "The answer to connecting or disconnecting a data source's credentials",
    id: 'AuthActionResponse',
  })

export type AuthActionResponse = z.infer<typeof authActionResponseSchema>

export const garminLoginResponseSchema = authActionResponseSchema
  .extend({
    mfa_required: z
      .boolean()
      .optional()
      .meta({ description: 'Garmin asks for an MFA code, to be sent to /auth/garmin/mfa' }),
  })
  .meta({ description: 'The answer to a Garmin Connect login', id: 'GarminLoginResponse' })

export type GarminLoginResponse = z.infer<typeof garminLoginResponseSchema>

export const garminLoginBodySchema = z
  .object({
    email: z.string().min(1).meta({ description: 'Garmin Connect email address' }),
    password: z.string().min(1).meta({ description: 'Garmin Connect password; never stored' }),
  })
  .meta({
    description: 'Log in to Garmin Connect with its credentials; only the session tokens are kept',
    id: 'GarminLoginBody',
  })

export type GarminLoginBody = z.infer<typeof garminLoginBodySchema>

export const garminMfaBodySchema = z
  .object({
    mfa_code: z.string().min(1).meta({ description: 'The code Garmin sent for the pending login' }),
  })
  .meta({ description: 'The MFA code that finishes a Garmin Connect login', id: 'GarminMfaBody' })

export type GarminMfaBody = z.infer<typeof garminMfaBodySchema>

export const oauthConnectUrlResponseSchema = authActionResponseSchema
  .extend({
    url: z.string().optional().meta({ description: 'Where to send the browser to consent at the provider' }),
  })
  .meta({ description: 'The answer to starting an OAuth connection', id: 'OAuthConnectUrlResponse' })

export type OAuthConnectUrlResponse = z.infer<typeof oauthConnectUrlResponseSchema>

export const completeOAuthBodySchema = z
  .object({
    code: z.string().min(1).max(2048).meta({ description: 'The authorization code the provider returned' }),
    state: z.string().min(1).max(4096).meta({ description: 'The state the provider returned with it' }),
  })
  .meta({
    description:
      'Finish a Garmin, Oura, Strava, Gravl, Dropbox, Wahoo, Withings or recipe site sign-in as the signed-in user, who must be the user that started it',
    id: 'CompleteOAuthBody',
  })

export type CompleteOAuthBody = z.infer<typeof completeOAuthBodySchema>

export const syncRescueTimeBodySchema = z
  .object({
    full_resync: fullResyncSchema,
    start_date: startDateSyncSchema,
  })
  .meta({ id: 'SyncRescueTimeBody' })

export type SyncRescueTimeBody = z.infer<typeof syncRescueTimeBodySchema>

export const syncGravlBodySchema = z
  .object({
    full_resync: fullResyncSchema,
    start_date: startDateSyncSchema,
  })
  .meta({ id: 'SyncGravlBody' })

export type SyncGravlBody = z.infer<typeof syncGravlBodySchema>

export const syncWithingsBodySchema = z
  .object({
    full_resync: fullResyncSchema.meta({
      description:
        'If true, fetches the last 365 days (or from start_date) and walks the older history again, a year per background tick',
    }),
    start_date: startDateSyncSchema,
  })
  .meta({ id: 'SyncWithingsBody' })

export type SyncWithingsBody = z.infer<typeof syncWithingsBodySchema>

export const syncHomeAssistantBodySchema = z
  .object({
    full_resync: fullResyncSchema,
    start_date: startDateSyncSchema,
  })
  .meta({ id: 'SyncHomeAssistantBody' })

export type SyncHomeAssistantBody = z.infer<typeof syncHomeAssistantBodySchema>

export const syncWeatherBodySchema = z
  .object({
    full_resync: z.boolean().optional().meta({
      description: 'If true, fetches the last 90 days again instead of continuing from the last sync',
    }),
    start_date: dateOnlySchema.optional().meta({
      description:
        'Fetch the weather from this date up to now instead (any date; days older than 90 days come from the Open-Meteo archive)',
    }),
  })
  .meta({ id: 'SyncWeatherBody' })

export type SyncWeatherBody = z.infer<typeof syncWeatherBodySchema>

export const syncCalendarsBodySchema = z
  .object({
    full_resync: fullResyncSchema,
  })
  .meta({ id: 'SyncCalendarsBody' })

export type SyncCalendarsBody = z.infer<typeof syncCalendarsBodySchema>

export const syncResponseSchema = baseResponseSchema
  .extend({
    message: z.string().optional().meta({ description: 'Status message' }),
  })
  .meta({ id: 'SyncResponse' })

export type SyncResponse = z.infer<typeof syncResponseSchema>

/** A deduplicated daily total for a cumulative metric from Health Connect. */
export const dailyAggregateSchema = z
  .object({
    data_origins: z.array(z.string()).meta({ description: 'Contributing app package names' }),
    date: dateOnlySchema,
    metric: z.enum(cumulativeMetrics).meta({ description: 'Cumulative metric type' }),
    timezone: z
      .string()
      .meta({
        description: 'IANA timezone of the device when the aggregate was computed (e.g. "Europe/Stockholm")',
        example: 'Europe/Stockholm',
      })
      .optional(),
    value: z.number().meta({ description: 'Aggregated value for the day' }),
  })
  .meta({ id: 'DailyAggregate' })

export interface DailyAggregate {
  data_origins: string[]
  date: string
  metric: (typeof cumulativeMetrics)[number]
  timezone?: string
  value: number
}

export const dailyAggregatesBodySchema = z
  .object({
    data: z.array(dailyAggregateSchema).meta({ description: 'Array of daily aggregates' }),
  })
  .meta({ id: 'DailyAggregatesBody' })

export type DailyAggregatesBody = z.infer<typeof dailyAggregatesBodySchema>

export const healthConnectMetadataSchema = z
  .object({
    id: z.string().optional().meta({ description: 'Record ID from Health Connect' }),
  })
  .passthrough()
  .meta({ id: 'HealthConnectMetadata' })

/** Generic schema for any Health Connect record type. */
export const healthConnectRecordSchema = z
  .object({
    end_time: iso8601DateTimeSchema.optional().meta({ description: 'End time for interval records' }),
    metadata: healthConnectMetadataSchema.optional(),
    start_time: iso8601DateTimeSchema.optional().meta({ description: 'Start time' }),
    time: iso8601DateTimeSchema.optional().meta({ description: 'Time for instant records' }),
  })
  .passthrough()
  .meta({ id: 'HealthConnectRecord' })

export type HealthConnectRecord = z.infer<typeof healthConnectRecordSchema>

export const healthConnectSyncBodySchema = z
  .object({
    data: z.union([healthConnectRecordSchema, z.array(healthConnectRecordSchema)]).meta({
      description: 'Single record or array of Health Connect records',
    }),
  })
  .meta({ id: 'HealthConnectSyncBody' })

export type HealthConnectSyncBody = z.infer<typeof healthConnectSyncBodySchema>

/** Sent when Health Connect reports records deleted on the device. */
export const healthConnectDeletionsBodySchema = z
  .object({
    data: z.array(z.string()).min(1).meta({
      description: 'Array of Health Connect record external IDs to delete',
    }),
  })
  .meta({ id: 'HealthConnectDeletionsBody' })

export type HealthConnectDeletionsBody = z.infer<typeof healthConnectDeletionsBodySchema>

export const ouraSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Oura sync states' }),
  })
  .meta({ id: 'OuraSyncStatusResponse' })

export type OuraSyncStatusResponse = z.infer<typeof ouraSyncStatusResponseSchema>

export const rescueTimeSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'RescueTime sync states' }),
  })
  .meta({ id: 'RescueTimeSyncStatusResponse' })

export type RescueTimeSyncStatusResponse = z.infer<typeof rescueTimeSyncStatusResponseSchema>

export const syncResultStatusSchema = z.enum(['success', 'skipped', 'error', 'rate_limited']).meta({
  description: 'Status of sync operation',
  id: 'SyncResultStatus',
})

export type SyncResultStatus = z.infer<typeof syncResultStatusSchema>

export const ouraDataTypeSchema = z
  .enum([
    'dailyActivity',
    'dailyCardiovascularAge',
    'dailyReadiness',
    'dailyResilience',
    'dailySleep',
    'dailySpo2',
    'dailyStress',
    'heartRate',
    'sessions',
    'sleep',
    'tags',
    'workouts',
  ])
  .meta({
    description: 'Oura data type',
    id: 'OuraDataType',
  })

export type OuraDataType = z.infer<typeof ouraDataTypeSchema>

export const ouraSyncResultSchema = z
  .object({
    data_type: ouraDataTypeSchema,
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    records_processed: z.number().int().meta({ description: 'Number of records processed' }),
    retry_after: iso8601DateTimeSchema.optional().meta({ description: 'Time when retry is allowed' }),
    status: syncResultStatusSchema,
  })
  .meta({ id: 'OuraSyncResult' })

export type OuraSyncResult = z.infer<typeof ouraSyncResultSchema>

export const garminDataTypeSchema = z
  .enum([
    'dailySummary',
    'heartRate',
    'hrv',
    'sleep',
    'stress',
    'bodyBattery',
    'activities',
    'spo2',
    'respiration',
    'trainingReadiness',
    'intensityMinutes',
    'weight',
    'hydration',
    'fitnessAge',
    'heartRateZones',
    'nutrition',
    'menstrualCycle',
  ])
  .meta({
    description: 'Garmin data type',
    id: 'GarminDataType',
  })

export type GarminDataType = z.infer<typeof garminDataTypeSchema>

export const garminSyncResultSchema = z
  .object({
    data_type: garminDataTypeSchema,
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    errors_by_day: z
      .number()
      .int()
      .optional()
      .meta({ description: 'Number of days that had fetch errors (data still synced for other days)' }),
    records_processed: z.number().int().meta({ description: 'Number of records processed' }),
    retry_after: iso8601DateTimeSchema.optional().meta({ description: 'Time when retry is allowed' }),
    status: syncResultStatusSchema,
  })
  .meta({ id: 'GarminSyncResult' })

export type GarminSyncResult = z.infer<typeof garminSyncResultSchema>

export const syncStravaBodySchema = z
  .object({
    full_resync: fullResyncSchema,
  })
  .meta({ id: 'SyncStravaBody' })

export type SyncStravaBody = z.infer<typeof syncStravaBodySchema>

export const stravaSyncResultSchema = z
  .object({
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    status: z
      .enum(['syncing', 'already_syncing', 'queued', 'not_connected'])
      .meta({ description: 'Async sync status' }),
  })
  .meta({ id: 'StravaSyncResult' })

export type StravaSyncResult = z.infer<typeof stravaSyncResultSchema>

export const stravaSyncResponseSchema = baseResponseSchema
  .extend({
    result: stravaSyncResultSchema.optional().meta({ description: 'Sync result' }),
  })
  .meta({ id: 'StravaSyncResponse' })

export type StravaSyncResponse = z.infer<typeof stravaSyncResponseSchema>

export const stravaQueueStatusSchema = z
  .object({
    active_count: z.number().int().meta({ description: 'Jobs currently being processed' }),
    queued_count: z.number().int().meta({ description: 'Jobs waiting in the queue' }),
  })
  .meta({ id: 'StravaQueueStatus' })

export type StravaQueueStatusType = z.infer<typeof stravaQueueStatusSchema>

export const stravaSyncStatusResponseSchema = baseResponseSchema
  .extend({
    queue: stravaQueueStatusSchema.optional().meta({ description: 'Strava job queue status' }),
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Strava sync states' }),
  })
  .meta({ id: 'StravaSyncStatusResponse' })

export type StravaSyncStatusResponse = z.infer<typeof stravaSyncStatusResponseSchema>

export const syncStateEntrySchema = z
  .object({
    data_type: z.string().meta({ description: 'Data type the state is for', example: 'sleep' }),
    error_message: z.string().nullable().optional().meta({ description: 'Error message if status is error' }),
    id: z.string().optional().meta({ description: 'Sync state ID' }),
    last_sync_time: iso8601DateTimeSchema.optional().meta({ description: 'Last successful sync time' }),
    provider: z.string().meta({ description: 'Provider name', example: 'oura' }),
    retry_after: iso8601DateTimeSchema.optional().meta({ description: 'Time when retry is allowed' }),
    status: syncStatusSchema,
    sync_start_date: iso8601DateTimeSchema.optional().meta({
      description: 'Earliest time the sync has covered',
    }),
    updated_at: iso8601DateTimeSchema.optional().meta({ description: 'When the state last changed' }),
  })
  .meta({ description: "One data type's sync state for a provider", id: 'SyncStateEntry' })

export type SyncStateEntry = z.infer<typeof syncStateEntrySchema>

export const wahooHistoryStatusSchema = z
  .object({
    history_complete: z.boolean().meta({
      description:
        'Whether the whole Wahoo workout history has been listed once; until then each sync goes on from history_next_page',
    }),
    history_next_page: z.number().int().meta({
      description: 'The page of the workout list (30 workouts each, newest first) the next sync goes on from',
    }),
  })
  .meta({ description: 'How far the Wahoo workout history has been listed', id: 'WahooHistoryStatus' })

export type WahooHistoryStatus = z.infer<typeof wahooHistoryStatusSchema>

export const syncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z
      .record(z.string(), z.array(syncStateEntrySchema))
      .optional()
      .meta({ description: 'Sync states per data type, keyed by provider' }),
    strava_queue: stravaQueueStatusSchema.optional().meta({
      description:
        'Strava job queue counts; present for provider all or strava when the queue runs on this server',
    }),
    wahoo_history: wahooHistoryStatusSchema.optional().meta({
      description:
        'How far the Wahoo workout history has been listed; present for provider wahoo, and for all when Wahoo has sync states',
    }),
  })
  .meta({ id: 'SyncStatusResponse' })

export type SyncStatusResponse = z.infer<typeof syncStatusResponseSchema>

export const rescueTimeSyncResultSchema = z
  .object({
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    records_processed: z.number().int().meta({ description: 'Number of records processed' }),
    retry_after: iso8601DateTimeSchema.optional().meta({ description: 'Time when retry is allowed' }),
    status: syncResultStatusSchema,
  })
  .meta({ id: 'RescueTimeSyncResult' })

export type RescueTimeSyncResult = z.infer<typeof rescueTimeSyncResultSchema>

export const gravlSyncResultSchema = z
  .object({
    activities_created: z
      .number()
      .int()
      .meta({ description: 'Workouts stored as new activities (no Health Connect session to enrich)' }),
    activities_enriched: z
      .number()
      .int()
      .meta({ description: 'Existing Health Connect sessions enriched with Gravl set detail' }),
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    retry_after: iso8601DateTimeSchema.optional().meta({ description: 'Time when retry is allowed' }),
    status: syncResultStatusSchema,
    workouts_processed: z
      .number()
      .int()
      .meta({ description: 'Real (non-external) Gravl workouts seen in the sync window' }),
  })
  .meta({ id: 'GravlSyncResult' })

export type GravlSyncResult = z.infer<typeof gravlSyncResultSchema>

export const gravlSyncResponseSchema = baseResponseSchema
  .extend({
    result: gravlSyncResultSchema.optional().meta({ description: 'Sync result' }),
  })
  .meta({ id: 'GravlSyncResponse' })

export type GravlSyncResponse = z.infer<typeof gravlSyncResponseSchema>

export const gravlSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Gravl sync states' }),
  })
  .meta({ id: 'GravlSyncStatusResponse' })

export type GravlSyncStatusResponse = z.infer<typeof gravlSyncStatusResponseSchema>

export const withingsSyncResultSchema = z
  .object({
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    groups_processed: z
      .number()
      .int()
      .meta({ description: 'Withings measure groups (one weigh-in, one blood pressure reading, …) read' }),
    points_written: z
      .number()
      .int()
      .meta({ description: 'Measurements stored; those already in Aurboda or deleted here are not counted' }),
    retry_after: iso8601DateTimeSchema.optional().meta({ description: 'Time when retry is allowed' }),
    status: syncResultStatusSchema,
  })
  .meta({ id: 'WithingsSyncResult' })

export type WithingsSyncResult = z.infer<typeof withingsSyncResultSchema>

export const withingsSyncResponseSchema = baseResponseSchema
  .extend({
    result: withingsSyncResultSchema.optional().meta({ description: 'Sync result' }),
  })
  .meta({ id: 'WithingsSyncResponse' })

export type WithingsSyncResponse = z.infer<typeof withingsSyncResponseSchema>

export const withingsPushStatusSchema = z
  .object({
    checked_at: iso8601DateTimeSchema.nullable().meta({
      description: 'When the subscription was last made or checked',
    }),
    error: z.string().nullable().meta({ description: 'Why the last subscription failed' }),
    status: z.enum(['subscribed', 'failed', 'unknown']).meta({
      description:
        'subscribed: Withings notifies this server of new measurements; failed: the subscription was refused (often because Withings cannot reach the notify URL); unknown: not tried yet',
    }),
  })
  .meta({
    description: 'Whether Withings pushes notifications of new measurements to this server',
    id: 'WithingsPushStatus',
  })

export type WithingsPushStatus = z.infer<typeof withingsPushStatusSchema>

export const withingsSyncStatusResponseSchema = baseResponseSchema
  .extend({
    push: withingsPushStatusSchema.optional(),
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Withings sync states' }),
  })
  .meta({ id: 'WithingsSyncStatusResponse' })

export type WithingsSyncStatusResponse = z.infer<typeof withingsSyncStatusResponseSchema>

export const withingsPushSubscribeResponseSchema = baseResponseSchema
  .extend({
    push: withingsPushStatusSchema.optional(),
  })
  .meta({ id: 'WithingsPushSubscribeResponse' })

export type WithingsPushSubscribeResponse = z.infer<typeof withingsPushSubscribeResponseSchema>

export const homeAssistantSyncResultSchema = z
  .object({
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    locations_fetched: z
      .number()
      .int()
      .meta({ description: 'States with coordinates that Home Assistant returned for the sync window' }),
    locations_inserted: z.number().int().meta({ description: 'Location rows that were new' }),
    locations_superseded: z.number().int().meta({
      description: 'Location rows soft-deleted because an activity GPS track covers their time',
    }),
    status: z.enum(['success', 'error']).meta({ description: 'Sync status' }),
  })
  .meta({ id: 'HomeAssistantSyncResult' })

export type HomeAssistantSyncResult = z.infer<typeof homeAssistantSyncResultSchema>

export const homeAssistantSyncResponseSchema = baseResponseSchema
  .extend({
    result: homeAssistantSyncResultSchema.optional().meta({ description: 'Sync result' }),
  })
  .meta({ id: 'HomeAssistantSyncResponse' })

export type HomeAssistantSyncResponse = z.infer<typeof homeAssistantSyncResponseSchema>

export const homeAssistantSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Home Assistant sync states' }),
  })
  .meta({ id: 'HomeAssistantSyncStatusResponse' })

export type HomeAssistantSyncStatusResponse = z.infer<typeof homeAssistantSyncStatusResponseSchema>

export const weatherSyncResultSchema = z
  .object({
    cells: z.number().int().meta({ description: 'Distinct rounded locations fetched in this run' }),
    cells_deferred: z.number().int().meta({
      description: 'Rounded locations not fetched by this run (at most 20 per run): sync again to fetch them',
    }),
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    hours_stored: z.number().int().meta({ description: 'Hours of weather stored' }),
    status: z.enum(['success', 'skipped', 'error']).meta({
      description: 'Sync status; skipped when weather is not enabled',
    }),
    window_end: iso8601DateTimeSchema.optional().meta({
      description:
        'Set when a start_date run was capped at 366 days: the weather was fetched up to this time, fetch again with start_date from here to continue',
    }),
  })
  .meta({ id: 'WeatherSyncResult' })

export type WeatherSyncResult = z.infer<typeof weatherSyncResultSchema>

export const weatherSyncResponseSchema = baseResponseSchema
  .extend({
    result: weatherSyncResultSchema.optional().meta({ description: 'Sync result' }),
  })
  .meta({ id: 'WeatherSyncResponse' })

export type WeatherSyncResponse = z.infer<typeof weatherSyncResponseSchema>

export const weatherSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Weather sync states' }),
  })
  .meta({ id: 'WeatherSyncStatusResponse' })

export type WeatherSyncStatusResponse = z.infer<typeof weatherSyncStatusResponseSchema>

export const ouraSyncResponseSchema = baseResponseSchema
  .extend({
    results: z.array(ouraSyncResultSchema).optional().meta({ description: 'Sync results per data type' }),
  })
  .meta({ id: 'OuraSyncResponse' })

export type OuraSyncResponse = z.infer<typeof ouraSyncResponseSchema>

export const garminSyncResponseSchema = baseResponseSchema
  .extend({
    results: z.array(garminSyncResultSchema).optional().meta({ description: 'Sync results per data type' }),
    status: z
      .enum(['syncing', 'already_syncing'])
      .optional()
      .meta({ description: 'Async sync status — present when sync runs in the background' }),
  })
  .meta({ id: 'GarminSyncResponse' })

export type GarminSyncResponse = z.infer<typeof garminSyncResponseSchema>

export const garminSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Garmin sync states' }),
  })
  .meta({ id: 'GarminSyncStatusResponse' })

export type GarminSyncStatusResponse = z.infer<typeof garminSyncStatusResponseSchema>

export const rescueTimeSyncResponseSchema = baseResponseSchema
  .extend({
    result: rescueTimeSyncResultSchema.optional().meta({ description: 'Sync result' }),
  })
  .meta({ id: 'RescueTimeSyncResponse' })

export type RescueTimeSyncResponse = z.infer<typeof rescueTimeSyncResponseSchema>

export const calendarSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Calendar sync states' }),
  })
  .meta({ id: 'CalendarSyncStatusResponse' })

export type CalendarSyncStatusResponse = z.infer<typeof calendarSyncStatusResponseSchema>

export const calendarSyncResultSchema = z
  .object({
    calendar: z.string().meta({ description: 'Calendar name' }),
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    events_processed: z.number().int().meta({
      description: 'Number of events stored, counting each occurrence of a recurring event',
    }),
    events_removed: z.number().int().meta({
      description:
        'Number of stored events removed because the feed no longer has them or they were cancelled',
    }),
    status: syncResultStatusSchema,
  })
  .meta({ id: 'CalendarSyncResult' })

export type CalendarSyncResult = z.infer<typeof calendarSyncResultSchema>

export const calendarSyncResponseSchema = baseResponseSchema
  .extend({
    results: z.array(calendarSyncResultSchema).optional().meta({ description: 'Sync results per calendar' }),
  })
  .meta({ id: 'CalendarSyncResponse' })

export type CalendarSyncResponse = z.infer<typeof calendarSyncResponseSchema>

export const syncLastFmBodySchema = z
  .object({
    full_resync: z.boolean().optional().meta({
      description: 'If true, fetches all historical data (default 30 days)',
    }),
    start_date: dateOnlySchema.optional().meta({
      description: 'Start date for sync (only used with full_resync)',
    }),
  })
  .meta({ id: 'SyncLastFmBody' })

export type SyncLastFmBody = z.infer<typeof syncLastFmBodySchema>

export const lastFmSyncResultSchema = z
  .object({
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    scrobbles_processed: z.number().int().meta({ description: 'Number of scrobbles processed' }),
    status: syncResultStatusSchema,
  })
  .meta({ id: 'LastFmSyncResult' })

export type LastFmSyncResult = z.infer<typeof lastFmSyncResultSchema>

export const lastFmSyncResponseSchema = baseResponseSchema
  .extend({
    result: lastFmSyncResultSchema.optional().meta({ description: 'Sync result' }),
  })
  .meta({ id: 'LastFmSyncResponse' })

export type LastFmSyncResponse = z.infer<typeof lastFmSyncResponseSchema>

export const lastFmSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z.array(providerSyncStatusSchema).optional().meta({ description: 'Last.fm sync states' }),
  })
  .meta({ id: 'LastFmSyncStatusResponse' })

export type LastFmSyncStatusResponse = z.infer<typeof lastFmSyncStatusResponseSchema>

/**
 * A single ActivityWatch event (from aw-watcher-window or aw-watcher-android).
 */
export const activityWatchEventSchema = z
  .object({
    app: z.string().meta({ description: 'Application name' }),
    browser_segments: z.array(browserSegmentSchema).optional().meta({
      description:
        'Browser details within the foreground event. Omit when unavailable. An empty list clears the stored title and details for this event and keeps them cleared on replay.',
    }),
    duration: z.number().meta({ description: 'Duration in seconds' }),
    timestamp: iso8601DateTimeSchema.meta({ description: 'Event start time (ISO 8601)' }),
    title: z.string().optional().meta({ description: 'Window title' }),
  })
  .refine(
    (event) => {
      let end = 0
      for (const segment of event.browser_segments ?? []) {
        if (segment.offset_sec + 0.000001 < end) return false
        end = segment.offset_sec + segment.duration_sec
        if (end > event.duration + 0.000001) return false
      }
      return true
    },
    { message: 'Browser intervals must be ordered, disjoint and inside the foreground event' },
  )
  .meta({ id: 'ActivityWatchEvent' })

export type ActivityWatchEvent = z.infer<typeof activityWatchEventSchema>

/** Sent by the push agent on each device. */
export const syncActivityWatchBodySchema = z
  .object({
    device_name: z.string().max(100).optional().meta({
      description: 'Hostname or user-configured device name. Defaults to empty string (single-device setup).',
    }),
    events: z.array(activityWatchEventSchema).min(1).meta({ description: 'ActivityWatch events to store' }),
    is_mobile: z.boolean().optional().meta({
      description: 'Whether the events come from a mobile device. Defaults to false.',
    }),
  })
  .meta({ id: 'SyncActivityWatchBody' })

export type SyncActivityWatchBody = z.infer<typeof syncActivityWatchBodySchema>

export const activityWatchSyncResultSchema = z
  .object({
    device_name: z.string().meta({ description: 'Device name used for deduplication' }),
    error: z.string().optional().meta({ description: 'Error message if status is error' }),
    records_stored: z.number().int().meta({
      description:
        'Number of raw productivity rows inserted or extended by this batch. An unchanged replay can return zero.',
    }),
    status: syncResultStatusSchema,
  })
  .meta({ id: 'ActivityWatchSyncResult' })

export type ActivityWatchSyncResult = z.infer<typeof activityWatchSyncResultSchema>

export const activityWatchSyncResponseSchema = baseResponseSchema
  .extend({
    result: activityWatchSyncResultSchema.optional().meta({ description: 'Sync result' }),
  })
  .meta({ id: 'ActivityWatchSyncResponse' })

export type ActivityWatchSyncResponse = z.infer<typeof activityWatchSyncResponseSchema>

export const activityWatchSyncStatusResponseSchema = baseResponseSchema
  .extend({
    states: z
      .array(providerSyncStatusSchema)
      .optional()
      .meta({ description: 'ActivityWatch sync states per device' }),
  })
  .meta({ id: 'ActivityWatchSyncStatusResponse' })

export type ActivityWatchSyncStatusResponse = z.infer<typeof activityWatchSyncStatusResponseSchema>

/** A single media play pushed by an MPRIS logger. Empty strings mean "not reported by the player". */
export const mediaPlayInputSchema = z
  .object({
    album: z.string(),
    artist: z.string(),
    device: z.string().meta({ description: 'Device the play happened on' }),
    ended_at: iso8601DateTimeSchema,
    id: z
      .string()
      .min(1)
      .max(64)
      .meta({ description: 'Stable client-generated play id; re-posting the same id updates the play' }),
    max_position_secs: z.number().min(0).meta({ description: 'Furthest playback position reached' }),
    played_secs: z.number().min(0).meta({ description: 'Seconds actually played' }),
    player: z.string().meta({ description: 'MPRIS player name, e.g. "firefox" or "mpv"' }),
    seek_count: z.number().int().min(0),
    started_at: iso8601DateTimeSchema,
    title: z.string(),
    track_secs: z
      .number()
      .positive()
      .nullable()
      .meta({ description: 'Track length in seconds, null when the player does not publish it' }),
    url: z.string(),
  })
  .meta({ id: 'MediaPlayInput' })

export type MediaPlayInput = z.infer<typeof mediaPlayInputSchema>

export const syncMediaBodySchema = z
  .object({
    device_name: z.string().max(100).optional().meta({ description: 'Name of the pushing device' }),
    plays: z.array(mediaPlayInputSchema).max(1000).meta({ description: 'Media plays to store' }),
  })
  .meta({ id: 'SyncMediaBody', description: 'Batch of media plays pushed by an MPRIS logger' })

export type SyncMediaBody = z.infer<typeof syncMediaBodySchema>

export const mediaSyncResultSchema = z
  .object({
    plays_received: z.number().int().meta({ description: 'Plays in the request' }),
    plays_stored: z.number().int().meta({ description: 'Plays stored after collapsing duplicate ids' }),
  })
  .meta({ id: 'MediaSyncResult' })

export type MediaSyncResult = z.infer<typeof mediaSyncResultSchema>

export const mediaSyncResponseSchema = baseResponseSchema
  .extend({
    result: mediaSyncResultSchema.optional(),
  })
  .meta({ id: 'MediaSyncResponse' })

export type MediaSyncResponse = z.infer<typeof mediaSyncResponseSchema>
