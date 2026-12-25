/**
 * `/sync` router wiring: assembles the dependency object passed to
 * `createSyncRouter` from per-provider sync functions and central-DB-backed
 * settings. Each transform here normalizes the per-provider sync result
 * (Date → ISO string, undefined → null) for the cross-provider response shape.
 */
import type { HomeAssistantSyncResult } from '@aurboda/api-spec'
import type { Express } from 'express'

import type { GarminClient } from '../integrations/garmin/source.ts'
import type { GravlClient } from '../integrations/gravl/client.ts'
import type { ouraClient } from '../integrations/oura/client.ts'
import type { WithingsClient } from '../integrations/withings/client.ts'
import type { CalorieQueue } from '../services/calorie-queue.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { ActivityNotifier } from '../services/deduction-queue.ts'
import type { DropboxService } from '../services/dropbox.ts'
import type { NextcloudService } from '../services/nextcloud.ts'
import type { SourceEnrichQueue } from '../services/source-enrich-queue.ts'
import type { StravaQueue } from '../services/strava-queue.ts'
import type { WahooService } from '../services/wahoo.ts'
import type { AnyMiddleware } from '../typed-router.ts'

import {
  ackOutboundSync,
  deleteHealthConnectRecords,
  getOutboundSyncHistory,
  getPendingOutboundSync,
  processDailyAggregate,
  processHealthConnectBatch,
  processHealthConnectData,
  reportSyncFailure,
  requeueOutboundSync,
  storeMediaPlays,
  upsertUserSettings,
  getWahooHistory,
} from '../db/index.ts'
import { processActivityWatchEvents } from '../integrations/activitywatch/sync.ts'
import {
  type DetailSyncedCallback,
  syncAllGarminData,
  type TrackWrittenCallback,
} from '../integrations/garmin/sync.ts'
import { getGravlSyncStates, syncGravlWorkouts } from '../integrations/gravl/sync.ts'
import { getHomeAssistantSyncStates } from '../integrations/home-assistant/sync.ts'
import { syncAllCalendars } from '../integrations/ical/sync.ts'
import { syncLastFmData } from '../integrations/lastfm/sync.ts'
import { defaultWeatherSyncDeps, getWeatherSyncStates, syncWeather } from '../integrations/open-meteo/sync.ts'
import { syncAllOuraData } from '../integrations/oura/sync.ts'
import { syncRescueTimeData } from '../integrations/rescuetime/sync.ts'
import { getStravaSyncStates, syncStrava } from '../integrations/strava/sync.ts'
import { getWithingsSyncStates } from '../integrations/withings/sync.ts'
import { triggerCalorieComputation } from '../services/calorie-computation.ts'
import { defaultImplausibleValueDeps, reportImplausibleValues } from '../services/implausible-values.ts'
import { getSettings } from '../services/settings.ts'
import { resetProviderSyncState } from '../services/sync-reset.ts'
import { getVisibleSyncStates } from '../services/sync-states.ts'
import { getSyncStatus } from '../services/sync-status.ts'
import { syncWithingsForUser } from '../services/withings-sync.ts'
import { createSyncRouter } from '../sync-router.ts'

type OuraClient = ReturnType<typeof ouraClient>

interface SyncSetupDeps {
  httpd: Express
  authMiddleware: AnyMiddleware
  centralDb: CentralDb
  oura: OuraClient
  garmin: GarminClient
  gravl: GravlClient
  withings: WithingsClient
  syncHomeAssistant: (
    user: string,
    options?: { fullResync?: boolean; startDate?: Date },
  ) => Promise<HomeAssistantSyncResult>
  stravaQueue: StravaQueue | null
  calorieQueue: CalorieQueue | null
  sourceEnrichQueue: SourceEnrichQueue | null
  activityNotifier: ActivityNotifier
  onActivityDetailSynced: DetailSyncedCallback
  onTrackWritten: TrackWrittenCallback
  reprocessGarminPushes: (user: string, since?: Date) => Promise<number>
  dropbox: DropboxService
  wahoo: WahooService
  nextcloud: NextcloudService
}

