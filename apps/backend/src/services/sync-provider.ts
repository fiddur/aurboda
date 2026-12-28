import type { HomeAssistantSyncResult, WeatherSyncResult } from '@aurboda/api-spec'

import { isBefore, subDays, subMinutes } from 'date-fns'

import type { CalendarConfig, SyncIntervals, SyncState } from '../db/types.ts'
import type { GarminClient } from '../integrations/garmin/source.ts'
import type { GravlClient } from '../integrations/gravl/client.ts'
import type { ouraClient } from '../integrations/oura/client.ts'
import type { WithingsClient } from '../integrations/withings/client.ts'
import type { ActivityNotifier } from './deduction-queue.ts'
import type { DropboxService } from './dropbox.ts'
import type { NextcloudService } from './nextcloud.ts'
import type { SyncProvider } from './queries/index.ts'
import type { WahooService } from './wahoo.ts'

import { getAllSyncStates, getOAuthToken, getSyncState } from '../db/index.ts'
import { DROPBOX_DATA_TYPE } from '../integrations/dropbox/sync.ts'
import {
  type DetailSyncedCallback,
  type TrackWrittenCallback,
  type GarminDataType,
  hasGarminConnection,
  isRateLimited as isGarminRateLimited,
  syncGarminDataTypeAutomatically,
} from '../integrations/garmin/sync.ts'
import {
  DEFAULT_SYNC_HISTORY_DAYS as GRAVL_HISTORY_DAYS,
  isRateLimited as isGravlRateLimited,
  syncGravlWorkouts,
} from '../integrations/gravl/sync.ts'
import {
  HOME_ASSISTANT_DATA_TYPE,
  HOME_ASSISTANT_DEFAULT_INTERVAL_MINUTES,
  HOME_ASSISTANT_PROVIDER,
  homeAssistantConnection,
} from '../integrations/home-assistant/sync.ts'
import { storedCalendarSignIn } from '../integrations/ical/credentials.ts'
import { syncAllCalendars } from '../integrations/ical/sync.ts'
import { DEFAULT_SYNC_HISTORY_DAYS, syncLastFmData } from '../integrations/lastfm/sync.ts'
import { NEXTCLOUD_FILES_DATA_TYPE } from '../integrations/nextcloud/files-sync.ts'
import { NEXTCLOUD_CALENDARS_DATA_TYPE } from '../integrations/nextcloud/sync.ts'
import {
  WEATHER_DATA_TYPE,
  WEATHER_DEFAULT_INTERVAL_MINUTES,
  WEATHER_PROVIDER,
} from '../integrations/open-meteo/sync.ts'
import {
  historyFailedLately,
  isRateLimited as isOuraRateLimited,
  nextOuraHistoryPass,
  type OuraDataType,
  syncOuraDataType,
} from '../integrations/oura/sync.ts'
import {
  isRateLimited as isRescueTimeRateLimited,
  needsSync as rescueTimeNeedsSync,
  syncRescueTimeData,
} from '../integrations/rescuetime/sync.ts'
import { WAHOO_DATA_TYPE } from '../integrations/wahoo/sync.ts'
import {
  syncWithingsHistoryStep,
  WITHINGS_DATA_TYPE,
  WITHINGS_DEFAULT_INTERVAL_MINUTES,
  WITHINGS_MIN_INTERVAL_MINUTES,
} from '../integrations/withings/sync.ts'
import { auditError, auditInfo, auditWarn } from './audit-log.ts'
import { NEXTCLOUD_CONTACTS_DATA_TYPE } from './nextcloud-contacts.ts'
import { getSettings } from './settings.ts'
import { isRateLimited, isRefusedLately, isSyncedWithin, isWaitingAfterError } from './sync-hold.ts'
import { syncWithingsForUser } from './withings-sync.ts'

export const DEFAULT_SYNC_THRESHOLD_MINUTES = 30

/**
 * How long a finished `*IfNeeded` check suppresses the next one for the same
 * method/user/data type. Read paths call these on every request; without this
 * each call re-reads settings and sync state (and concurrent requests could
 * start the same external sync twice).
 */
export const SYNC_RECHECK_MS = 2 * 60_000

