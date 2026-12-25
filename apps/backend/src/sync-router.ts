import type { ParamsDictionary } from 'express-serve-static-core'

import {
  type BaseResponse,
  type GarminDataType,
  dailyAggregatesBodySchema,
  healthConnectDeletionsBodySchema,
  healthConnectSyncBodySchema,
  outboundSyncAckBodySchema,
  outboundSyncFailBodySchema,
  outboundSyncRequeueBodySchema,
  reprocessGarminPushesBodySchema,
  type ReprocessGarminPushesBody,
  type ReprocessGarminPushesResponse,
  type OutboundSyncFailBody,
  type OutboundSyncFailResponse,
  type OutboundSyncRequeueBody,
  type OutboundSyncRequeueResponse,
  syncActivityWatchBodySchema,
  syncCalendarsBodySchema,
  syncMediaBodySchema,
  syncGarminBodySchema,
  syncGravlBodySchema,
  syncHomeAssistantBodySchema,
  syncLastFmBodySchema,
  syncOuraBodySchema,
  syncRescueTimeBodySchema,
  syncStravaBodySchema,
  syncWeatherBodySchema,
  syncWithingsBodySchema,
  type ActivityWatchSyncResponse,
  type ActivityWatchSyncResult,
  type ActivityWatchSyncStatusResponse,
  type CalendarSyncResponse,
  type CalendarSyncResult,
  type CalendarSyncStatusResponse,
  type DailyAggregate,
  type DailyAggregatesBody,
  type GarminSyncResponse,
  type GarminSyncResult,
  type GarminSyncStatusResponse,
  type GravlSyncResponse,
  type GravlSyncResult,
  type GravlSyncStatusResponse,
  type HomeAssistantSyncResponse,
  type HomeAssistantSyncResult,
  type HomeAssistantSyncStatusResponse,
  type HealthConnectDeletionsBody,
  type HealthConnectRecord,
  type HealthConnectSyncBody,
  type LastFmSyncResponse,
  type LastFmSyncResult,
  type LastFmSyncStatusResponse,
  type MediaPlayInput,
  type MediaSyncResponse,
  type MediaSyncResult,
  type OuraSyncResponse,
  type OuraSyncResult,
  type OuraSyncStatusResponse,
  type OutboundSyncAckBody,
  type OutboundSyncAckResponse,
  type OutboundSyncHistoryQuery,
  outboundSyncHistoryQuerySchema,
  type OutboundSyncResponse,
  type ProviderSyncStatus,
  type RescueTimeSyncResponse,
  type RescueTimeSyncResult,
  type RescueTimeSyncStatusResponse,
  type StravaSyncResponse,
  type StravaSyncResult,
  type StravaSyncStatusResponse,
  type SyncActivityWatchBody,
  type SyncCalendarsBody,
  type SyncGarminBody,
  type SyncGravlBody,
  type SyncHomeAssistantBody,
  type SyncLastFmBody,
  type SyncMediaBody,
  type SyncOuraBody,
  type SyncRescueTimeBody,
  type SyncStravaBody,
  type SyncWithingsBody,
  type WithingsPushStatus,
  type WithingsSyncResponse,
  type WithingsSyncResult,
  type WithingsSyncStatusResponse,
  type SyncResponse,
  syncStateResetQuerySchema,
  type SyncStateResetQuery,
  syncStatusQuerySchema,
  type SyncStatusQuery,
  type SyncStatusResponse,
  type DropboxSyncResponse,
  type DropboxSyncStart,
  type DropboxSyncStatusResponse,
  type NextcloudSyncResponse,
  type NextcloudSyncStart,
  type NextcloudSyncStatusResponse,
  type WahooSyncResponse,
  type WahooSyncStart,
  type WahooSyncStatusResponse,
  type SyncWeatherBody,
  type WeatherSyncResponse,
  type WeatherSyncResult,
  type WeatherSyncStatusResponse,
} from '@aurboda/api-spec'

import type { CalendarConfig, HealthConnectBatchResult } from './db/index.ts'
import type { SpanWindow } from './services/activitywatch-spans.ts'
import type { Rejection } from './services/plausibility.ts'
import type { SourceArrival } from './services/source-identity.ts'
import type { SyncStatus } from './services/sync-status.ts'

import { maxOf, minOf } from './services/numeric-extremes.ts'
import { serializeSyncStatus, serializeWahooHistory } from './services/sync-status.ts'
import { type AnyMiddleware, type TypedRouter, typedRouter } from './typed-router.ts'
import { validateBody, validateQuery } from './validation.ts'

const resetDataType = ({ data_type, dataType }: SyncStateResetQuery): string | undefined =>
  data_type ?? dataType

const errorMessageOf = (error: unknown): string => (error instanceof Error ? error.message : 'Unknown error')

