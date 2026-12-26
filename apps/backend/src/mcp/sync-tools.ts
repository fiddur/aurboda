import {
  outboundSyncAckItemSchema,
  outboundSyncHistoryQuerySchema,
  reprocessGarminPushesBodySchema,
  setDropboxFolderBodySchema,
  syncCalendarsBodySchema,
  syncGarminBodySchema,
  syncGravlBodySchema,
  syncHomeAssistantBodySchema,
  type HomeAssistantSyncResult,
  syncLastFmBodySchema,
  syncOuraBodySchema,
  syncProviderSchema,
  syncRescueTimeBodySchema,
  syncStravaBodySchema,
  syncWeatherBodySchema,
  syncWithingsBodySchema,
  tzSchema,
  type WeatherSyncResult,
} from '@aurboda/api-spec'
import { subDays } from 'date-fns'
import { z } from 'zod'

import type { GarminClient } from '../integrations/garmin/source.ts'
import type { GravlClient } from '../integrations/gravl/client.ts'
import type { HomeAssistantClient } from '../integrations/home-assistant/client.ts'
import type { ouraClient } from '../integrations/oura/client.ts'
import type { WithingsClient } from '../integrations/withings/client.ts'
import type { ActivityNotifier } from '../services/deduction-queue.ts'
import type { DropboxService } from '../services/dropbox.ts'
import type { StravaQueue } from '../services/strava-queue.ts'
import type { WahooService } from '../services/wahoo.ts'

import {
  ackOutboundSync,
  getOAuthToken,
  getOutboundSyncHistory,
  getPendingOutboundSync,
  requeueOutboundSync,
} from '../db/index.ts'
import {
  type DetailSyncedCallback,
  type TrackWrittenCallback,
  type GarminDataType,
  garminDetailResync,
  hasGarminConnection,
  syncAllGarminData,
} from '../integrations/garmin/sync.ts'
import { syncGravlWorkouts } from '../integrations/gravl/sync.ts'
import { syncAllCalendars } from '../integrations/ical/sync.ts'
import { DEFAULT_SYNC_HISTORY_DAYS, syncLastFmData } from '../integrations/lastfm/sync.ts'
import { defaultWeatherSyncDeps, syncWeather as syncWeatherData } from '../integrations/open-meteo/sync.ts'
import { syncAllOuraData } from '../integrations/oura/sync.ts'
import { syncRescueTimeData } from '../integrations/rescuetime/sync.ts'
import { syncStrava } from '../integrations/strava/sync.ts'
import { getCentralDb } from '../services/central-db.ts'
import { resyncDetailAnswer, resyncGarminActivityDetail } from '../services/garmin-resync-detail.ts'
import { listHomeAssistantEntities } from '../services/home-assistant.ts'
import { getSettings } from '../services/settings.ts'
import { resetProviderSyncState, resettableSyncProviders } from '../services/sync-reset.ts'
import { getSyncStatus } from '../services/sync-status.ts'
import { syncWithingsForUser } from '../services/withings-sync.ts'
import { errorResponse, jsonResponse, type McpServer, tzJsonResponse } from './helpers.ts'
import { formatInTz } from './tz-utils.ts'

type OuraClient = ReturnType<typeof ouraClient>

export interface SyncToolDeps {
  oura?: OuraClient
  garmin?: GarminClient
  stravaQueue?: StravaQueue
  notifier?: ActivityNotifier
  gravl?: GravlClient
  withings?: WithingsClient
  onDetailSynced?: DetailSyncedCallback
  onTrackWritten?: TrackWrittenCallback
  syncHomeAssistant?: (
    user: string,
    options?: { fullResync?: boolean; startDate?: Date },
  ) => Promise<HomeAssistantSyncResult>
  homeAssistant?: HomeAssistantClient
  reprocessGarminPushes?: (user: string, since?: Date) => Promise<number>
  syncWeather?: (
    user: string,
    options?: { fullResync?: boolean; startDate?: Date },
  ) => Promise<WeatherSyncResult>
  dropbox?: Pick<DropboxService, 'getFolder' | 'setFolder' | 'startSync'>
  wahoo?: Pick<WahooService, 'startSync'>
}

