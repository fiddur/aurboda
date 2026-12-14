/**
 * One sync-state row, `provider = 'gravl'`, `data_type = 'workouts'`. Each run
 * lists workouts in a window, removes our Health Connect copy of the `External`
 * round-trips and the empty import of set-less workouts, fetches every real
 * workout's detail (the list has no sets) and hands it to the processor. An
 * `External` workout whose summary says sets may have been logged onto it is
 * fetched too, and the processor decides.
 *
 * Windows: 90 days on the first run or a full resync; otherwise from two days
 * before the last successful sync, because Gravl workouts get edited after the
 * fact (a forgotten set, a corrected weight). Re-processing is idempotent.
 * The window is listed in 30-day chunks, each paged until a page comes back
 * empty: Gravl's list has been seen to report `hasNextPage: false` while the
 * window still held workouts, and to return workouts outside `StartDate`
 * (#1139). Each workout is handled once per run however often it is listed.
 *
 * Rate limits: 100 requests per 15 minutes per app + user. One run costs
 * a couple of list pages per chunk (the last one empty) plus one detail fetch
 * per workout, so it fits comfortably; on a 429 the state records
 * `retry_after` and `last_sync_time` is NOT advanced, so the next run
 * re-covers the same window.
 */

import type { GravlSyncResult } from '@aurboda/api-spec'

import { addHours, addMinutes, addSeconds, isFuture, min, subDays } from 'date-fns'

import type { SyncState } from '../../db/types.ts'
import type { GravlClient } from './client.ts'
import type { GravlProcessOutcome } from './process.ts'
import type { GravlWorkoutDetail } from './types.ts'

import {
  findDeletedActivityByExternalId,
  getAllSyncStates,
  getSyncState,
  upsertSyncState,
} from '../../db/index.ts'
import { auditError, auditInfo } from '../../services/audit-log.ts'
import { gravlWorkoutExternalId } from '../../services/source-identity.ts'
import { withStaleSyncingAsIdle } from '../../services/stale-syncing.ts'
import { isGravlAuthFailure, isGravlRateLimit } from './client.ts'
import {
  isExternalWorkout,
  isStrengthWorkout,
  mayCarryLoggedSets,
  processGravlWorkout,
  removeExternalGravlWorkout,
  retractEmptyGravlImport,
} from './process.ts'

export const GRAVL_PROVIDER = 'gravl'
export const GRAVL_DATA_TYPE = 'workouts'

/** Days fetched on the first sync / a full resync. */
export const DEFAULT_SYNC_HISTORY_DAYS = 90
/** Days re-fetched before the last sync to pick up edited workouts. */
const OVERLAP_DAYS = 2

/** Longest date range asked of Gravl's list in one go. */
const LIST_CHUNK_DAYS = 30

/** Hold when Gravl sends no Retry-After (minutes). */
const RATE_LIMIT_FALLBACK_MINUTES = 5

export interface GravlSyncDeps {
  auditError: typeof auditError
  auditInfo: typeof auditInfo
  findDeletedActivityByExternalId: typeof findDeletedActivityByExternalId
  getSyncState: typeof getSyncState
  now: () => Date
  processWorkout: (user: string, detail: GravlWorkoutDetail) => Promise<GravlProcessOutcome>
  removeExternalWorkout: (user: string, workoutId: string) => Promise<'removed' | 'skipped'>
  retractEmptyImport: (user: string, workoutId: string) => Promise<'removed' | 'skipped'>
  upsertSyncState: typeof upsertSyncState
}

const defaultDeps = (): GravlSyncDeps => ({
  auditError,
  auditInfo,
  findDeletedActivityByExternalId,
  getSyncState,
  now: () => new Date(),
  processWorkout: (user, detail) => processGravlWorkout(user, detail),
  removeExternalWorkout: (user, workoutId) => removeExternalGravlWorkout(user, workoutId),
  retractEmptyImport: (user, workoutId) => retractEmptyGravlImport(user, workoutId),
  upsertSyncState,
})

export const isRateLimited = (state: SyncState | null): boolean =>
  !!state?.retry_after && state.status === 'rate_limited' && isFuture(state.retry_after)

export const calculateRetryAfter = (now: Date, retryAfterSeconds?: number): Date =>
  retryAfterSeconds !== undefined && retryAfterSeconds > 0
    ? addSeconds(now, retryAfterSeconds)
    : addMinutes(now, RATE_LIMIT_FALLBACK_MINUTES)