interface ProviderSyncRouteHandlers<StartBody, StartResponse, StatusResponse> {
  /** Validates the POST body; a POST without one takes none. */
  validateStart?: AnyMiddleware
  /** Answers the POST's status code and body. */
  start: (user: string, body: StartBody) => Promise<{ code: number; body: StartResponse | BaseResponse }>
  status: (user: string) => Promise<StatusResponse>
  reset: (user: string) => Promise<void>
}

/**
 * POST `/<name>` (start a sync), GET `/<name>/status` and DELETE `/<name>/state` of a provider. Whatever a
 * handler throws is answered 500 with its message.
 */
const mountProviderSyncRoutes = <
  StartBody,
  StartResponse extends BaseResponse,
  StatusResponse extends BaseResponse,
>(
  router: TypedRouter,
  authMiddleware: AnyMiddleware,
  name: string,
  handlers: ProviderSyncRouteHandlers<StartBody, StartResponse, StatusResponse>,
): void => {
  const noBody: AnyMiddleware = (_req, _res, next) => next()
  router.post<ParamsDictionary, StartResponse | BaseResponse, StartBody>(
    `/${name}`,
    authMiddleware,
    handlers.validateStart ?? noBody,
    async (req, res) => {
      try {
        const { body, code } = await handlers.start(req.user!, req.body)
        res.status(code).json(body)
      } catch (error) {
        res.status(500).json({ error: errorMessageOf(error), success: false })
      }
    },
  )

  router.get<ParamsDictionary, StatusResponse | BaseResponse>(
    `/${name}/status`,
    authMiddleware,
    async (req, res) => {
      try {
        res.json(await handlers.status(req.user!))
      } catch (error) {
        res.status(500).json({ error: errorMessageOf(error), success: false })
      }
    },
  )

  router.delete<ParamsDictionary, SyncResponse>(`/${name}/state`, authMiddleware, async (req, res) => {
    try {
      await handlers.reset(req.user!)
      res.json({ success: true })
    } catch (error) {
      res.status(500).json({ error: errorMessageOf(error), success: false })
    }
  })
}

/** Default lookback window for sync-triggered deduction evaluation (30 days). */
const DEFAULT_SYNC_LOOKBACK_MS = 30 * 86400000

interface OutboundSyncEntry {
  id: string
  entity_type: string
  entity_id: string
  operation: 'insert' | 'update' | 'delete'
  hc_record_type: string
  payload: Record<string, unknown>
  hc_record_id?: string
  status: 'pending' | 'synced' | 'failed'
  fail_count: number
  fail_reason?: string
  created_at: Date
  synced_at?: Date
}

interface PendingOutboundSyncResult {
  entries: OutboundSyncEntry[]
  total_pending: number
}