/** Providers a user can set a poll interval for (`user_settings.sync_intervals`). */
export type SchedulableProvider =
  | 'calendar'
  | 'dropbox'
  | 'garmin'
  | 'gravl'
  | 'home_assistant'
  | 'lastfm'
  | 'nextcloud'
  | 'oura'
  | 'rescuetime'
  | 'wahoo'
  | 'weather'
  | 'withings'

/**
 * Poll interval for a provider: the user's per-provider setting, else their
 * `default`, else the server fallback. Shared by the pre-query auto-sync and
 * the background scheduler so "how stale is too stale" has one answer.
 */
export const resolveSyncInterval = (
  intervals: SyncIntervals | undefined,
  provider: SchedulableProvider,
  fallback: number,
): number => {
  const configured = intervals?.[provider] ?? intervals?.default
  return typeof configured === 'number' && configured > 0 ? configured : fallback
}

/**
 * First-sync fallback for the deduction window when there's no prior
 * last_sync_time. Set to the longest provider backfill (Garmin and Oura import
 * 90 days on a first sync; RescueTime and Last.fm import 30), so first-sync
 * deduction evaluation covers all freshly-imported data rather than just the
 * most recent month. Over-covering a provider that backfills less is harmless —
 * the extra days simply have no new data and evaluation is idempotent.
 */
const FIRST_SYNC_FALLBACK_DAYS = 90
/** So that a short outage does not cost a day of a calendar that is synced once a day. */
const MAX_CALENDAR_RETRY_MINUTES = 60

/**
 * A refused sign-in is not tried again by itself, since servers slow down or block an address that keeps failing to
 * sign in. A refused link without a sign-in is, as nothing in the settings would have to change for it to work again.
 */
const isCalendarDue = (
  calendar: CalendarConfig,
  state: SyncState | null,
  intervalMinutes: number,
  now: Date,
): boolean => {
  if (isWaitingAfterError(state, now)) return false
  if (state?.auth_failed_at && storedCalendarSignIn(calendar).username) return false
  return !isSyncedWithin(state, intervalMinutes, now)
}

type OuraClientType = ReturnType<typeof ouraClient>

export interface SyncProviderConfig {
  /** Garmin Connect client (optional - if not provided, Garmin sync is disabled) */
  garmin?: GarminClient
  /** Callback to get the Last.fm API key (optional - if not provided, Last.fm sync is disabled) */
  getLastFmApiKey?: () => Promise<string | null>
  /** Oura API client (optional - if not provided, Oura sync is disabled) */
  oura?: OuraClientType
  /** Gravl API client (optional - if not provided, Gravl sync is disabled) */
  gravl?: GravlClient
  /** Withings API client (optional - if not provided, Withings sync is disabled) */
  withings?: WithingsClient
  /**
   * Home Assistant location pull (optional - if not provided, it is disabled). Its
   * own `onLocationsSynced` fires detection and deduction, so nothing is chained here.
   */
  syncHomeAssistant?: (user: string) => Promise<HomeAssistantSyncResult>
  /** Dropbox folder import (optional - if not provided, it is disabled). Its pass fires deduction itself. */
  dropbox?: Pick<DropboxService, 'isConnected' | 'syncNow'>
  /** Wahoo workout import (optional - if not provided, it is disabled). Its pass fires deduction itself. */
  wahoo?: Pick<WahooService, 'isConnected' | 'syncNow'>
  /** Nextcloud calendar, contact and activity file sync (optional - if not provided, it is disabled). */
  nextcloud?: Pick<NextcloudService, 'isConnected' | 'syncNow'>
  /** Weather pull from Open-Meteo (optional - if not provided, it is disabled). */
  syncWeather?: (user: string) => Promise<WeatherSyncResult>
  /**
   * Fired after a successful auto-sync that ingested new data, so deduction
   * rules run over the freshly-synced window. Wired to the same
   * ActivityNotifier the REST `/sync` routes use; when omitted (e.g. in tests),
   * auto-sync still works but does not trigger deduction evaluation.
   */
  onActivitySynced?: ActivityNotifier
  /** Fired when a Garmin activity's detail lands for the first time (re-federates its shares). */
  onActivityDetailSynced?: DetailSyncedCallback
  /** Fired when a Garmin detail sync writes an activity's GPS track. */
  onTrackWritten?: TrackWrittenCallback
  /** Sync threshold in minutes when the user has no `sync_intervals` entry (default: 30) */
  syncThresholdMinutes?: number
  /** Minimum time between two checks of the same method/user/data type (default: SYNC_RECHECK_MS) */
  recheckMs?: number
  now?: () => number
}