const emptyCounts = () => ({ activities_created: 0, activities_enriched: 0, workouts_processed: 0 })

type SyncCounts = ReturnType<typeof emptyCounts>

const countOutcome = (counts: SyncCounts, outcome: GravlProcessOutcome): void => {
  if (outcome === 'skipped' || outcome === 'removed') return
  counts.workouts_processed++
  if (outcome === 'enriched') counts.activities_enriched++
  else if (outcome === 'created') counts.activities_created++
}

const listChunks = (window: { start: Date; end: Date }): { start: Date; end: Date }[] => {
  const chunks: { start: Date; end: Date }[] = []
  // Fixed 24-hour days, so the chunk boundaries do not move with DST.
  for (let start = window.start; start < window.end; start = addHours(start, 24 * LIST_CHUNK_DAYS)) {
    chunks.push({ end: min([addHours(start, 24 * LIST_CHUNK_DAYS), window.end]), start })
  }
  return chunks
}

/**
 * List the window oldest chunk first, paging each chunk until an empty page,
 * and fetch detail for every real workout. Neither `hasNextPage` nor the
 * date filter is trusted (#1139), so a workout may be listed more than once
 * or outside its chunk; it is handled the first time only, and a page that
 * repeats the previous one ends the chunk. Throws on API failure.
 */
const processWindow = async (
  user: string,
  client: GravlClient,
  token: string,
  window: { start: Date; end: Date },
  deps: Pick<GravlSyncDeps, 'processWorkout' | 'removeExternalWorkout' | 'retractEmptyImport'>,
  counts: SyncCounts,
): Promise<void> => {
  const handled = new Set<string>()
  for (const chunk of listChunks(window)) {
    let previousPage = ''
    for (let page = 1; ; page++) {
      const listed = await client.listWorkouts(token, { endDate: chunk.end, page, startDate: chunk.start })
      // A page identical to the one before it also ends the chunk, so a list that
      // ignored the page number cannot page until the 429. A page that merely repeats
      // workouts handled in an earlier chunk does not: the next page may be new.
      const pageKey = listed.items.map((summary) => summary.id.toLowerCase()).join(',')
      if (listed.items.length === 0 || pageKey === previousPage) break
      previousPage = pageKey
      for (const summary of listed.items) {
        const key = summary.id.toLowerCase()
        if (handled.has(key)) continue
        handled.add(key)
        if (isExternalWorkout(summary) && !mayCarryLoggedSets(summary)) {
          await deps.removeExternalWorkout(user, summary.id)
          continue
        }
        if (!isStrengthWorkout(summary)) {
          await deps.retractEmptyImport(user, summary.id)
          continue
        }
        const detail = await client.getWorkout(token, summary.id)
        countOutcome(counts, await deps.processWorkout(user, detail))
      }
    }
  }
}

/**
 * Sync Gravl workouts for a user. Resolves credentials through the client
 * (OAuth grant first, personal token second) and returns a typed result the
 * REST route and MCP tool pass straight through.
 */