export interface SyncRouterDeps {
  deleteHealthConnectRecords: (user: string, externalIds: string[]) => Promise<number>
  processDailyAggregate: (user: string, aggregate: DailyAggregate) => Promise<string | undefined>
  upsertUserSettings: (user: string, settings: Record<string, unknown>) => Promise<unknown>
  processHealthConnectBatch: (
    user: string,
    recordType: string,
    records: HealthConnectRecord[],
  ) => Promise<HealthConnectBatchResult | void>
  processHealthConnectData: (
    user: string,
    recordType: string,
    data: HealthConnectRecord,
  ) => Promise<SourceArrival[] | void>
  triggerCalorieComputation: (user: string, start: Date, end: Date) => Promise<void>
  /**
   * Optional pg-boss-backed enqueue. When present, HR ingestion enqueues a
   * job and returns immediately. When absent (boss failed to init), falls
   * back to fire-and-forget `triggerCalorieComputation` so dev/test still
   * get the side effect. Either way, the response is not blocked on the
   * full HR-fetch + per-minute compute + per-point outbound-sync loop.
   */
  enqueueCalorieComputation?: (user: string, start: Date, end: Date) => Promise<void>
  syncOura: (user: string, options: { fullResync?: boolean; startDate?: Date }) => Promise<OuraSyncResult[]>
  getOuraSyncStates: (user: string) => Promise<ProviderSyncStatus[]>
  resetOuraSyncState: (user: string, dataType?: string) => Promise<void>
  syncGarmin: (
    user: string,
    options: { disabledTypes?: GarminDataType[]; fullResync?: boolean; startDate?: Date },
  ) => Promise<GarminSyncResult[]>
  getGarminSyncStates: (user: string) => Promise<ProviderSyncStatus[]>
  resetGarminSyncState: (user: string, dataType?: string) => Promise<void>
  /** Queues the stored Connect with Garmin pushes for processing again; absent when not wired (tests). */
  reprocessGarminPushes?: (user: string, since?: Date) => Promise<number>
  syncRescueTime: (
    user: string,
    apiKey: string,
    options: { fullResync?: boolean; startDate?: Date },
  ) => Promise<RescueTimeSyncResult>
  getRescueTimeSyncStates: (user: string) => Promise<ProviderSyncStatus[]>
  resetRescueTimeSyncState: (user: string) => Promise<void>
  syncCalendars: (
    user: string,
    calendars: CalendarConfig[],
    options: { fullResync?: boolean },
  ) => Promise<CalendarSyncResult[]>
  getCalendarSyncStates: (user: string) => Promise<ProviderSyncStatus[]>
  resetCalendarSyncState: (user: string) => Promise<void>
  syncLastFm: (
    user: string,
    apiKey: string,
    username: string,
    options: { fullResync?: boolean; startDate?: Date },
  ) => Promise<LastFmSyncResult>
  getLastFmSyncStates: (user: string) => Promise<ProviderSyncStatus[]>
  resetLastFmSyncState: (user: string) => Promise<void>
  getSettings: (user: string) => Promise<{
    rescue_time_key?: string
    calendars?: CalendarConfig[]
    lastfm_username?: string
    garmin_disabled_data_types?: GarminDataType[]
    tz_follows_device?: boolean
  }>
  getLastFmApiKey: () => Promise<string | null>
  processActivityWatchEvents: (
    user: string,
    events: SyncActivityWatchBody['events'],
    deviceName: string,
    isMobile?: boolean,
  ) => Promise<ActivityWatchSyncResult & { changed?: SpanWindow }>
  storeMediaPlays: (
    user: string,
    plays: MediaPlayInput[],
    deviceName: string | undefined,
  ) => Promise<MediaSyncResult>
  syncStrava: (user: string, options: { fullResync?: boolean }) => Promise<StravaSyncResult>
  getStravaSyncStates: (user: string) => Promise<ProviderSyncStatus[]>
  getStravaQueueStatus?: () => Promise<{ queued_count: number; active_count: number }>
  resetStravaSyncState: (user: string, dataType?: string) => Promise<void>
  /** Absent when the Gravl integration is not wired (tests). */
  syncGravl?: (user: string, options: { fullResync?: boolean; startDate?: Date }) => Promise<GravlSyncResult>
  getGravlSyncStates?: (user: string) => Promise<ProviderSyncStatus[]>
  resetGravlSyncState?: (user: string) => Promise<void>
  /** Answers null when the user has not connected Withings. */
  syncWithings: (
    user: string,
    options: { fullResync?: boolean; startDate?: Date },
  ) => Promise<WithingsSyncResult | null>
  getWithingsSyncStatus: (user: string) => Promise<{ states: ProviderSyncStatus[]; push: WithingsPushStatus }>
  resetWithingsSyncState: (user: string) => Promise<void>
  /** Absent when the Home Assistant integration is not wired (tests). */
  syncHomeAssistant?: (
    user: string,
    options: { fullResync?: boolean; startDate?: Date },
  ) => Promise<HomeAssistantSyncResult>
  getHomeAssistantSyncStates?: (user: string) => Promise<ProviderSyncStatus[]>
  resetHomeAssistantSyncState?: (user: string) => Promise<void>
  /** Absent when the weather integration is not wired (tests). */
  syncWeather?: (
    user: string,
    options: { fullResync?: boolean; startDate?: Date },
  ) => Promise<WeatherSyncResult>
  getWeatherSyncStates?: (user: string) => Promise<ProviderSyncStatus[]>
  resetWeatherSyncState?: (user: string) => Promise<void>
  /** Absent when the Dropbox integration is not wired (tests). */
  startDropboxSync?: (user: string) => Promise<DropboxSyncStart>
  getDropboxSyncStates?: (user: string) => Promise<ProviderSyncStatus[]>
  resetDropboxSyncState?: (user: string) => Promise<void>
  /** Absent when the Nextcloud integration is not wired (tests). */
  startNextcloudSync?: (user: string) => Promise<NextcloudSyncStart>
  getNextcloudSyncStates?: (user: string) => Promise<ProviderSyncStatus[]>
  resetNextcloudSyncState?: (user: string) => Promise<void>
  /** Absent when the Wahoo integration is not wired (tests). */
  startWahooSync?: (user: string) => Promise<WahooSyncStart>
  getWahooSyncStates?: (user: string) => Promise<ProviderSyncStatus[]>
  getWahooHistory?: (user: string) => Promise<{ complete: boolean; next_page: number }>
  resetWahooSyncState?: (user: string) => Promise<void>
  getActivityWatchSyncStates: (user: string) => Promise<ProviderSyncStatus[]>
  getSyncStatus: (user: string, provider: SyncStatusQuery['provider']) => Promise<SyncStatus>
  getPendingOutboundSync: (user: string, limit?: number) => Promise<PendingOutboundSyncResult>
  ackOutboundSync: (user: string, id: string, hcRecordId?: string) => Promise<boolean>
  reportSyncFailure: (
    user: string,
    id: string,
    reason: string,
  ) => Promise<{ retrying: boolean; fail_count: number }>
  requeueOutboundSync: (user: string, id: string) => Promise<boolean>
  getOutboundSyncHistory: (user: string, limit?: number) => Promise<OutboundSyncEntry[]>
  onActivitySynced?: (user: string, activityType: string, start: Date, end: Date) => void
  /**
   * Health Connect sessions that map to a provider we sync directly (#1080),
   * so the enrichment queue can fetch the source's own detail right away.
   */
  onSourceArrivals?: (user: string, arrivals: SourceArrival[]) => void
  /** Values the plausibility gates left out of one upload: audit-logged, and the first of each kind notified. */
  onImplausibleValues?: (user: string, recordType: string, rejected: Rejection[]) => Promise<void>
}