export function createSyncProvider(config: SyncProviderConfig): SyncProvider {
  const fallbackThreshold = config.syncThresholdMinutes ?? DEFAULT_SYNC_THRESHOLD_MINUTES
  const thresholdFor = (intervals: SyncIntervals | undefined, provider: SchedulableProvider): number =>
    resolveSyncInterval(intervals, provider, fallbackThreshold)

  const recheckMs = config.recheckMs ?? SYNC_RECHECK_MS
  const clock = config.now ?? Date.now
  const inFlight = new Map<string, Promise<void>>()
  const lastChecked = new Map<string, number>()

  const debounced =
    <A extends [user: string, dataType?: string]>(method: string, body: (...args: A) => Promise<void>) =>
    (...args: A): Promise<void> => {
      const [user, dataType] = args
      const key = `${method}:${user}:${dataType ?? ''}`
      const pending = inFlight.get(key)
      if (pending) return pending
      const last = lastChecked.get(key)
      if (last !== undefined && clock() - last < recheckMs) return Promise.resolve()

      const run = body(...args)
        .catch(() => undefined)
        .finally(() => {
          lastChecked.set(key, clock())
          inFlight.delete(key)
        })
      inFlight.set(key, run)
      return run
    }

  /** A background-sync provider's scheduled pass: connected, not held by a rate limit, and its interval passed. */
  const syncWhenDue = async (
    user: string,
    service:
      | { isConnected: (user: string) => Promise<boolean>; syncNow: (user: string) => Promise<unknown> }
      | undefined,
    source: {
      provider: SchedulableProvider
      dataType: string
      label: string
      what: string
      /** Data types whose refused sign-in holds the pass until a new one, instead of a try at every tick. */
      stopsWhenRefused?: readonly string[]
    },
  ): Promise<void> => {
    if (!service) return
    try {
      if (!(await service.isConnected(user))) return
      const settings = await getSettings(user)
      const syncState = await getSyncState(user, source.provider, source.dataType)
      if (isRateLimited(syncState)) return
      for (const dataType of source.stopsWhenRefused ?? []) {
        const state =
          dataType === source.dataType ? syncState : await getSyncState(user, source.provider, dataType)
        if (state?.auth_failed_at) return
      }
      const thresholdTime = subMinutes(new Date(), thresholdFor(settings.sync_intervals, source.provider))
      if (syncState?.last_sync_time && isBefore(thresholdTime, syncState.last_sync_time)) return

      auditInfo(user, 'sync', `Auto-syncing ${source.what}`)
      await service.syncNow(user)
    } catch (error) {
      auditError(user, 'sync', `Failed to auto-sync ${source.label}`, { error: String(error) })
    }
  }

  // Fire deduction evaluation over the window a sync just ingested, so rules
  // (activity / screentime / etc. conditions) run on freshly-synced data —
  // closing the same trigger gap the Last.fm path had. Only fires when the sync
  // succeeded and brought in new records. The window starts at the prior
  // last_sync_time (what an incremental sync fetched) or, on a first sync,
  // falls back far enough to cover the provider's full backfill (see
  // FIRST_SYNC_FALLBACK_DAYS).
  const triggerDeductionAfterSync = (
    user: string,
    priorSyncState: SyncState | null,
    result: { records_processed: number; status: string },
  ): void => {
    if (result.status !== 'success' || result.records_processed === 0) return
    const end = new Date()
    const start = priorSyncState?.last_sync_time ?? subDays(end, FIRST_SYNC_FALLBACK_DAYS)
    config.onActivitySynced?.(user, '*', start, end)
  }

  return {
    syncCalendarsIfNeeded: debounced('syncCalendarsIfNeeded', async (user: string): Promise<void> => {
      try {
        const settings = await getSettings(user)
        if (!settings.calendars || settings.calendars.length === 0) return

        const states = new Map(
          (await getAllSyncStates(user, 'calendar')).map((state) => [state.data_type, state]),
        )
        const interval = thresholdFor(settings.sync_intervals, 'calendar')
        const now = new Date()
        const isDue = (calendar: CalendarConfig): boolean =>
          isCalendarDue(calendar, states.get(calendar.name) ?? null, interval, now)
        if (!settings.calendars.some(isDue)) return

        auditInfo(user, 'sync', 'Auto-syncing calendars')
        await syncAllCalendars(user, settings.calendars, {
          isDue,
          retryMinutes: Math.min(interval, MAX_CALENDAR_RETRY_MINUTES),
        })
      } catch (error) {
        auditError(user, 'sync', 'Failed to auto-sync calendars', { error: String(error) })
      }
    }),

    syncDropboxIfNeeded: debounced('syncDropboxIfNeeded', (user: string) =>
      syncWhenDue(user, config.dropbox, {
        dataType: DROPBOX_DATA_TYPE,
        label: 'Dropbox',
        provider: 'dropbox',
        what: 'Dropbox activity files',
      }),
    ),

    syncWahooIfNeeded: debounced('syncWahooIfNeeded', (user: string) =>
      syncWhenDue(user, config.wahoo, {
        dataType: WAHOO_DATA_TYPE,
        label: 'Wahoo',
        provider: 'wahoo',
        what: 'Wahoo workouts',
      }),
    ),

    syncNextcloudIfNeeded: debounced('syncNextcloudIfNeeded', (user: string) =>
      syncWhenDue(user, config.nextcloud, {
        dataType: NEXTCLOUD_CALENDARS_DATA_TYPE,
        label: 'Nextcloud',
        provider: 'nextcloud',
        // Nextcloud slows down every request from an address that keeps failing to sign in.
        stopsWhenRefused: [
          NEXTCLOUD_CALENDARS_DATA_TYPE,
          NEXTCLOUD_CONTACTS_DATA_TYPE,
          NEXTCLOUD_FILES_DATA_TYPE,
        ],
        what: 'Nextcloud calendars, contacts and activity files',
      }),
    ),

    syncGarminIfNeeded: debounced(
      'syncGarminIfNeeded',
      async (user: string, dataType: string): Promise<void> => {
        if (!config.garmin) return

        try {
          if (!(await hasGarminConnection(user))) return
          if ((await config.garmin.sourceFor(user, dataType as GarminDataType)) === null) return

          const settings = await getSettings(user)
          if (settings.garmin_disabled_data_types?.includes(dataType as GarminDataType)) return

          const syncState = await getSyncState(user, 'garmin', dataType)

          if (isGarminRateLimited(syncState)) {
            auditWarn(user, 'sync', `Garmin ${dataType} sync skipped - rate limited`, {
              retry_after: syncState?.retry_after?.toISOString(),
            })
            return
          }

          const thresholdTime = subMinutes(new Date(), thresholdFor(settings.sync_intervals, 'garmin'))
          if (syncState?.last_sync_time && isBefore(thresholdTime, syncState.last_sync_time)) {
            return
          }

          const result = await syncGarminDataTypeAutomatically(
            user,
            config.garmin,
            dataType as GarminDataType,
            {
              onDetailSynced: config.onActivityDetailSynced,
              onPull: () => auditInfo(user, 'sync', `Auto-syncing Garmin ${dataType}`),
              onTrackWritten: config.onTrackWritten,
            },
          )

          triggerDeductionAfterSync(user, syncState, result)
        } catch (error) {
          auditError(user, 'sync', `Failed to auto-sync Garmin ${dataType}`, { error: String(error) })
        }
      },
    ),

    syncGravlIfNeeded: debounced('syncGravlIfNeeded', async (user: string): Promise<void> => {
      if (!config.gravl) return

      try {
        if ((await config.gravl.connectionKind(user)) === null) return

        const syncState = await getSyncState(user, 'gravl', 'workouts')
        if (isGravlRateLimited(syncState)) {
          auditWarn(user, 'sync', 'Gravl sync skipped - rate limited', {
            retry_after: syncState?.retry_after?.toISOString(),
          })
          return
        }
        if (isRefusedLately(syncState)) return

        const settings = await getSettings(user)
        const now = new Date()
        if (isSyncedWithin(syncState, thresholdFor(settings.sync_intervals, 'gravl'), now)) return

        auditInfo(user, 'sync', 'Auto-syncing Gravl workouts')
        const windowStart = syncState?.last_sync_time ?? subDays(now, GRAVL_HISTORY_DAYS)
        const result = await syncGravlWorkouts(user, config.gravl)
        if (result.status === 'success' && result.workouts_processed > 0) {
          config.onActivitySynced?.(user, '*', windowStart, now)
        }
      } catch (error) {
        auditError(user, 'sync', 'Failed to auto-sync Gravl', { error: String(error) })
      }
    }),

    syncHomeAssistantIfNeeded: debounced('syncHomeAssistantIfNeeded', async (user: string): Promise<void> => {
      if (!config.syncHomeAssistant) return

      try {
        const settings = await getSettings(user)
        if (!homeAssistantConnection(settings)) return

        const syncState = await getSyncState(user, HOME_ASSISTANT_PROVIDER, HOME_ASSISTANT_DATA_TYPE)
        const interval = resolveSyncInterval(
          settings.sync_intervals,
          'home_assistant',
          HOME_ASSISTANT_DEFAULT_INTERVAL_MINUTES,
        )
        const now = new Date()
        if (isSyncedWithin(syncState, interval, now)) return
        if (isWaitingAfterError(syncState, now) || isRefusedLately(syncState, now)) return

        await config.syncHomeAssistant(user)
      } catch (error) {
        auditError(user, 'sync', 'Failed to auto-sync Home Assistant', { error: String(error) })
      }
    }),

    syncLastFmIfNeeded: debounced('syncLastFmIfNeeded', async (user: string): Promise<void> => {
      if (!config.getLastFmApiKey) return

      try {
        const settings = await getSettings(user)
        if (!settings.lastfm_username) return

        const apiKey = await config.getLastFmApiKey()
        if (!apiKey) return

        const syncState = await getSyncState(user, 'lastfm', 'scrobbles')
        const now = new Date()
        if (isRefusedLately(syncState, now)) return
        if (isSyncedWithin(syncState, thresholdFor(settings.sync_intervals, 'lastfm'), now)) return

        auditInfo(user, 'sync', 'Auto-syncing Last.fm scrobbles')
        // The sync fetches scrobbles from last_sync_time (or 30 days back on the
        // first sync) up to now. Remember that window so deduction rules — e.g.
        // scrobble-based auto-tagging — run over exactly the newly-ingested data.
        const windowStart = syncState?.last_sync_time ?? subDays(now, DEFAULT_SYNC_HISTORY_DAYS)
        const result = await syncLastFmData(user, apiKey, settings.lastfm_username)
        if (result.status === 'success' && result.scrobbles_processed > 0) {
          config.onActivitySynced?.(user, '*', windowStart, now)
        }
      } catch (error) {
        auditError(user, 'sync', 'Failed to auto-sync Last.fm', { error: String(error) })
      }
    }),

    syncOuraHistoryIfNeeded: debounced('syncOuraHistoryIfNeeded', async (user: string): Promise<void> => {
      if (!config.oura) return
      if (!(await getOAuthToken(user, 'oura'))) return

      try {
        const dataType = nextOuraHistoryPass(await getAllSyncStates(user, 'oura'), new Date())
        if (!dataType) return

        auditInfo(user, 'sync', `Importing Oura ${dataType} history`)
        const accessToken = await config.oura.getAccessToken(user)
        await syncOuraDataType(user, config.oura, dataType, accessToken)
      } catch (error) {
        auditError(user, 'sync', 'Failed to import Oura history', { error: String(error) })
      }
    }),

    syncOuraIfNeeded: debounced(
      'syncOuraIfNeeded',
      async (user: string, dataType: 'tags' | 'sessions' | 'heartRate'): Promise<void> => {
        if (!config.oura) return
        if (!(await getOAuthToken(user, 'oura'))) return

        try {
          const ouraDataType: OuraDataType = dataType
          const syncState = await getSyncState(user, 'oura', ouraDataType)

          if (isOuraRateLimited(syncState)) {
            auditWarn(user, 'sync', `Oura ${dataType} sync skipped - rate limited`, {
              retry_after: syncState?.retry_after?.toISOString(),
            })
            return
          }
          if (historyFailedLately(syncState, new Date())) return

          const settings = await getSettings(user)
          const thresholdTime = subMinutes(new Date(), thresholdFor(settings.sync_intervals, 'oura'))
          if (syncState?.last_sync_time && isBefore(thresholdTime, syncState.last_sync_time)) {
            return
          }

          auditInfo(user, 'sync', `Auto-syncing Oura ${dataType}`)
          const accessToken = await config.oura.getAccessToken(user)
          const result = await syncOuraDataType(user, config.oura, ouraDataType, accessToken)
          triggerDeductionAfterSync(user, syncState, result)
        } catch (error) {
          auditError(user, 'sync', `Failed to auto-sync Oura ${dataType}`, { error: String(error) })
        }
      },
    ),

    syncRescueTimeIfNeeded: debounced('syncRescueTimeIfNeeded', async (user: string): Promise<void> => {
      try {
        const settings = await getSettings(user)
        if (!settings.rescue_time_key) return

        const syncState = await getSyncState(user, 'rescuetime', 'productivity')

        if (isRescueTimeRateLimited(syncState) || isRefusedLately(syncState)) return
        if (!rescueTimeNeedsSync(syncState, thresholdFor(settings.sync_intervals, 'rescuetime'))) return

        auditInfo(user, 'sync', 'Auto-syncing RescueTime productivity')
        const result = await syncRescueTimeData(user, settings.rescue_time_key)
        triggerDeductionAfterSync(user, syncState, result)
      } catch (error) {
        auditError(user, 'sync', 'Failed to auto-sync RescueTime', { error: String(error) })
      }
    }),

    syncWeatherIfNeeded: debounced('syncWeatherIfNeeded', async (user: string): Promise<void> => {
      if (!config.syncWeather) return

      try {
        const settings = await getSettings(user)
        if (settings.weather_enabled !== true) return

        const syncState = await getSyncState(user, WEATHER_PROVIDER, WEATHER_DATA_TYPE)
        const interval = resolveSyncInterval(
          settings.sync_intervals,
          'weather',
          WEATHER_DEFAULT_INTERVAL_MINUTES,
        )
        const now = new Date()
        if (isSyncedWithin(syncState, interval, now)) return
        if (isWaitingAfterError(syncState, now)) return

        await config.syncWeather(user)
      } catch (error) {
        auditError(user, 'sync', 'Failed to auto-sync weather', { error: String(error) })
      }
    }),

    syncWithingsIfNeeded: debounced('syncWithingsIfNeeded', async (user: string): Promise<void> => {
      const withings = config.withings
      if (!withings) return

      try {
        if (!(await withings.isConnected(user))) return
        await withings.ensurePush(user)

        const syncState = await getSyncState(user, 'withings', WITHINGS_DATA_TYPE)
        if (isRateLimited(syncState)) return

        const settings = await getSettings(user)
        const interval = Math.max(
          WITHINGS_MIN_INTERVAL_MINUTES,
          resolveSyncInterval(settings.sync_intervals, 'withings', WITHINGS_DEFAULT_INTERVAL_MINUTES),
        )
        const now = new Date()
        if (!syncState?.last_sync_time || !isBefore(subMinutes(now, interval), syncState.last_sync_time)) {
          auditInfo(user, 'sync', 'Auto-syncing Withings measurements')
          await syncWithingsForUser(user, withings, {}, config.onActivitySynced)
          return
        }
        await syncWithingsHistoryStep(user, withings)
      } catch (error) {
        auditError(user, 'sync', 'Failed to auto-sync Withings', { error: String(error) })
      }
    }),
  }
}