export const syncGravlWorkouts = async (
  user: string,
  client: GravlClient,
  options: { fullResync?: boolean; startDate?: Date } = {},
  deps: GravlSyncDeps = defaultDeps(),
): Promise<GravlSyncResult> => {
  const state = await deps.getSyncState(user, GRAVL_PROVIDER, GRAVL_DATA_TYPE)
  if (isRateLimited(state)) {
    return { ...emptyCounts(), retry_after: state!.retry_after!.toISOString(), status: 'skipped' }
  }

  const now = deps.now()
  const start =
    options.fullResync || !state?.last_sync_time
      ? (options.startDate ?? subDays(now, DEFAULT_SYNC_HISTORY_DAYS))
      : subDays(state.last_sync_time, OVERLAP_DAYS)

  await deps.upsertSyncState(user, {
    data_type: GRAVL_DATA_TYPE,
    provider: GRAVL_PROVIDER,
    status: 'syncing',
    sync_start_date: start,
  })

  const counts = emptyCounts()
  try {
    const token = await client.getAccessToken(user)
    await processWindow(user, client, token, { end: now, start }, deps, counts)

    await deps.upsertSyncState(user, {
      data_type: GRAVL_DATA_TYPE,
      error_message: undefined,
      last_sync_time: now,
      provider: GRAVL_PROVIDER,
      retry_after: undefined,
      status: 'idle',
    })
    deps.auditInfo(user, 'sync', 'Gravl sync complete', counts)
    return { ...counts, status: 'success' }
  } catch (error) {
    if (isGravlRateLimit(error)) {
      const retryAfter = calculateRetryAfter(now, error.retryAfterSeconds)
      await deps.upsertSyncState(user, {
        data_type: GRAVL_DATA_TYPE,
        error_message: 'Rate limited by Gravl API',
        provider: GRAVL_PROVIDER,
        retry_after: retryAfter,
        status: 'rate_limited',
      })
      return { ...counts, retry_after: retryAfter.toISOString(), status: 'rate_limited' }
    }

    const message = error instanceof Error ? error.message : String(error)
    const authFailed = isGravlAuthFailure(error)
    await deps.upsertSyncState(user, {
      auth_failed_at: authFailed ? now : undefined,
      data_type: GRAVL_DATA_TYPE,
      error_message: authFailed ? `Gravl rejected the token: ${message}` : message,
      provider: GRAVL_PROVIDER,
      status: 'error',
    })
    deps.auditError(user, 'sync', 'Gravl sync failed', { error: message })
    return { ...counts, error: message, status: 'error' }
  }
}

/**
 * Fetch and store one workout by id — the enrichment path taken when Health
 * Connect delivers a Gravl session (#1080). Throws on API failure so the
 * queue can retry; returns 'removed' when the workout turned out to be an
 * external round-trip or set-less and our row for it was dropped, and 'skipped'
 * either while a rate-limit hold is in force (the next poll re-covers the
 * workout) or when the row is tombstoned for any reason other than being the
 * empty import of a set-less workout.
 */
export const enrichGravlWorkout = async (
  user: string,
  client: GravlClient,
  workoutId: string,
  deps: Pick<
    GravlSyncDeps,
    'auditInfo' | 'findDeletedActivityByExternalId' | 'getSyncState' | 'processWorkout'
  > = defaultDeps(),
): Promise<GravlProcessOutcome> => {
  const state = await deps.getSyncState(user, GRAVL_PROVIDER, GRAVL_DATA_TYPE)
  if (isRateLimited(state)) {
    deps.auditInfo(user, 'sync', 'Gravl enrichment skipped - rate limited', { workout_id: workoutId })
    return 'skipped'
  }
  // A tombstone blocks re-insert, so for a row we deliberately removed (an
  // External round-trip's copy, a Health Connect session the user deleted)
  // the detail request is not spent here; sets logged onto an External
  // session later arrive with the poll. The empty import of a set-less
  // workout is the exception: the user may have logged its sets since, and
  // processing restores the row when they have.
  const tombstone = await deps.findDeletedActivityByExternalId(
    user,
    'gravl',
    gravlWorkoutExternalId(workoutId),
  )
  const sets = tombstone?.data?.sets
  if (tombstone && !(Array.isArray(sets) && sets.length === 0)) {
    deps.auditInfo(user, 'sync', 'Gravl enrichment skipped - row is tombstoned', { workout_id: workoutId })
    return 'skipped'
  }
  const token = await client.getAccessToken(user)
  const detail = await client.getWorkout(token, workoutId)
  return deps.processWorkout(user, detail)
}

export const getGravlSyncStates = async (user: string) => {
  const states = withStaleSyncingAsIdle(await getAllSyncStates(user, GRAVL_PROVIDER), new Date())
  return states.map((s) => ({
    error_message: s.error_message ?? null,
    last_sync_time: s.last_sync_time?.toISOString() ?? null,
    provider: GRAVL_PROVIDER,
    retry_after: s.retry_after?.toISOString() ?? null,
    // Same folding as the shared transform in api/sync-setup.ts, so the web's
    // sync bar flags a hold the way it flags any other provider's error.
    status: s.status === 'rate_limited' ? ('error' as const) : (s.status ?? 'idle'),
  }))
}

export const resetGravlSyncState = async (user: string): Promise<void> => {
  await upsertSyncState(user, {
    data_type: GRAVL_DATA_TYPE,
    error_message: undefined,
    provider: GRAVL_PROVIDER,
    retry_after: undefined,
    status: 'idle',
  })
}