export const mountSyncRouter = ({
  httpd,
  authMiddleware,
  centralDb,
  oura,
  garmin,
  gravl,
  withings,
  syncHomeAssistant,
  stravaQueue,
  calorieQueue,
  sourceEnrichQueue,
  activityNotifier,
  onActivityDetailSynced,
  onTrackWritten,
  reprocessGarminPushes,
  dropbox,
  wahoo,
  nextcloud,
}: SyncSetupDeps): void => {
  const transformSyncStates = async (user: string, provider: string) => {
    const states = await getVisibleSyncStates(user, provider)
    return states.map((s) => ({
      error_message: s.error_message ?? null,
      last_sync_time: s.last_sync_time?.toISOString() ?? null,
      provider: s.provider,
      retry_after: s.retry_after?.toISOString() ?? null,
      status: s.status === 'rate_limited' ? ('error' as const) : s.status,
    }))
  }

  const transformOuraSyncResults = async (
    user: string,
    options: { fullResync?: boolean; startDate?: Date },
  ) => {
    const results = await syncAllOuraData(user, oura, options)
    return results.map((r) => ({
      ...r,
      retry_after: r.retry_after?.toISOString(),
    }))
  }

  const transformRescueTimeSyncResult = async (
    user: string,
    apiKey: string,
    options: { fullResync?: boolean; startDate?: Date },
  ) => {
    const result = await syncRescueTimeData(user, apiKey, options)
    return {
      ...result,
      retry_after: result.retry_after?.toISOString(),
    }
  }

  const transformLastFmSyncResult = async (
    user: string,
    apiKey: string,
    username: string,
    options: { fullResync?: boolean; startDate?: Date },
  ) => {
    return await syncLastFmData(user, apiKey, username, options)
  }

  httpd.use(
    '/sync',
    createSyncRouter(
      {
        ackOutboundSync,
        deleteHealthConnectRecords,
        getOutboundSyncHistory,
        getActivityWatchSyncStates: (user) => transformSyncStates(user, 'activitywatch'),
        getCalendarSyncStates: (user) => transformSyncStates(user, 'calendar'),
        getGarminSyncStates: (user) => transformSyncStates(user, 'garmin'),
        getLastFmApiKey: () => centralDb.getLastFmApiKey(),
        getLastFmSyncStates: (user) => transformSyncStates(user, 'lastfm'),
        getOuraSyncStates: (user) => transformSyncStates(user, 'oura'),
        getPendingOutboundSync,
        getRescueTimeSyncStates: (user) => transformSyncStates(user, 'rescuetime'),
        getSettings,
        processActivityWatchEvents: (user, events, deviceName, isMobile) =>
          processActivityWatchEvents(user, events, deviceName, isMobile, activityNotifier),
        processDailyAggregate,
        processHealthConnectBatch,
        processHealthConnectData,
        reportSyncFailure,
        requeueOutboundSync,
        resetCalendarSyncState: (user) => resetProviderSyncState(user, 'calendar'),
        reprocessGarminPushes,
        resetGarminSyncState: (user, dataType) => resetProviderSyncState(user, 'garmin', dataType),
        resetLastFmSyncState: (user) => resetProviderSyncState(user, 'lastfm'),
        resetOuraSyncState: (user, dataType) => resetProviderSyncState(user, 'oura', dataType),
        resetRescueTimeSyncState: (user) => resetProviderSyncState(user, 'rescuetime'),
        resetStravaSyncState: (user, dataType) => resetProviderSyncState(user, 'strava', dataType),
        getStravaSyncStates,
        storeMediaPlays,
        getStravaQueueStatus: stravaQueue ? () => stravaQueue.getStatus() : undefined,
        getSyncStatus: (user, provider) => getSyncStatus(user, provider, stravaQueue ?? undefined),
        syncStrava: async (user, options) => {
          if (!stravaQueue) throw new Error('Strava integration not configured')
          return syncStrava(user, stravaQueue, options)
        },
        syncCalendars: (user, calendars) => syncAllCalendars(user, calendars),
        syncGarmin: async (user, options) => {
          const results = await syncAllGarminData(user, garmin, {
            ...options,
            onDetailSynced: onActivityDetailSynced,
            onTrackWritten,
          })
          return results.map((r) => ({
            ...r,
            retry_after: r.retry_after?.toISOString(),
          }))
        },
        syncLastFm: transformLastFmSyncResult,
        syncOura: transformOuraSyncResults,
        syncRescueTime: transformRescueTimeSyncResult,
        syncGravl: (user, options) => syncGravlWorkouts(user, gravl, options),
        getGravlSyncStates,
        resetGravlSyncState: (user) => resetProviderSyncState(user, 'gravl'),
        syncWithings: (user, options) => syncWithingsForUser(user, withings, options, activityNotifier),
        getWithingsSyncStatus: async (user) => ({
          push: await withings.getPushStatus(user),
          states: await getWithingsSyncStates(user),
        }),
        resetWithingsSyncState: (user) => resetProviderSyncState(user, 'withings'),
        syncHomeAssistant,
        getHomeAssistantSyncStates,
        resetHomeAssistantSyncState: (user) => resetProviderSyncState(user, 'home_assistant'),
        syncWeather: (user, options) => syncWeather(user, defaultWeatherSyncDeps(), options),
        getWeatherSyncStates,
        resetWeatherSyncState: (user) => resetProviderSyncState(user, 'weather'),
        startDropboxSync: (user) => dropbox.startSync(user),
        getDropboxSyncStates: (user) => transformSyncStates(user, 'dropbox'),
        resetDropboxSyncState: (user) => resetProviderSyncState(user, 'dropbox'),
        startWahooSync: (user) => wahoo.startSync(user),
        getWahooSyncStates: (user) => transformSyncStates(user, 'wahoo'),
        getWahooHistory: (user) => getWahooHistory(user),
        resetWahooSyncState: (user) => resetProviderSyncState(user, 'wahoo'),
        startNextcloudSync: (user) => nextcloud.startSync(user),
        getNextcloudSyncStates: (user) => transformSyncStates(user, 'nextcloud'),
        resetNextcloudSyncState: (user) => resetProviderSyncState(user, 'nextcloud'),
        onSourceArrivals: sourceEnrichQueue
          ? (user, arrivals) => void sourceEnrichQueue.enqueue(user, arrivals)
          : undefined,
        onImplausibleValues: (user, recordType, rejected) =>
          reportImplausibleValues(defaultImplausibleValueDeps)(user, 'health_connect', recordType, rejected),
        triggerCalorieComputation: (user: string, start: Date, end: Date) =>
          triggerCalorieComputation(user, start, end),
        enqueueCalorieComputation: calorieQueue?.enqueueComputation,
        upsertUserSettings: (user: string, settings: Record<string, unknown>) =>
          upsertUserSettings(user, settings),
        onActivitySynced: activityNotifier,
      },
      authMiddleware,
    ),
  )
}
