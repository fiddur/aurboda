import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'

import {
  type HomeAssistantSyncResult,
  type ResettableSyncProvider,
  syncSourceToolSchema,
  type WeatherSyncResult,
} from '@aurboda/api-spec'
import { subDays } from 'date-fns'

import type { GarminClient } from '../integrations/garmin/source.ts'
import type { GravlClient } from '../integrations/gravl/client.ts'
import type { ouraClient } from '../integrations/oura/client.ts'
import type { WithingsClient } from '../integrations/withings/client.ts'
import type { ActivityNotifier } from '../services/deduction-queue.ts'
import type { DropboxService } from '../services/dropbox.ts'
import type { NextcloudService } from '../services/nextcloud.ts'
import type { StravaQueue } from '../services/strava-queue.ts'
import type { WahooService } from '../services/wahoo.ts'

import { getOAuthToken } from '../db/index.ts'
import {
  type DetailSyncedCallback,
  type GarminDataType,
  hasGarminConnection,
  syncAllGarminData,
  type TrackWrittenCallback,
} from '../integrations/garmin/sync.ts'
import { syncGravlWorkouts } from '../integrations/gravl/sync.ts'
import { syncAllCalendars } from '../integrations/ical/sync.ts'
import { DEFAULT_SYNC_HISTORY_DAYS, syncLastFmData } from '../integrations/lastfm/sync.ts'
import { defaultWeatherSyncDeps, syncWeather as syncWeatherData } from '../integrations/open-meteo/sync.ts'
import { syncAllOuraData } from '../integrations/oura/sync.ts'
import { syncRescueTimeData } from '../integrations/rescuetime/sync.ts'
import { syncStrava } from '../integrations/strava/sync.ts'
import { getCentralDb } from '../services/central-db.ts'
import { getSettings } from '../services/settings.ts'
import { syncWithingsForUser } from '../services/withings-sync.ts'
import { errorResponse, jsonResponse, type McpServer, untakenParameters } from './helpers.ts'
import { answerFromNextcloud } from './nextcloud-tools.ts'
import { toolErrorMessage } from './tool-errors.ts'

interface SyncOptions {
  fullResync?: boolean
  startDate?: Date
}

export interface SyncSourceDeps {
  dropbox?: Pick<DropboxService, 'startSync'>
  garmin?: GarminClient
  gravl?: GravlClient
  nextcloud?: Pick<NextcloudService, 'startSync'>
  notifier?: ActivityNotifier
  onDetailSynced?: DetailSyncedCallback
  onTrackWritten?: TrackWrittenCallback
  oura?: ReturnType<typeof ouraClient>
  stravaQueue?: StravaQueue
  syncHomeAssistant?: (user: string, options?: SyncOptions) => Promise<HomeAssistantSyncResult>
  syncWeather?: (user: string, options?: SyncOptions) => Promise<WeatherSyncResult>
  wahoo?: Pick<WahooService, 'startSync'>
  withings?: WithingsClient
}

type SyncParameter = 'full_resync' | 'start_date'

interface SourceSync {
  takes: readonly SyncParameter[]
  run: (user: string, deps: SyncSourceDeps, options: SyncOptions) => Promise<CallToolResult>
}

const WINDOW: readonly SyncParameter[] = ['full_resync', 'start_date']

const failure = (provider: ResettableSyncProvider, error: unknown): string =>
  toolErrorMessage(`sync_source ${provider}`, error)

const orFailure = async (
  provider: ResettableSyncProvider,
  sync: () => Promise<CallToolResult>,
): Promise<CallToolResult> => {
  try {
    return await sync()
  } catch (error) {
    return jsonResponse({ error: failure(provider, error), success: false })
  }
}

interface DataTypeResult {
  data_type: string
  error?: string
  records_processed: number
  status: string
}