const defaultSyncWeather = (user: string, options?: { fullResync?: boolean; startDate?: Date }) =>
  syncWeatherData(user, defaultWeatherSyncDeps(), options)

export const registerSyncTools = (
  server: McpServer,
  user: string,
  {
    oura,
    garmin,
    stravaQueue,
    notifier,
    gravl,
    withings,
    onDetailSynced,
    onTrackWritten,
    syncHomeAssistant,
    homeAssistant,
    reprocessGarminPushes,
    syncWeather = defaultSyncWeather,
    dropbox,
    wahoo,
  }: SyncToolDeps = {},
) => {
  server.tool(
    'sync_oura',
    'Sync data from Oura Ring API. Fetches daily activity (steps, activity score), cardiovascular age, readiness, resilience, sleep scores, SpO2, stress, meditation sessions, sleep periods, tags, workouts and heart rate through the day. Each data type reads its whole history once (also once after an upgrade that changes what is stored); after that it syncs incrementally.',
    { ...syncOuraBodySchema.shape },
    async ({ full_resync, start_date }) => {
      if (!oura) {
        return errorResponse('Oura integration is not configured on this server.')
      }

      try {
        const results = await syncAllOuraData(user, oura, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })

        const summary = results.map((r) => ({
          data_type: r.data_type,
          error: r.error,
          records_processed: r.records_processed,
          status: r.status,
        }))

        return jsonResponse({ results: summary, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'sync_garmin',
    'Sync data from Garmin, through the Garmin Connect login, a Personal API key, or both. Fetches daily summary, heart rate, HRV, sleep, stress, body battery, activities, SpO2, respiration, training readiness, and intensity minutes; a Personal API key also brings weight and body composition, hydration, fitness age, heart rate zones, nutrition (as meals) and menstrual cycle, which only the key serves. Stress, training readiness, the sleep stage timeline and per-activity detail (per-second metrics, GPS) need the Garmin Connect login; with only a Personal API key, stress and training readiness are skipped. The background sync leaves to Connect with Garmin the data types it delivers, while this tool fetches everything the login or key serves.',
    { ...syncGarminBodySchema.shape },
    async ({ full_resync, start_date }) => {
      if (!garmin) {
        return errorResponse('Garmin integration is not available.')
      }

      if (!(await hasGarminConnection(user))) {
        return errorResponse('Garmin is not connected. Please connect Garmin in Settings first.')
      }

      try {
        const settings = await getSettings(user)
        const results = await syncAllGarminData(user, garmin, {
          disabledTypes: settings.garmin_disabled_data_types as GarminDataType[],
          fullResync: full_resync,
          onDetailSynced,
          onTrackWritten,
          startDate: start_date ? new Date(start_date) : undefined,
        })

        const summary = results.map((r) => ({
          data_type: r.data_type,
          error: r.error,
          records_processed: r.records_processed,
          status: r.status,
        }))

        return jsonResponse({ results: summary, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'resync_garmin_activity_detail',
    "Fetch one activity's Garmin detail (per-second metrics, GPS track) again, through the Garmin Connect login or a Personal API key that Garmin accepts; Connect with Garmin only receives what Garmin sends, so it cannot. The activity, or a source merged with it, must carry a Garmin activity id. Answers the number of points synced, or why it could not: not connected that way, no activity file at Garmin, no Garmin id, not found, or Garmin refused.",
    { id: z.string().describe('Activity ID (a "merged:" prefix is accepted and stripped)') },
    async ({ id }) => {
      const outcome = await resyncGarminActivityDetail(
        user,
        id.replace(/^merged:/, ''),
        garmin && garminDetailResync(garmin, { onDetailSynced, onTrackWritten }),
      )
      const { body } = resyncDetailAnswer(outcome)
      return body.success ? jsonResponse(body) : errorResponse(body.error ?? 'Re-sync failed')
    },
  )

  server.tool(
    'reprocess_garmin_pushes',
    'Process the stored Connect with Garmin pushes again, the same way a fresh push is processed: every record Garmin pushed since the given time (default 7 days ago, at most 90 days back) is queued and read as it is stored now. Use it after processing failed or changed. Answers how many records were queued.',
    { ...reprocessGarminPushesBodySchema.shape },
    async ({ since }) => {
      if (!reprocessGarminPushes) return errorResponse('Garmin push processing is not available.')
      try {
        const queued = await reprocessGarminPushes(user, since ? new Date(since) : undefined)
        return jsonResponse({ queued, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'sync_rescuetime',
    'Sync productivity data from RescueTime API. Fetches application and website usage with productivity scores.',
    { ...syncRescueTimeBodySchema.shape },
    async ({ full_resync, start_date }) => {
      const settings = await getSettings(user)
      if (!settings.rescue_time_key) {
        return errorResponse('RescueTime API key is not configured in user settings.')
      }

      try {
        const result = await syncRescueTimeData(user, settings.rescue_time_key, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })

        return jsonResponse({
          error: result.error,
          records_processed: result.records_processed,
          status: result.status,
          success: result.status === 'success',
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'sync_calendars',
    'Sync events from configured calendar ICS URLs. Fetches ICS data and stores events as tags for correlation analysis. A recurring event is expanded into one event per occurrence, and events that were cancelled or are gone from the calendar are removed.',
    { ...syncCalendarsBodySchema.shape },
    async () => {
      const settings = await getSettings(user)
      if (!settings.calendars || settings.calendars.length === 0) {
        return errorResponse('No calendars configured in user settings. Add calendars in Settings first.')
      }

      try {
        const results = await syncAllCalendars(user, settings.calendars)

        const summary = results.map((r) => ({
          calendar: r.calendar,
          error: r.error,
          events_processed: r.events_processed,
          events_removed: r.events_removed,
          status: r.status,
        }))

        return jsonResponse({ results: summary, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'sync_lastfm',
    'Sync scrobbles from Last.fm. Fetches recent tracks and applies auto-tagging rules.',
    { ...syncLastFmBodySchema.shape },
    async ({ full_resync, start_date }) => {
      const lastFmApiKey = await getCentralDb().getLastFmApiKey()
      if (!lastFmApiKey) {
        return errorResponse('Last.fm API key is not configured on this server.')
      }

      const settings = await getSettings(user)
      if (!settings.lastfm_username) {
        return errorResponse('Last.fm username is not configured in user settings.')
      }

      try {
        const result = await syncLastFmData(user, lastFmApiKey, settings.lastfm_username, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })

        // Trigger deduction rules (e.g. scrobble-based auto-tagging) over the
        // synced window, like the REST /sync/lastfm route does — but only when
        // the sync actually ingested new scrobbles.
        if (result.status === 'success' && result.scrobbles_processed > 0) {
          const now = new Date()
          notifier?.(
            user,
            '*',
            start_date ? new Date(start_date) : subDays(now, DEFAULT_SYNC_HISTORY_DAYS),
            now,
          )
        }

        return jsonResponse({
          error: result.error,
          scrobbles_processed: result.scrobbles_processed,
          status: result.status,
          success: result.status === 'success',
        })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'sync_strava',
    'Sync activities from Strava. Fetches activity list, detailed metrics (HR, cadence, power), and GPS routes. Uses a queue with rate limiting (fire-and-forget).',
    { ...syncStravaBodySchema.shape },
    async ({ full_resync }) => {
      if (!stravaQueue) {
        return errorResponse('Strava integration is not configured on this server.')
      }

      const stravaToken = await getOAuthToken(user, 'strava')
      if (!stravaToken || !stravaToken.access_token) {
        return errorResponse('Strava is not connected. Please connect Strava in Settings first.')
      }

      try {
        const result = await syncStrava(user, stravaQueue, { fullResync: full_resync })
        return jsonResponse({ result, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'sync_gravl',
    'Sync strength workouts from Gravl (gravl.ai): exercises and per-set weight/reps/RPE. Enriches the matching Health Connect session when one exists, otherwise creates a strength_training activity. Needs a Gravl OAuth connection or a personal token in user settings.',
    { ...syncGravlBodySchema.shape },
    async ({ full_resync, start_date }) => {
      if (!gravl) {
        return errorResponse('Gravl integration is not available on this server.')
      }
      if ((await gravl.connectionKind(user)) === null) {
        return errorResponse(
          'Gravl is not connected. Connect via OAuth or add a personal token in settings first.',
        )
      }

      try {
        const result = await syncGravlWorkouts(user, gravl, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })
        return jsonResponse({ result, success: result.status === 'success' })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'sync_withings',
    'Sync body measurements from Withings: weight and body composition, blood pressure, heart rate, SpO2, temperature and VO2 max. Without full_resync it reads what Withings created or changed since a day before the last sync; a first sync or full_resync reads the last 365 days (or from start_date), and the background sync then walks the older history a year at a time. Measurements already in Aurboda, or deleted here, are left as they are. Needs a Withings OAuth connection.',
    { ...syncWithingsBodySchema.shape },
    async ({ full_resync, start_date }) => {
      if (!withings) return errorResponse('Withings integration is not available on this server.')
      try {
        const result = await syncWithingsForUser(
          user,
          withings,
          { fullResync: full_resync, startDate: start_date ? new Date(start_date) : undefined },
          notifier,
        )
        if (!result) {
          return errorResponse('Withings is not connected. Connect it on its data source page first.')
        }
        return jsonResponse({ result, success: result.status === 'success' })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'subscribe_withings_push',
    'Ask Withings again to notify this server of new measurements (weight and body composition, temperature, blood pressure and heart rate, profile changes), the same as POST /auth/withings/subscribe. Withings checks the notify URL first, so this fails while it cannot reach the server; the answer carries the push status and the reason of a refusal.',
    {},
    async () => {
      if (!withings) return errorResponse('Withings integration is not available on this server.')
      if (!(await withings.isConnected(user))) {
        return errorResponse('Withings is not connected. Connect it on its data source page first.')
      }
      return jsonResponse({ push: await withings.subscribePush(user), success: true })
    },
  )

  server.tool(
    'sync_home_assistant',
    "Pull the phone's positions from Home Assistant's history API (the configured device_tracker.* or person.* entity) into locations with source home_assistant; the zone a state names becomes the location's region and a place visit. The first sync or a full_resync covers the last 10 days (or from start_date), later syncs continue from the last one. Points inside an activity with its own GPS track are soft-deleted. Needs home_assistant_url, home_assistant_token and home_assistant_entity_id in user settings.",
    { ...syncHomeAssistantBodySchema.shape },
    async ({ full_resync, start_date }) => {
      if (!syncHomeAssistant) {
        return errorResponse('Home Assistant integration is not available on this server.')
      }
      const result = await syncHomeAssistant(user, {
        fullResync: full_resync,
        startDate: start_date ? new Date(start_date) : undefined,
      })
      return jsonResponse({ result, success: result.status === 'success' })
    },
  )

  server.tool(
    'list_home_assistant_entities',
    'List the person.* and device_tracker.* entities with coordinates on the configured Home Assistant server, person.* first, to choose home_assistant_entity_id. Needs home_assistant_url and home_assistant_token in user settings; doubles as a connection test.',
    {},
    async () => {
      if (!homeAssistant) {
        return errorResponse('Home Assistant integration is not available on this server.')
      }
      const result = await listHomeAssistantEntities(user, { client: homeAssistant, getSettings })
      return result.ok
        ? jsonResponse({ data: result.entities, success: true })
        : jsonResponse({ error: result.error, success: false })
    },
  )

  server.tool(
    'sync_weather',
    'Fetch the hourly weather (WMO code, temperature, precipitation, wind speed) from Open-Meteo for where you were, sending only coordinates rounded to 0.1° (about 11 km). Each hour gets the last location fix at or before its middle, carried forward up to 7 days. The first sync or a full_resync covers the last 90 days; later syncs continue from 48 hours before the last one; start_date fetches from that date instead (any date; on a first sync from the earlier of start_date and 90 days ago), at most 366 days per call: a capped run reports window_end, call again with start_date from there. At most 20 rounded locations per run: the scheduler continues a first sync by itself, a start_date fetch that reports cells_deferred is finished by calling again. Needs weather_enabled in user settings.',
    { ...syncWeatherBodySchema.shape },
    async ({ full_resync, start_date }) => {
      const result = await syncWeather(user, {
        fullResync: full_resync,
        startDate: start_date ? new Date(start_date) : undefined,
      })
      return jsonResponse({ result, success: result.status === 'success' })
    },
  )

  server.tool(
    'sync_dropbox',
    'Import the activity files (FIT, GPX, TCX, gzipped or not) new in the chosen Dropbox folder since the last sync, on the first sync every file in it, through an archive import of the source activity_files that shows in the import history. Runs in the background: answers syncing, already_syncing or not_connected; follow it with get_sync_status (provider dropbox). The same as POST /sync/dropbox.',
    {},
    async () => {
      if (!dropbox) return errorResponse('Dropbox integration is not available on this server.')
      return jsonResponse({ status: await dropbox.startSync(user), success: true })
    },
  )

  server.tool(
    'get_dropbox_folder',
    'The Dropbox folder whose activity files are imported (default /Apps/WahooFitness, where the Wahoo app saves rides), whether Dropbox is connected, and the account email. The same as GET /dropbox/folder.',
    {},
    async () => {
      if (!dropbox) return errorResponse('Dropbox integration is not available on this server.')
      return jsonResponse(await dropbox.getFolder(user))
    },
  )

  server.tool(
    'set_dropbox_folder',
    'Choose the Dropbox folder whose activity files are imported, with its subfolders; `/` for the whole Dropbox. A new folder is listed from the start at the next sync; files already imported are not imported twice. The same as PUT /dropbox/folder.',
    { ...setDropboxFolderBodySchema.shape },
    async ({ folder_path }) => {
      if (!dropbox) return errorResponse('Dropbox integration is not available on this server.')
      return jsonResponse(await dropbox.setFolder(user, folder_path))
    },
  )

  server.tool(
    'sync_wahoo',
    "Import the Wahoo workouts not imported yet, on the first sync the whole history: each workout's FIT file goes through an archive import of the source activity_files that shows in the import history. A workout Wahoo has no file for yet is tried again for three days. The pass stops early when Wahoo's rate limit runs low and the next one goes on. Runs in the background: answers syncing, already_syncing or not_connected; follow it with get_sync_status (provider wahoo). The same as POST /sync/wahoo.",
    {},
    async () => {
      if (!wahoo) return errorResponse('Wahoo integration is not available on this server.')
      return jsonResponse({ status: await wahoo.startSync(user), success: true })
    },
  )

  server.tool(
    'get_sync_status',
    'Get the current sync status for Oura, Garmin, Strava, RescueTime, Calendar, Last.fm, ActivityWatch, Gravl, Home Assistant, weather, Dropbox, Withings, Wahoo and Nextcloud data sources. Shows last sync time, status, and any errors. For Strava, also includes queue counts (pending and active jobs). For Wahoo, `wahoo_history` tells whether the whole workout history has been listed and which page the next sync goes on from.',
    {
      provider: syncProviderSchema.optional().describe('Which provider to check. Defaults to "all".'),
      tz: tzSchema,
    },
    async ({ provider = 'all', tz }) => {
      try {
        const status = await getSyncStatus(user, provider, stravaQueue)
        return tzJsonResponse({ ...status, success: true }, tz)
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'reset_sync_state',
    'Reset sync state for a provider, the same as DELETE /sync/<provider>/state. Use this to recover from stuck "syncing" states or to force a full re-sync. Strava, Gravl and Withings are set idle with their error cleared and keep the last sync time, so the next sync continues from it; every other provider forgets status, error and last sync time, so the next sync is a first sync (Dropbox also lists its whole folder again; Nextcloud reads every chosen calendar and every address book with linked contacts again, and lists its whole folder of activity files again; Wahoo keeps which workouts it imported).',
    {
      data_type: z
        .string()
        .min(1)
        .max(64)
        .optional()
        .describe(
          'Specific data type to reset (e.g. "activities", or a calendar\'s name). If omitted, resets all data types for the provider; Gravl, Home Assistant, weather and Withings have only one.',
        ),
      provider: z.enum(resettableSyncProviders).describe('Which provider to reset sync state for'),
    },
    async ({ data_type, provider }) => {
      try {
        await resetProviderSyncState(user, provider, data_type)
        return jsonResponse({ data_type: data_type ?? 'all', provider, reset: true, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'get_outbound_sync',
    'Get pending outbound sync entries that need to be written to Health Connect. Returns changes (inserts, updates, deletes) queued for the Android app to apply.',
    {
      limit: z.number().int().min(1).max(500).optional().describe('Max entries to return (default 100)'),
      tz: tzSchema,
    },
    async ({ limit, tz }) => {
      try {
        const { entries, total_pending } = await getPendingOutboundSync(user, limit)
        return tzJsonResponse(
          {
            count: entries.length,
            data: entries.map((e) => ({
              ...e,
              created_at: formatInTz(e.created_at, tz),
              synced_at: e.synced_at ? formatInTz(e.synced_at, tz) : undefined,
            })),
            success: true,
            total_pending,
          },
          tz,
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'ack_outbound_sync',
    'Acknowledge that outbound sync entries were successfully written to Health Connect. Pass the entry ID and optionally the Health Connect record ID assigned after writing.',
    {
      entries: z
        .array(z.object({ ...outboundSyncAckItemSchema.shape }))
        .min(1)
        .describe('Entries to acknowledge'),
    },
    async ({ entries }) => {
      try {
        let acknowledged = 0
        for (const entry of entries) {
          const ok = await ackOutboundSync(user, entry.id, entry.hc_record_id)
          if (ok) acknowledged++
        }
        return jsonResponse({ acknowledged, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'requeue_outbound_sync',
    'Re-queue a failed or synced outbound sync entry for retry to Health Connect.',
    {
      id: z.string().uuid().describe('The outbound sync queue entry ID to re-queue'),
    },
    async ({ id }) => {
      try {
        const requeued = await requeueOutboundSync(user, id)
        return jsonResponse({ requeued, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )

  server.tool(
    'get_outbound_sync_history',
    'Get outbound sync history including completed and failed entries. Shows fail_count and fail_reason for debugging sync issues.',
    { ...outboundSyncHistoryQuerySchema.shape, tz: tzSchema },
    async ({ limit, tz }) => {
      try {
        const entries = await getOutboundSyncHistory(user, limit)
        return tzJsonResponse(
          {
            count: entries.length,
            data: entries.map((e) => ({
              ...e,
              created_at: formatInTz(e.created_at, tz),
              synced_at: e.synced_at ? formatInTz(e.synced_at, tz) : undefined,
            })),
            success: true,
          },
          tz,
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        return jsonResponse({ error: message, success: false })
      }
    },
  )
}