/**
 * IMPORTANT: Route order matters! Specific routes must be defined BEFORE
 * the generic /sync/:recordType route to avoid Express matching issues.
 */
export const createSyncRouter = (deps: SyncRouterDeps, authMiddleware: AnyMiddleware): TypedRouter => {
  const router = typedRouter()

  // Specific sync routes - MUST be defined BEFORE /sync/:recordType

  // Daily aggregates endpoint for deduplicated cumulative metrics from Health Connect
  router.post<ParamsDictionary, SyncResponse, DailyAggregatesBody>(
    '/daily-aggregates',
    authMiddleware,
    validateBody(dailyAggregatesBodySchema),
    async (req, res) => {
      const { data } = req.body
      const user = req.user!

      let deviceTimezone: string | undefined
      for (const aggregate of data) {
        const tz = await deps.processDailyAggregate(user, aggregate)
        if (tz) deviceTimezone = tz
      }

      // Store the device timezone in user settings for gap-fill day boundary alignment,
      // unless the user chose a zone by hand.
      if (deviceTimezone && (await deps.getSettings(user)).tz_follows_device !== false) {
        await deps.upsertUserSettings(user, { device_timezone: deviceTimezone })
      }

      res.json({ success: true })
    },
  )

  router.get<Record<string, never>, SyncStatusResponse, unknown, SyncStatusQuery>(
    '/status',
    authMiddleware,
    validateQuery(syncStatusQuerySchema),
    async (req, res) => {
      try {
        res.json(serializeSyncStatus(await deps.getSyncStatus(req.user!, req.query.provider)))
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.post<ParamsDictionary, OuraSyncResponse, SyncOuraBody>(
    '/oura',
    authMiddleware,
    validateBody(syncOuraBodySchema),
    async (req, res) => {
      const user = req.user!
      const { full_resync, start_date } = req.body

      try {
        const results = await deps.syncOura(user, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })

        deps.onActivitySynced?.(
          user,
          '*',
          start_date ? new Date(start_date) : new Date(Date.now() - DEFAULT_SYNC_LOOKBACK_MS),
          new Date(),
        )
        res.json({ results, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<ParamsDictionary, OuraSyncStatusResponse>('/oura/status', authMiddleware, async (req, res) => {
    const user = req.user!

    try {
      const states = await deps.getOuraSyncStates(user)
      res.json({ states, success: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      res.status(500).json({ error: message, success: false })
    }
  })

  router.delete<Record<string, never>, SyncResponse, unknown, SyncStateResetQuery>(
    '/oura/state',
    authMiddleware,
    validateQuery(syncStateResetQuerySchema),
    async (req, res) => {
      const user = req.user!

      try {
        await deps.resetOuraSyncState(user, resetDataType(req.query))
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.post<ParamsDictionary, GarminSyncResponse, SyncGarminBody>(
    '/garmin',
    authMiddleware,
    validateBody(syncGarminBodySchema),
    async (req, res) => {
      const user = req.user!
      const { full_resync, start_date } = req.body

      try {
        // Prevent concurrent syncs
        const states = await deps.getGarminSyncStates(user)
        if (states.some((s) => s.status === 'syncing')) {
          res.status(202).json({ status: 'already_syncing', success: true })
          return
        }

        const settings = await deps.getSettings(user)
        const syncOptions = {
          disabledTypes: settings.garmin_disabled_data_types,
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        }

        // Fire-and-forget: run sync in background, return immediately
        deps
          .syncGarmin(user, syncOptions)
          .then(() => {
            deps.onActivitySynced?.(
              user,
              '*',
              start_date ? new Date(start_date) : new Date(Date.now() - DEFAULT_SYNC_LOOKBACK_MS),
              new Date(),
            )
          })
          .catch(() => {
            // Errors are already recorded in sync_state by syncGarminDataType
          })

        res.status(202).json({ status: 'syncing', success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<ParamsDictionary, GarminSyncStatusResponse>(
    '/garmin/status',
    authMiddleware,
    async (req, res) => {
      const user = req.user!

      try {
        const states = await deps.getGarminSyncStates(user)
        res.json({ states, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.delete<Record<string, never>, SyncResponse, unknown, SyncStateResetQuery>(
    '/garmin/state',
    authMiddleware,
    validateQuery(syncStateResetQuerySchema),
    async (req, res) => {
      const user = req.user!

      try {
        await deps.resetGarminSyncState(user, resetDataType(req.query))
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.post<Record<string, never>, ReprocessGarminPushesResponse, ReprocessGarminPushesBody>(
    '/garmin/reprocess-pushes',
    authMiddleware,
    validateBody(reprocessGarminPushesBodySchema),
    async (req, res) => {
      if (!deps.reprocessGarminPushes) {
        res.status(503).json({ error: 'Garmin push processing is not available', success: false })
        return
      }
      try {
        const { since } = req.body
        const queued = await deps.reprocessGarminPushes(req.user!, since ? new Date(since) : undefined)
        res.json({ queued, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.post<ParamsDictionary, RescueTimeSyncResponse, SyncRescueTimeBody>(
    '/rescuetime',
    authMiddleware,
    validateBody(syncRescueTimeBodySchema),
    async (req, res) => {
      const user = req.user!
      const { full_resync, start_date } = req.body
      const settings = await deps.getSettings(user)
      const rescueTimeKey = settings.rescue_time_key

      if (!rescueTimeKey) {
        return res
          .status(400)
          .json({ error: 'RescueTime API key not configured in user settings', success: false })
      }

      try {
        const result = await deps.syncRescueTime(user, rescueTimeKey, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })

        res.json({ result, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<ParamsDictionary, RescueTimeSyncStatusResponse>(
    '/rescuetime/status',
    authMiddleware,
    async (req, res) => {
      const user = req.user!

      try {
        const states = await deps.getRescueTimeSyncStates(user)
        res.json({ states, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.delete<ParamsDictionary, SyncResponse>('/rescuetime/state', authMiddleware, async (req, res) => {
    const user = req.user!

    try {
      await deps.resetRescueTimeSyncState(user)
      res.json({ success: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      res.status(500).json({ error: message, success: false })
    }
  })

  router.post<ParamsDictionary, CalendarSyncResponse, SyncCalendarsBody>(
    '/calendars',
    authMiddleware,
    validateBody(syncCalendarsBodySchema),
    async (req, res) => {
      const user = req.user!
      const { full_resync } = req.body
      const settings = await deps.getSettings(user)
      const calendars = settings.calendars

      if (!calendars || calendars.length === 0) {
        return res.status(400).json({ error: 'No calendars configured in user settings', success: false })
      }

      try {
        const results = await deps.syncCalendars(user, calendars, { fullResync: full_resync })
        deps.onActivitySynced?.(user, '*', new Date(Date.now() - DEFAULT_SYNC_LOOKBACK_MS), new Date())
        res.json({ results, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<ParamsDictionary, CalendarSyncStatusResponse>(
    '/calendars/status',
    authMiddleware,
    async (req, res) => {
      const user = req.user!

      try {
        const states = await deps.getCalendarSyncStates(user)
        res.json({ states, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.delete<ParamsDictionary, SyncResponse>('/calendars/state', authMiddleware, async (req, res) => {
    const user = req.user!

    try {
      await deps.resetCalendarSyncState(user)
      res.json({ success: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      res.status(500).json({ error: message, success: false })
    }
  })

  router.post<ParamsDictionary, LastFmSyncResponse, SyncLastFmBody>(
    '/lastfm',
    authMiddleware,
    validateBody(syncLastFmBodySchema),
    async (req, res) => {
      const user = req.user!
      const { full_resync, start_date } = req.body

      const lastFmApiKey = await deps.getLastFmApiKey()
      if (!lastFmApiKey) {
        return res.status(400).json({ error: 'Last.fm API key not configured on server', success: false })
      }

      const settings = await deps.getSettings(user)
      const lastFmUsername = settings.lastfm_username

      if (!lastFmUsername) {
        return res
          .status(400)
          .json({ error: 'Last.fm username not configured in user settings', success: false })
      }

      try {
        const result = await deps.syncLastFm(user, lastFmApiKey, lastFmUsername, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })

        deps.onActivitySynced?.(
          user,
          '*',
          start_date ? new Date(start_date) : new Date(Date.now() - DEFAULT_SYNC_LOOKBACK_MS),
          new Date(),
        )
        res.json({ result, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<ParamsDictionary, LastFmSyncStatusResponse>(
    '/lastfm/status',
    authMiddleware,
    async (req, res) => {
      const user = req.user!

      try {
        const states = await deps.getLastFmSyncStates(user)
        res.json({ states, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.delete<ParamsDictionary, SyncResponse>('/lastfm/state', authMiddleware, async (req, res) => {
    const user = req.user!

    try {
      await deps.resetLastFmSyncState(user)
      res.json({ success: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      res.status(500).json({ error: message, success: false })
    }
  })

  router.post<ParamsDictionary, ActivityWatchSyncResponse, SyncActivityWatchBody>(
    '/activitywatch',
    authMiddleware,
    validateBody(syncActivityWatchBodySchema),
    async (req, res) => {
      const user = req.user!
      const { events, device_name, is_mobile } = req.body
      const deviceName = device_name ?? ''

      try {
        const { changed, ...result } = await deps.processActivityWatchEvents(
          user,
          events,
          deviceName,
          is_mobile,
        )
        if (result.status !== 'success') {
          return res
            .status(500)
            .json({ error: result.error ?? 'ActivityWatch import failed', success: false })
        }
        const windows = changed ? [{ end: +changed.end, start: +changed.start }] : []
        if (result.records_stored > 0) {
          windows.push({
            end: maxOf(
              events.map((event) => Date.parse(event.timestamp) + Math.round(event.duration) * 1000),
            )!,
            start: minOf(events.map((event) => Date.parse(event.timestamp)))!,
          })
        }
        if (windows.length) {
          const start = minOf(windows.map((w) => w.start))!
          const end = maxOf(windows.map((w) => w.end))!
          deps.onActivitySynced?.(user, '*', new Date(start), new Date(end))
        }
        res.json({ result, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<ParamsDictionary, ActivityWatchSyncStatusResponse>(
    '/activitywatch/status',
    authMiddleware,
    async (req, res) => {
      const user = req.user!

      try {
        const states = await deps.getActivityWatchSyncStates(user)
        res.json({ states, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.post<ParamsDictionary, MediaSyncResponse, SyncMediaBody>(
    '/media',
    authMiddleware,
    validateBody(syncMediaBodySchema),
    async (req, res) => {
      const user = req.user!
      const { plays, device_name } = req.body

      try {
        const result = await deps.storeMediaPlays(user, plays, device_name)
        const start = minOf(plays.map((p) => Date.parse(p.started_at)))
        const end = maxOf(plays.map((p) => Date.parse(p.ended_at)))
        if (start !== undefined && end !== undefined) {
          deps.onActivitySynced?.(user, '*', new Date(start), new Date(end))
        }
        res.json({ result, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  // Strava sync endpoints (fire-and-forget 202 pattern)
  router.post<ParamsDictionary, StravaSyncResponse, SyncStravaBody>(
    '/strava',
    authMiddleware,
    validateBody(syncStravaBodySchema),
    async (req, res) => {
      const user = req.user!
      const { full_resync } = req.body

      try {
        const result = await deps.syncStrava(user, { fullResync: full_resync })
        res.status(202).json({ result, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<ParamsDictionary, StravaSyncStatusResponse>(
    '/strava/status',
    authMiddleware,
    async (req, res) => {
      const user = req.user!

      try {
        const states = await deps.getStravaSyncStates(user)
        const queue = deps.getStravaQueueStatus ? await deps.getStravaQueueStatus() : undefined
        res.json({ queue, states, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.delete<Record<string, never>, SyncResponse, unknown, SyncStateResetQuery>(
    '/strava/state',
    authMiddleware,
    validateQuery(syncStateResetQuerySchema),
    async (req, res) => {
      const user = req.user!

      try {
        await deps.resetStravaSyncState(user, resetDataType(req.query))
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  // Gravl sync endpoints (synchronous like RescueTime: a run is a few requests)
  router.post<ParamsDictionary, GravlSyncResponse, SyncGravlBody>(
    '/gravl',
    authMiddleware,
    validateBody(syncGravlBodySchema),
    async (req, res) => {
      const user = req.user!
      const { full_resync, start_date } = req.body
      if (!deps.syncGravl) {
        return res.status(400).json({ error: 'Gravl integration is not available', success: false })
      }

      try {
        const result = await deps.syncGravl(user, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })
        res.json({ result, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<ParamsDictionary, GravlSyncStatusResponse>('/gravl/status', authMiddleware, async (req, res) => {
    const user = req.user!
    try {
      const states = deps.getGravlSyncStates ? await deps.getGravlSyncStates(user) : []
      res.json({ states, success: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      res.status(500).json({ error: message, success: false })
    }
  })

  router.delete<ParamsDictionary, SyncResponse>('/gravl/state', authMiddleware, async (req, res) => {
    const user = req.user!
    try {
      await deps.resetGravlSyncState?.(user)
      res.json({ success: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      res.status(500).json({ error: message, success: false })
    }
  })

  mountProviderSyncRoutes<SyncWithingsBody, WithingsSyncResponse, WithingsSyncStatusResponse>(
    router,
    authMiddleware,
    'withings',
    {
      reset: deps.resetWithingsSyncState,
      start: async (user, { full_resync, start_date }) => {
        const result = await deps.syncWithings(user, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })
        return result
          ? { body: { result, success: result.status === 'success' }, code: 200 }
          : { body: { error: 'Withings is not connected', success: false }, code: 400 }
      },
      status: async (user) => ({ ...(await deps.getWithingsSyncStatus(user)), success: true }),
      validateStart: validateBody(syncWithingsBodySchema),
    },
  )

  router.post<Record<string, never>, HomeAssistantSyncResponse, SyncHomeAssistantBody>(
    '/home-assistant',
    authMiddleware,
    validateBody(syncHomeAssistantBodySchema),
    async (req, res) => {
      const user = req.user!
      const { full_resync, start_date } = req.body
      if (!deps.syncHomeAssistant) {
        return res.status(400).json({ error: 'Home Assistant integration is not available', success: false })
      }

      try {
        const result = await deps.syncHomeAssistant(user, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })
        res.json({ result, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<Record<string, never>, HomeAssistantSyncStatusResponse>(
    '/home-assistant/status',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      try {
        const states = deps.getHomeAssistantSyncStates ? await deps.getHomeAssistantSyncStates(user) : []
        res.json({ states, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.delete<Record<string, never>, SyncResponse>(
    '/home-assistant/state',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      try {
        await deps.resetHomeAssistantSyncState?.(user)
        res.json({ success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.post<Record<string, never>, WeatherSyncResponse, SyncWeatherBody>(
    '/weather',
    authMiddleware,
    validateBody(syncWeatherBodySchema),
    async (req, res) => {
      const user = req.user!
      const { full_resync, start_date } = req.body
      if (!deps.syncWeather) {
        return res.status(400).json({ error: 'Weather integration is not available', success: false })
      }

      try {
        const result = await deps.syncWeather(user, {
          fullResync: full_resync,
          startDate: start_date ? new Date(start_date) : undefined,
        })
        res.json({ result, success: result.status === 'success' })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.get<Record<string, never>, WeatherSyncStatusResponse>(
    '/weather/status',
    authMiddleware,
    async (req, res) => {
      const user = req.user!
      try {
        const states = deps.getWeatherSyncStates ? await deps.getWeatherSyncStates(user) : []
        res.json({ states, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  router.delete<Record<string, never>, SyncResponse>('/weather/state', authMiddleware, async (req, res) => {
    const user = req.user!
    try {
      await deps.resetWeatherSyncState?.(user)
      res.json({ success: true })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      res.status(500).json({ error: message, success: false })
    }
  })

  mountProviderSyncRoutes<unknown, DropboxSyncResponse, DropboxSyncStatusResponse>(
    router,
    authMiddleware,
    'dropbox',
    {
      reset: async (user) => deps.resetDropboxSyncState?.(user),
      start: async (user) =>
        deps.startDropboxSync
          ? { body: { status: await deps.startDropboxSync(user), success: true }, code: 202 }
          : { body: { error: 'Dropbox integration is not available', success: false }, code: 400 },
      status: async (user) => ({
        states: deps.getDropboxSyncStates ? await deps.getDropboxSyncStates(user) : [],
        success: true,
      }),
    },
  )

  mountProviderSyncRoutes<unknown, NextcloudSyncResponse, NextcloudSyncStatusResponse>(
    router,
    authMiddleware,
    'nextcloud',
    {
      reset: async (user) => deps.resetNextcloudSyncState?.(user),
      start: async (user) =>
        deps.startNextcloudSync
          ? { body: { status: await deps.startNextcloudSync(user), success: true }, code: 202 }
          : { body: { error: 'Nextcloud integration is not available', success: false }, code: 400 },
      status: async (user) => ({
        states: deps.getNextcloudSyncStates ? await deps.getNextcloudSyncStates(user) : [],
        success: true,
      }),
    },
  )

  mountProviderSyncRoutes<unknown, WahooSyncResponse, WahooSyncStatusResponse>(
    router,
    authMiddleware,
    'wahoo',
    {
      reset: async (user) => deps.resetWahooSyncState?.(user),
      start: async (user) =>
        deps.startWahooSync
          ? { body: { status: await deps.startWahooSync(user), success: true }, code: 202 }
          : { body: { error: 'Wahoo integration is not available', success: false }, code: 400 },
      status: async (user) => {
        const states = deps.getWahooSyncStates ? await deps.getWahooSyncStates(user) : []
        const history = await deps.getWahooHistory?.(user)
        return {
          states,
          success: true,
          ...(history ? serializeWahooHistory(history) : {}),
        }
      },
    },
  )

  // Get pending outbound sync entries for the Android app to write to Health Connect
  router.get<ParamsDictionary, OutboundSyncResponse>('/outbound', authMiddleware, async (req, res) => {
    const user = req.user!

    try {
      const { entries, total_pending } = await deps.getPendingOutboundSync(user)
      const data = entries.map((e) => ({
        ...e,
        created_at: e.created_at.toISOString(),
        synced_at: e.synced_at?.toISOString(),
      }))
      res.json({ data, success: true, total_pending })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unknown error'
      res.status(500).json({ error: message, success: false })
    }
  })

  // Acknowledge that outbound sync entries were written to Health Connect
  router.post<ParamsDictionary, OutboundSyncAckResponse, OutboundSyncAckBody>(
    '/outbound/ack',
    authMiddleware,
    validateBody(outboundSyncAckBodySchema),
    async (req, res) => {
      const user = req.user!
      const { entries } = req.body

      try {
        let acknowledged = 0
        for (const entry of entries) {
          const ok = await deps.ackOutboundSync(user, entry.id, entry.hc_record_id)
          if (ok) acknowledged++
        }
        res.json({ acknowledged, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  // Report sync failures from the Android app (best-effort)
  router.post<ParamsDictionary, OutboundSyncFailResponse, OutboundSyncFailBody>(
    '/outbound/fail',
    authMiddleware,
    validateBody(outboundSyncFailBodySchema),
    async (req, res) => {
      const user = req.user!
      const { entries } = req.body

      try {
        let reported = 0
        for (const entry of entries) {
          const result = await deps.reportSyncFailure(user, entry.id, entry.reason)
          if (result.fail_count > 0) reported++
        }
        res.json({ reported, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  // Re-queue a failed or synced outbound sync entry for retry
  router.post<ParamsDictionary, OutboundSyncRequeueResponse, OutboundSyncRequeueBody>(
    '/outbound/requeue',
    authMiddleware,
    validateBody(outboundSyncRequeueBodySchema),
    async (req, res) => {
      const user = req.user!
      const { id } = req.body

      try {
        const requeued = await deps.requeueOutboundSync(user, id)
        res.json({ requeued, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  // Get outbound sync history including completed and failed entries
  router.get<Record<string, never>, OutboundSyncResponse, unknown, OutboundSyncHistoryQuery>(
    '/outbound/history',
    authMiddleware,
    validateQuery(outboundSyncHistoryQuerySchema),
    async (req, res) => {
      const user = req.user!

      try {
        const entries = await deps.getOutboundSyncHistory(user, req.query.limit)
        const data = entries.map((e) => ({
          ...e,
          created_at: e.created_at.toISOString(),
          synced_at: e.synced_at?.toISOString(),
        }))
        res.json({ data, success: true })
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Unknown error'
        res.status(500).json({ error: message, success: false })
      }
    },
  )

  // Health Connect deletions endpoint
  router.post<ParamsDictionary, SyncResponse, HealthConnectDeletionsBody>(
    '/deletions',
    authMiddleware,
    validateBody(healthConnectDeletionsBodySchema),
    async (req, res) => {
      const { data } = req.body
      const user = req.user!

      const deleted = await deps.deleteHealthConnectRecords(user, data)
      res.json({ message: `Deleted ${deleted} records`, success: true })
    },
  )

  // Generic Health Connect sync endpoint - MUST be defined AFTER specific routes
  router.post<{ recordType: string }, SyncResponse, HealthConnectSyncBody>(
    '/:recordType',
    authMiddleware,
    validateBody(healthConnectSyncBodySchema),
    async (req, res) => {
      const { recordType } = req.params
      const { data } = req.body

      const records = Array.isArray(data) ? data : [data]
      const user = req.user!

      const { arrivals, rejected } = (await deps.processHealthConnectBatch(user, recordType, records)) ?? {
        arrivals: [],
        rejected: [],
      }
      if (arrivals.length > 0) deps.onSourceArrivals?.(user, arrivals)
      if (rejected.length > 0) await deps.onImplausibleValues?.(user, recordType, rejected)

      deps.onActivitySynced?.(user, '*', new Date(Date.now() - 86400000), new Date())

      // HR ingestion: defer calorie computation off the request path.
      // Initial Android sync uploads weeks of HR data in 50-sample chunks;
      // running the full compute (HR fetch, weight/VO2 lookup, per-minute
      // formula, per-point outbound-sync enqueue, gap-fill) inline here
      // turns each chunk into a multi-second request.
      if (recordType === 'HeartRateRecord' && records.length > 0) {
        // Drop NaN here — a malformed timestamp string would propagate to
        // Math.min/max and then to new Date(NaN).toISOString(), throwing
        // RangeError out of the request handler.
        const timestamps = records
          .flatMap((r) => {
            const samples = r.samples as Array<{ time: string }> | undefined
            if (samples) return samples.map((s) => new Date(s.time).getTime())
            const t = r.startTime || r.time
            return t ? [new Date(t as string).getTime()] : []
          })
          .filter((t) => !Number.isNaN(t))
        if (timestamps.length > 0) {
          const start = new Date(minOf(timestamps) ?? 0)
          const end = new Date(maxOf(timestamps) ?? 0)
          if (deps.enqueueCalorieComputation) {
            await deps.enqueueCalorieComputation(user, start, end)
          } else {
            // No queue (e.g., pg-boss disabled in dev/test). Fire-and-forget
            // so the response isn't blocked. triggerCalorieComputation never throws.
            void deps.triggerCalorieComputation(user, start, end)
          }
        }
      }

      res.json({ success: true })
    },
  )

  return router
}