const perDataType = (results: DataTypeResult[]) =>
  jsonResponse({
    results: results.map(({ data_type, error, records_processed, status }) => ({
      data_type,
      error,
      records_processed,
      status,
    })),
    success: true,
  })

const resultAnswer = (result: { status: string }) =>
  jsonResponse({ result, success: result.status === 'success' })

const startedAnswer = async (start: Promise<string>) => jsonResponse({ status: await start, success: true })

const syncWeatherByDefault = (user: string, options?: SyncOptions) =>
  syncWeatherData(user, defaultWeatherSyncDeps(), options)

const sources: Record<ResettableSyncProvider, SourceSync> = {
  calendar: {
    run: async (user) => {
      const { calendars } = await getSettings(user)
      if (!calendars || calendars.length === 0) {
        return errorResponse('No calendars configured in user settings. Add calendars in Settings first.')
      }
      return orFailure('calendar', async () => {
        const results = await syncAllCalendars(user, calendars)
        return jsonResponse({
          results: results.map(({ calendar, error, events_processed, events_removed, status }) => ({
            calendar,
            error,
            events_processed,
            events_removed,
            status,
          })),
          success: true,
        })
      })
    },
    takes: ['full_resync'],
  },

  dropbox: {
    run: async (user, { dropbox }) =>
      dropbox
        ? startedAnswer(dropbox.startSync(user))
        : errorResponse('Dropbox integration is not available on this server.'),
    takes: [],
  },

  garmin: {
    run: async (user, { garmin, onDetailSynced, onTrackWritten }, options) => {
      if (!garmin) return errorResponse('Garmin integration is not available.')
      if (!(await hasGarminConnection(user))) {
        return errorResponse('Garmin is not connected. Please connect Garmin in Settings first.')
      }
      return orFailure('garmin', async () => {
        const settings = await getSettings(user)
        const disabledTypes = settings.garmin_disabled_data_types as GarminDataType[]
        return perDataType(
          await syncAllGarminData(user, garmin, {
            ...options,
            disabledTypes,
            onDetailSynced,
            onTrackWritten,
          }),
        )
      })
    },
    takes: WINDOW,
  },

  gravl: {
    run: async (user, { gravl }, options) => {
      if (!gravl) return errorResponse('Gravl integration is not available on this server.')
      if ((await gravl.connectionKind(user)) === null) {
        return errorResponse(
          'Gravl is not connected. Connect via OAuth or add a personal token in settings first.',
        )
      }
      return orFailure('gravl', async () => resultAnswer(await syncGravlWorkouts(user, gravl, options)))
    },
    takes: WINDOW,
  },

  home_assistant: {
    run: async (user, { syncHomeAssistant }, options) =>
      syncHomeAssistant
        ? resultAnswer(await syncHomeAssistant(user, options))
        : errorResponse('Home Assistant integration is not available on this server.'),
    takes: WINDOW,
  },

  lastfm: {
    run: async (user, { notifier }, options) => {
      const apiKey = await getCentralDb().getLastFmApiKey()
      if (!apiKey) return errorResponse('Last.fm API key is not configured on this server.')
      const { lastfm_username } = await getSettings(user)
      if (!lastfm_username) return errorResponse('Last.fm username is not configured in user settings.')

      return orFailure('lastfm', async () => {
        const { error, scrobbles_processed, status } = await syncLastFmData(
          user,
          apiKey,
          lastfm_username,
          options,
        )
        // The deduction rules on scrobbles, over the synced window, as POST /sync/lastfm does.
        if (status === 'success' && scrobbles_processed > 0) {
          const now = new Date()
          notifier?.(user, '*', options.startDate ?? subDays(now, DEFAULT_SYNC_HISTORY_DAYS), now)
        }
        return jsonResponse({ error, scrobbles_processed, status, success: status === 'success' })
      })
    },
    takes: WINDOW,
  },

  nextcloud: {
    run: (user, { nextcloud }) =>
      answerFromNextcloud(nextcloud, async (service) => ({
        status: await service.startSync(user),
        success: true,
      })),
    takes: [],
  },

  oura: {
    run: async (user, { oura }, options) =>
      oura
        ? orFailure('oura', async () => perDataType(await syncAllOuraData(user, oura, options)))
        : errorResponse('Oura integration is not configured on this server.'),
    takes: WINDOW,
  },

  rescuetime: {
    run: async (user, _deps, options) => {
      const { rescue_time_key } = await getSettings(user)
      if (!rescue_time_key) return errorResponse('RescueTime API key is not configured in user settings.')
      return orFailure('rescuetime', async () => {
        const { error, records_processed, status } = await syncRescueTimeData(user, rescue_time_key, options)
        return jsonResponse({ error, records_processed, status, success: status === 'success' })
      })
    },
    takes: WINDOW,
  },

  strava: {
    run: async (user, { stravaQueue }, { fullResync }) => {
      if (!stravaQueue) return errorResponse('Strava integration is not configured on this server.')
      if (!(await getOAuthToken(user, 'strava'))?.access_token) {
        return errorResponse('Strava is not connected. Please connect Strava in Settings first.')
      }
      return orFailure('strava', async () =>
        jsonResponse({ result: await syncStrava(user, stravaQueue, { fullResync }), success: true }),
      )
    },
    takes: ['full_resync'],
  },

  wahoo: {
    run: async (user, { wahoo }) =>
      wahoo
        ? startedAnswer(wahoo.startSync(user))
        : errorResponse('Wahoo integration is not available on this server.'),
    takes: [],
  },

  weather: {
    run: async (user, { syncWeather = syncWeatherByDefault }, options) =>
      resultAnswer(await syncWeather(user, options)),
    takes: WINDOW,
  },

  withings: {
    run: async (user, { notifier, withings }, options) => {
      if (!withings) return errorResponse('Withings integration is not available on this server.')
      return orFailure('withings', async () => {
        const result = await syncWithingsForUser(user, withings, options, notifier)
        return result
          ? resultAnswer(result)
          : errorResponse('Withings is not connected. Connect it on its data source page first.')
      })
    },
    takes: WINDOW,
  },
}

