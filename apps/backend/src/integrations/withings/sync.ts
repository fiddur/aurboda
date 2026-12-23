/**
 * One sync-state row, `provider = 'withings'`, `data_type = 'measurements'`.
 *
 * A first sync (or a full resync) reads the last 365 days by measurement date and leaves a history cursor at the
 * start of that window; `syncWithingsHistoryStep` then walks back a year at a time, one window per call, to
 * 2009 (before any Withings account). Later syncs ask for what Withings created or changed since a day before the
 * last sync (`lastupdate`), which also catches a late-uploaded or edited measurement of any date.
 *
 * The API's value wins: a point edited in Withings replaces the stored one, a point deleted here is not brought back.
 * Withings asks for at most one poll per 10 minutes per user.
 */

import type { WithingsSyncResult } from '@aurboda/api-spec'

import { addMinutes, max, min, subDays, subMinutes } from 'date-fns'

import type { ImportWriteCounts, TimeSeriesPoint } from '../../db/index.ts'
import type { SyncState } from '../../db/types.ts'
import type { WithingsClient } from './client.ts'
import type { WithingsMeasureGroup, WithingsMeasureQuery } from './types.ts'

import {
  getAllSyncStates,
  getSyncState,
  insertTimeSeriesCounted,
  setSyncHistory,
  upsertSyncState,
} from '../../db/index.ts'
import { auditError, auditInfo } from '../../services/audit-log.ts'
import { triggerCalorieComputation } from '../../services/calorie-computation.ts'
import { withStaleSyncingAsIdle } from '../../services/stale-syncing.ts'
import { isRateLimited, rateLimitedState } from '../../services/sync-hold.ts'
import { isWithingsAuthFailure, isWithingsRateLimit, WITHINGS_PROVIDER } from './client.ts'
import { WITHINGS_MEASURE_TYPE_IDS, withingsMeasurePoints } from './process.ts'

export const WITHINGS_DATA_TYPE = 'measurements'

export const WITHINGS_DEFAULT_INTERVAL_MINUTES = 60
/** Withings' own floor for polling one user. */
export const WITHINGS_MIN_INTERVAL_MINUTES = 10

export const WITHINGS_WINDOW_DAYS = 365
export const WITHINGS_HISTORY_START = new Date('2009-01-01T00:00:00Z')
const HISTORY_DONE_VERSION = 1
const OVERLAP_DAYS = 1
/** How far back a notification may widen a sync. */
export const WITHINGS_NOTIFIED_LOOKBACK_DAYS = 30
/** Withings sends no Retry-After with its 601. */
const RATE_LIMIT_HOLD_MINUTES = 10
/** Calories are recomputed for at most this many days of newly written body measurements. */
const CALORIE_RECOMPUTE_DAYS = 30

export interface WithingsSyncDeps {
  auditError: typeof auditError
  auditInfo: typeof auditInfo
  getSyncState: (user: string, provider: string, dataType: string) => Promise<SyncState | null>
  now: () => Date
  /** Fired with the span of a batch that wrote anything; the default recomputes calories, which weight feeds. */
  onWritten: (user: string, start: Date, end: Date) => Promise<void>
  setSyncHistory: typeof setSyncHistory
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  writePoints: (user: string, points: TimeSeriesPoint[]) => Promise<ImportWriteCounts>
}

export const defaultWithingsSyncDeps = (): WithingsSyncDeps => ({
  auditError,
  auditInfo,
  getSyncState,
  now: () => new Date(),
  onWritten: async (user, start, end) => {
    const from = max([start, subDays(new Date(), CALORIE_RECOMPUTE_DAYS)])
    if (from < end) await triggerCalorieComputation(user, from, end)
  },
  setSyncHistory,
  upsertSyncState,
  writePoints: (user, points) => insertTimeSeriesCounted(user, points),
})

const unix = (date: Date): number => Math.floor(date.getTime() / 1000)

const rangeQuery = (start: Date, end: Date): WithingsMeasureQuery => ({
  enddate: unix(end),
  startdate: unix(start),
})

export interface WithingsSyncOptions {
  fullResync?: boolean
  startDate?: Date
  /** The range a notification named: it may widen an incremental sync, clamped to the last 30 days. */
  notifiedWindow?: { start: Date; end: Date }
}

interface Counts {
  groups_processed: number
  points_written: number
}

/** The measurement times a sync wrote, earliest to latest. */
export interface WrittenSpan {
  from: Date
  to: Date
}

/** The sync's result, with the span it wrote when it wrote anything; the span stays off the wire. */
export type WithingsMeasurementsSync = WithingsSyncResult & { written?: WrittenSpan }

interface Written extends Counts {
  written?: WrittenSpan
}

const fetchAndWrite = async (
  user: string,
  client: WithingsClient,
  query: WithingsMeasureQuery,
  deps: WithingsSyncDeps,
): Promise<Written> => {
  const token = await client.getAccessToken(user)
  const groups: WithingsMeasureGroup[] = await client.getMeasureGroups(
    token,
    query,
    WITHINGS_MEASURE_TYPE_IDS,
  )
  const points = withingsMeasurePoints(groups)
  if (points.length === 0) return { groups_processed: groups.length, points_written: 0 }
  const { written } = await deps.writePoints(user, points)
  if (written === 0) return { groups_processed: groups.length, points_written: 0 }
  const times = points.map((point) => point.time)
  const span = { from: min(times), to: max(times) }
  await deps.onWritten(user, span.from, span.to)
  return { groups_processed: groups.length, points_written: written, written: span }
}

/** The incremental query: changes since a day before the last sync, back to the notified start when earlier. */
export const incrementalQuery = (
  lastSync: Date,
  now: Date,
  notified?: { start: Date; end: Date },
): WithingsMeasureQuery => {
  const since = subDays(lastSync, OVERLAP_DAYS)
  if (!notified) return { lastupdate: unix(since) }
  const floor = subDays(now, WITHINGS_NOTIFIED_LOOKBACK_DAYS)
  const notifiedStart = min([max([notified.start, floor]), now])
  return { lastupdate: unix(min([since, notifiedStart])) }
}

const recordFailure = async (
  user: string,
  error: unknown,
  now: Date,
  deps: WithingsSyncDeps,
  counts: Counts,
): Promise<WithingsSyncResult> => {
  if (isWithingsRateLimit(error)) {
    const retryAfter = addMinutes(now, RATE_LIMIT_HOLD_MINUTES)
    await deps.upsertSyncState(user, {
      data_type: WITHINGS_DATA_TYPE,
      provider: WITHINGS_PROVIDER,
      ...rateLimitedState(retryAfter, 'Rate limited by the Withings API'),
    })
    return { ...counts, retry_after: retryAfter.toISOString(), status: 'rate_limited' }
  }
  const message = error instanceof Error ? error.message : String(error)
  const authFailed = isWithingsAuthFailure(error)
  await deps.upsertSyncState(user, {
    auth_failed_at: authFailed ? now : undefined,
    data_type: WITHINGS_DATA_TYPE,
    error_message: authFailed ? `Withings rejected the token: ${message}` : message,
    provider: WITHINGS_PROVIDER,
    status: 'error',
  })
  deps.auditError(user, 'sync', 'Withings sync failed', { error: message })
  return { ...counts, error: message, status: 'error' }
}

export const syncWithingsMeasurements = async (
  user: string,
  client: WithingsClient,
  options: WithingsSyncOptions = {},
  deps: WithingsSyncDeps = defaultWithingsSyncDeps(),
): Promise<WithingsMeasurementsSync> => {
  const empty: Counts = { groups_processed: 0, points_written: 0 }
  const state = await deps.getSyncState(user, WITHINGS_PROVIDER, WITHINGS_DATA_TYPE)
  if (isRateLimited(state)) {
    return { ...empty, retry_after: state!.retry_after!.toISOString(), status: 'skipped' }
  }

  const now = deps.now()
  const firstSync = options.fullResync || !state?.last_sync_time
  const windowStart = firstSync
    ? max([options.startDate ?? subDays(now, WITHINGS_WINDOW_DAYS), WITHINGS_HISTORY_START])
    : undefined
  const query =
    windowStart !== undefined
      ? rangeQuery(windowStart, now)
      : incrementalQuery(state!.last_sync_time!, now, options.notifiedWindow)

  await deps.upsertSyncState(user, {
    data_type: WITHINGS_DATA_TYPE,
    provider: WITHINGS_PROVIDER,
    status: 'syncing',
    sync_start_date: windowStart,
  })

  try {
    const { written, ...counts } = await fetchAndWrite(user, client, query, deps)
    await deps.upsertSyncState(user, {
      data_type: WITHINGS_DATA_TYPE,
      error_message: undefined,
      last_sync_time: now,
      provider: WITHINGS_PROVIDER,
      retry_after: undefined,
      status: 'idle',
    })
    if (windowStart !== undefined) {
      await deps.setSyncHistory(user, WITHINGS_PROVIDER, WITHINGS_DATA_TYPE, {
        cursor: windowStart,
        version: windowStart <= WITHINGS_HISTORY_START ? HISTORY_DONE_VERSION : null,
      })
    }
    deps.auditInfo(user, 'sync', 'Withings sync complete', { ...counts })
    return { ...counts, status: 'success', ...(written ? { written } : {}) }
  } catch (error) {
    return recordFailure(user, error, now, deps, empty)
  }
}