const START_OVER = 'To start over, call reset_sync_state for it and sync again.'

/** What to do instead, for each source that does not take every parameter. A reset does not start all of them over. */
const INSTEAD: Partial<Record<ResettableSyncProvider, string>> = {
  calendar: 'It always reads the whole calendar.',
  dropbox: START_OVER,
  nextcloud: START_OVER,
  strava: 'To read everything again, use full_resync.',
  wahoo: 'It always reads what is not imported yet, from the whole history.',
}

const DESCRIPTION = `Sync data now from Oura, Garmin, Strava, Gravl, RescueTime, Last.fm, Withings, Wahoo, Dropbox, Nextcloud, Home Assistant, calendars or the weather service.
The same as the POST /sync/ route of the source. A sync continues from the last one. A first sync, and a \`full_resync\`, reaches back as far as given below, or to \`start_date\`; a later sync without \`full_resync\` does not use \`start_date\`, except for weather. A parameter that the provider does not take is an error.
strava, dropbox, wahoo and nextcloud run in the background: the answer is syncing or already_syncing (or queued, or not_connected), and get_sync_status with the same provider follows them. The others answer when they are done.
- oura: daily activity (steps, activity score), cardiovascular age, readiness, resilience, sleep scores, SpO2, stress, meditation sessions, sleep periods, tags, workouts and heart rate through the day. Each data type reads its whole history once (also once after an upgrade that changes what is stored); after that \`full_resync\` reads 90 days.
- garmin: daily summary, heart rate, HRV, sleep, stress, body battery, activities, SpO2, respiration, training readiness and intensity minutes, through the Garmin Connect login, a Personal API key, or both. Only the key serves weight and body composition, hydration, fitness age, heart rate zones, nutrition (as meals) and menstrual cycle. Only the login serves stress, training readiness, the sleep stage timeline and per-activity detail (per-second metrics, GPS). Reaches back 90 days. The background sync leaves to Connect with Garmin the data types it delivers; this fetches everything the login or key serves.
- strava: activities with detailed metrics (heart rate, cadence, power) and GPS routes, through a rate limited queue. A first sync or \`full_resync\` reads them all. No \`start_date\`.
- gravl: strength workouts from gravl.ai, with exercises and weight, reps and RPE per set. Enriches the matching Health Connect session when there is one, otherwise creates a strength_training activity. Reaches back 90 days. Needs a Gravl connection or a personal token in user settings.
- rescuetime: application and website use with productivity scores. Reaches back 30 days. Needs an API key in user settings.
- calendar: the events of the calendar ICS URLs in user settings, stored as tags for correlation analysis. A recurring event becomes one event per occurrence, and events that were cancelled or are gone from the calendar are removed. Always reads the whole calendar, so \`full_resync\` changes nothing. No \`start_date\`.
- lastfm: scrobbles, then the deduction rules on them. Reaches back 30 days. Needs lastfm_username in user settings.
- withings: weight and body composition, blood pressure, heart rate, SpO2, temperature and VO2 max. Continues from what Withings created or changed since a day before the last sync. Reaches back 365 days, and the background sync then walks the older history a year at a time. Measurements already in Aurboda, or deleted here, are left as they are. Needs a Withings connection.
- home_assistant: the phone's positions from the history of the configured device_tracker.* or person.* entity, as locations; the zone a state names becomes the region and a place visit. Reaches back 10 days, or to \`start_date\`, at most 366 days. Points inside an activity with its own GPS track are soft-deleted. Needs home_assistant_url, home_assistant_token and home_assistant_entity_id in user settings.
- weather: the hourly weather (WMO code, temperature, precipitation, wind speed) from Open-Meteo for where you were, sending only coordinates rounded to 0.1° (about 11 km). Each hour gets the last location fix at or before its middle, carried forward up to 7 days. Reaches back 90 days; later syncs continue from 48 hours before the last one. \`start_date\` fetches from that date instead (any date; on a first sync from the earlier of it and 90 days ago), at most 366 days per call: a capped run answers window_end, call again with \`start_date\` from there. At most 20 rounded locations per run: the scheduler continues a first sync by itself, and a \`start_date\` fetch that answers cells_deferred is finished by calling again. Needs weather_enabled in user settings.
- dropbox: the activity files (FIT, GPX, TCX, gzipped or not) that are new in the folder chosen with set_import_folder, on the first sync every file in it, through an archive import of the source activity_files that shows in the import history. Neither parameter.
- wahoo: the workouts not imported yet, on the first sync the whole history, each workout's FIT file through the same kind of archive import. A workout without a file yet is tried again for three days. A pass stops early when Wahoo's rate limit runs low, and the next one goes on. Neither parameter.
- nextcloud: the calendars chosen with set_nextcloud_calendars that changed since the last sync, each at least once a day, the contacts that people are linked to, and the new and changed activity files in the folder chosen with set_import_folder. Neither parameter.`

export const registerSyncSourceTool = (server: McpServer, user: string, deps: SyncSourceDeps) => {
  server.tool(
    'sync_source',
    DESCRIPTION,
    { ...syncSourceToolSchema.shape },
    async ({ full_resync, provider, start_date }) => {
      const { run, takes } = sources[provider]
      const given = { full_resync: full_resync || undefined, start_date }
      const untaken = untakenParameters(`provider "${provider}"`, given, takes)
      if (untaken) return errorResponse(`${untaken} ${INSTEAD[provider]}`)
      try {
        return await run(user, deps, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })
      } catch (error) {
        return errorResponse(failure(provider, error))
      }
    },
  )
}