/**
 * Writes the history walk back where it was, which moves `updated_at` so the next try waits. `upsertSyncState`
 * would do that too, but it also clears the error and hold it is not given.
 */
const recordFailedWindow = async (
  user: string,
  error: unknown,
  state: SyncState,
  now: Date,
  deps: WithingsSyncDeps,
): Promise<void> => {
  if (isWithingsRateLimit(error)) {
    await recordFailure(user, error, now, deps, { groups_processed: 0, points_written: 0 })
    return
  }
  deps.auditError(user, 'sync', 'Withings history window failed', {
    error: error instanceof Error ? error.message : String(error),
  })
  await deps
    .setSyncHistory(user, WITHINGS_PROVIDER, WITHINGS_DATA_TYPE, {
      cursor: state.history_cursor ?? null,
      version: state.history_version ?? null,
    })
    .catch(() => undefined)
}

/**
 * One year further back of a first sync's history, when one is left and the last call to Withings for this user
 * was at least 10 minutes ago. A failed window waits as long before it is tried again. Answers what it did;
 * never throws.
 */
export const syncWithingsHistoryStep = async (
  user: string,
  client: WithingsClient,
  deps: WithingsSyncDeps = defaultWithingsSyncDeps(),
): Promise<'done' | 'advanced' | 'waiting' | 'failed'> => {
  const state = await deps.getSyncState(user, WITHINGS_PROVIDER, WITHINGS_DATA_TYPE)
  if (!state?.last_sync_time || !state.history_cursor) return 'waiting'
  if (state.history_version === HISTORY_DONE_VERSION) return 'done'
  if (isRateLimited(state) || state.status === 'syncing') return 'waiting'
  const now = deps.now()
  if (state.updated_at && state.updated_at > subMinutes(now, WITHINGS_MIN_INTERVAL_MINUTES)) return 'waiting'

  const end = state.history_cursor
  const start = max([subDays(end, WITHINGS_WINDOW_DAYS), WITHINGS_HISTORY_START])
  try {
    const { groups_processed, points_written } = await fetchAndWrite(
      user,
      client,
      rangeQuery(start, end),
      deps,
    )
    const counts = { groups_processed, points_written }
    const done = start <= WITHINGS_HISTORY_START
    await deps.setSyncHistory(user, WITHINGS_PROVIDER, WITHINGS_DATA_TYPE, {
      cursor: start,
      version: done ? HISTORY_DONE_VERSION : null,
    })
    deps.auditInfo(user, 'sync', 'Withings history window synced', {
      ...counts,
      from: start.toISOString(),
      to: end.toISOString(),
    })
    return done ? 'done' : 'advanced'
  } catch (error) {
    await recordFailedWindow(user, error, state, now, deps)
    return 'failed'
  }
}

export const getWithingsSyncStates = async (user: string) => {
  const states = withStaleSyncingAsIdle(await getAllSyncStates(user, WITHINGS_PROVIDER), new Date())
  return states.map((s) => ({
    error_message: s.error_message ?? null,
    last_sync_time: s.last_sync_time?.toISOString() ?? null,
    provider: WITHINGS_PROVIDER,
    retry_after: s.retry_after?.toISOString() ?? null,
    status: s.status === 'rate_limited' ? ('error' as const) : (s.status ?? 'idle'),
  }))
}

/** Idle with the error and hold cleared; the last sync time and the history walk are kept. */
export const resetWithingsSyncState = async (user: string): Promise<void> => {
  await upsertSyncState(user, {
    data_type: WITHINGS_DATA_TYPE,
    error_message: undefined,
    provider: WITHINGS_PROVIDER,
    retry_after: undefined,
    status: 'idle',
  })
}
