import { addDays, addMinutes, isAfter, isFuture, max, subDays, subHours, subMinutes } from 'date-fns'

import type { ouraClient, OuraPageHandler } from './client.ts'

import {
  getAllSyncStates,
  getEarliestRawRecordTime,
  getOAuthToken,
  getSyncState,
  getUserSettings,
  setSyncHistory,
  type SyncState,
  upsertSyncState,
} from '../../db/index.ts'
import { triggerCalorieComputation } from '../../services/calorie-computation.ts'
import { type OuraDataType, processOuraData } from './process.ts'
import { HEART_RATE_WINDOW_DAYS } from './records.ts'

export { computeSleepMinutes, convertOuraSleepPhases, processOuraData, type OuraDataType } from './process.ts'

/**
 * Bumped when a change to what the sync stores means every data type must read its whole history again; a data type
 * whose sync state is below it runs one history pass.
 */
export const OURA_HISTORY_VERSION = 1

/** Oura holds nothing older: a history pass asks from here. */
export const OURA_HISTORY_START = new Date('2015-01-01T00:00:00Z')

export const OURA_FORBIDDEN_MESSAGE =
  'Oura did not allow this data: it is not shared with Aurboda, or the Oura membership has ended. Reconnect Oura to share it.'

/** Every Oura data type in sync order: heart rate last, since its history pass stops at the oldest data the others found. */
export const OURA_SYNC_ORDER: OuraDataType[] = [
  'dailyActivity',
  'dailyCardiovascularAge',
  'dailyReadiness',
  'dailyResilience',
  'dailySleep',
  'dailySpo2',
  'dailyStress',
  'sessions',
  'sleep',
  'tags',
  'workouts',
  'heartRate',
]

/** A sync still marked `syncing` this recently is taken to be running in another process. */
const RUNNING_SYNC_FRESHNESS_MINUTES = 15

/** A history pass that failed is tried again after this long, so a data type Oura refuses is not asked for at every tick. */
const HISTORY_RETRY_HOURS = 6

/** How many 30-day windows of heart rate history one sync walks back, so a pass never holds a scheduler tick for long. */
export const HEART_RATE_HISTORY_WINDOWS_PER_PASS = 6

/** The window every type but heart rate walks its history in. */
export const HISTORY_WINDOW_DAYS = 365

/** After its first window, a history pass other than heart rate's goes on to the next only while under this. */
export const HISTORY_PASS_BUDGET_MS = 60 * 1000

const DEFAULT_SYNC_HISTORY_DAYS = 90

/** Overlap buffer for incremental syncs to catch retroactive edits (in days). */
const INCREMENTAL_SYNC_OVERLAP_DAYS = 2

/** Backoff intervals for rate limiting (in minutes) */
const RATE_LIMIT_BACKOFF = [1, 5, 15, 60]

export const calculateRetryAfter = (retryAfterHeader?: string, attemptCount = 0): Date => {
  if (retryAfterHeader) {
    const seconds = parseInt(retryAfterHeader, 10)
    if (!isNaN(seconds)) {
      return addMinutes(new Date(), Math.ceil(seconds / 60))
    }
  }

  const backoffIndex = Math.min(attemptCount, RATE_LIMIT_BACKOFF.length - 1)
  return addMinutes(new Date(), RATE_LIMIT_BACKOFF[backoffIndex])
}

export const hasOuraToken = async (user: string): Promise<boolean> =>
  (await getOAuthToken(user, 'oura')) !== null

export const isRateLimited = (syncState: SyncState | null): boolean => {
  if (!syncState?.retry_after) return false
  return syncState.status === 'rate_limited' && isFuture(syncState.retry_after)
}

export interface SyncResult {
  data_type: OuraDataType
  records_processed: number
  status: 'success' | 'skipped' | 'error' | 'rate_limited'
  error?: string
  retry_after?: Date
}

export const needsHistoryPass = (syncState: SyncState | null): boolean =>
  (syncState?.history_version ?? 0) < OURA_HISTORY_VERSION

/**
 * Heart rate's history pass walks back to the oldest data the other types brought, so it waits for theirs. A type whose
 * pass failed does not hold it back: Oura may refuse that type for good.
 */
export const heartRateHistoryMustWait = (states: SyncState[]): boolean => {
  const byType = new Map(states.map((state) => [state.data_type, state]))
  return OURA_SYNC_ORDER.some((dataType) => {
    if (dataType === 'heartRate') return false
    const state = byType.get(dataType) ?? null
    return needsHistoryPass(state) && state?.status !== 'error'
  })
}

/** Whether the data type still owes its history pass and its last try failed within the retry time. */
export const historyFailedLately = (state: SyncState | null, now: Date): boolean =>
  needsHistoryPass(state) &&
  state?.status === 'error' &&
  state.updated_at !== undefined &&
  isAfter(state.updated_at, subHours(now, HISTORY_RETRY_HOURS))

/**
 * The data type whose history pass the scheduler runs next: the first in sync order that still needs one and did not
 * fail in the last hours. None while Oura is rate limiting the user.
 */
export const nextOuraHistoryPass = (states: SyncState[], now: Date): OuraDataType | null => {
  if (states.some(isRateLimited)) return null
  const byType = new Map(states.map((state) => [state.data_type, state]))
  return (
    OURA_SYNC_ORDER.find((dataType) => {
      const state = byType.get(dataType) ?? null
      return needsHistoryPass(state) && !historyFailedLately(state, now)
    }) ?? null
  )
}

const runningHistoryPasses = new Set<string>()

const historyPassRunningElsewhere = (syncState: SyncState | null, now: Date): boolean =>
  syncState?.status === 'syncing' &&
  syncState.updated_at !== undefined &&
  isAfter(syncState.updated_at, subMinutes(now, RUNNING_SYNC_FRESHNESS_MINUTES))

/** The span of the activities a page of sleep periods or sessions becomes, for the calorie computation. */
const activitySpanOf = (dataType: OuraDataType, records: unknown[]): { start: Date; end: Date } | null => {
  const times =
    dataType === 'sleep'
      ? (records as { bedtime_start: string; bedtime_end: string }[]).flatMap((r) => [
          new Date(r.bedtime_start),
          new Date(r.bedtime_end),
        ])
      : dataType === 'sessions'
        ? (records as { startTime: Date; endTime: Date }[]).flatMap((r) => [r.startTime, r.endTime])
        : []
  const valid = times.filter((time) => !Number.isNaN(time.getTime())).map((time) => time.getTime())
  if (valid.length === 0) return null
  return { end: new Date(Math.max(...valid)), start: new Date(Math.min(...valid)) }
}

const statusOf = (error: unknown): number | undefined =>
  (error as { response?: { status?: number } })?.response?.status

interface PassContext {
  user: string
  oura: ReturnType<typeof ouraClient>
  dataType: OuraDataType
  accessToken: string
  onPage: OuraPageHandler
}

const fetchRange = async (
  { user, oura, dataType, accessToken, onPage }: PassContext,
  start: Date,
  end: Date,
) => {
  if (dataType === 'heartRate') return oura.forEachHeartRatePage(start, end, accessToken, onPage)
  const tagMappings = dataType === 'tags' ? (await getUserSettings(user))?.tag_mappings : undefined
  return oura.forEachPage(dataType, start, end, accessToken, onPage, { tagMappings })
}

interface HistoryWalk {
  floor: Date
  windowDays: number
  mayGoOn: (walked: number) => boolean
}

/**
 * Heart rate stops at the user's oldest Oura data (never before 2015), or after one 90-day window when there is none,
 * and walks a fixed number of windows. Every other type walks back to 2015 a year at a time, for as long as the pass's
 * time budget lasts: empty years answer at once, so a short history ends in one pass.
 */
const historyWalkOf = async (ctx: PassContext, end: Date, clock: () => number): Promise<HistoryWalk> => {
  if (ctx.dataType === 'heartRate') {
    const earliest = await getEarliestRawRecordTime(ctx.user, 'oura')
    return {
      floor: earliest ? max([earliest, OURA_HISTORY_START]) : subDays(end, DEFAULT_SYNC_HISTORY_DAYS),
      mayGoOn: (walked) => walked < HEART_RATE_HISTORY_WINDOWS_PER_PASS,
      windowDays: HEART_RATE_WINDOW_DAYS,
    }
  }
  const began = clock()
  return {
    floor: OURA_HISTORY_START,
    mayGoOn: (walked) => walked === 0 || clock() - began < HISTORY_PASS_BUDGET_MS,
    windowDays: HISTORY_WINDOW_DAYS,
  }
}

/**
 * A history pass walks back from now in windows, saving how far it has come after each (which also keeps
 * `updated_at` fresh for `historyPassRunningElsewhere`), so a pass cut short continues where it stopped. A resumed
 * walk first reads the time since it last ran, which is not on its way back. Answers whether the walk has reached
 * its floor.
 */
const historyPass = async (
  ctx: PassContext,
  syncState: SyncState | null,
  end: Date,
  clock: () => number = Date.now,
): Promise<boolean> => {
  const { floor, mayGoOn, windowDays } = await historyWalkOf(ctx, end, clock)
  const resumedFrom = syncState?.history_cursor
  const markSyncedToEnd = () =>
    upsertSyncState(ctx.user, {
      data_type: ctx.dataType,
      last_sync_time: end,
      provider: 'oura',
      status: 'syncing',
    })

  if (resumedFrom) {
    const recentStart = subDays(syncState.last_sync_time ?? resumedFrom, INCREMENTAL_SYNC_OVERLAP_DAYS)
    await fetchRange(ctx, recentStart, end)
    await markSyncedToEnd()
  }

  let cursor = resumedFrom ?? end
  for (let walked = 0; mayGoOn(walked) && isAfter(cursor, floor); walked++) {
    const windowStart = max([addDays(cursor, -windowDays), floor])
    await fetchRange(ctx, windowStart, cursor)
    cursor = windowStart
    await setSyncHistory(ctx.user, 'oura', ctx.dataType, {
      cursor,
      version: syncState?.history_version ?? null,
    })
    if (walked === 0 && !resumedFrom) await markSyncedToEnd()
  }
  return !isAfter(cursor, floor)
}

const syncStart = (
  history: boolean,
  syncState: SyncState | null,
  options: { fullResync?: boolean; startDate?: Date },
  end: Date,
): Date => {
  if (history) return OURA_HISTORY_START
  if (options.fullResync || !syncState?.last_sync_time) {
    return options.startDate || subDays(end, DEFAULT_SYNC_HISTORY_DAYS)
  }
  return subDays(syncState.last_sync_time, INCREMENTAL_SYNC_OVERLAP_DAYS)
}

/** A 429 leaves the rate-limit state for the next sync to wait out; any other failure ends the data type in error. */
const failedSync = async (user: string, dataType: OuraDataType, error: unknown): Promise<SyncResult> => {
  const axiosError = error as { response?: { status?: number; headers?: Record<string, string> } }

  if (axiosError.response?.status === 429) {
    const retryAfter = calculateRetryAfter(axiosError.response.headers?.['retry-after'])
    await upsertSyncState(user, {
      data_type: dataType,
      error_message: 'Rate limited by Oura API',
      provider: 'oura',
      retry_after: retryAfter,
      status: 'rate_limited',
    })

    return {
      data_type: dataType,
      records_processed: 0,
      retry_after: retryAfter,
      status: 'rate_limited',
    }
  }

  const status = statusOf(error)
  const errorMessage =
    status === 401 || status === 403
      ? OURA_FORBIDDEN_MESSAGE
      : error instanceof Error
        ? error.message
        : 'Unknown error'
  await upsertSyncState(user, {
    data_type: dataType,
    error_message: errorMessage,
    provider: 'oura',
    status: 'error',
  })

  return {
    data_type: dataType,
    error: errorMessage,
    records_processed: 0,
    status: 'error',
  }
}

export const syncOuraDataType = async (
  user: string,
  oura: ReturnType<typeof ouraClient>,
  dataType: OuraDataType,
  accessToken: string,
  options: { fullResync?: boolean; startDate?: Date } = {},
): Promise<SyncResult> => {
  const syncState = await getSyncState(user, 'oura', dataType)

  if (isRateLimited(syncState)) {
    return {
      data_type: dataType,
      records_processed: 0,
      retry_after: syncState!.retry_after,
      status: 'skipped',
    }
  }

  const end = new Date()
  const history =
    needsHistoryPass(syncState) &&
    !(dataType === 'heartRate' && heartRateHistoryMustWait(await getAllSyncStates(user, 'oura')))
  const passKey = `${user}:${dataType}`
  if (history && (runningHistoryPasses.has(passKey) || historyPassRunningElsewhere(syncState, end))) {
    return { data_type: dataType, records_processed: 0, status: 'skipped' }
  }
  const start = syncStart(history, syncState, options, end)

  if (history) runningHistoryPasses.add(passKey)
  try {
    await upsertSyncState(user, {
      data_type: dataType,
      provider: 'oura',
      status: 'syncing',
      sync_start_date: start,
    })

    let recordsProcessed = 0
    const ctx: PassContext = {
      accessToken,
      dataType,
      onPage: async (records) => {
        await processOuraData(user, dataType, records)
        recordsProcessed += records.length
        const span = activitySpanOf(dataType, records)
        if (span) await triggerCalorieComputation(user, span.start, span.end)
      },
      oura,
      user,
    }

    const historyDone = history ? await historyPass(ctx, syncState, end) : false
    if (!history) await fetchRange(ctx, start, end)

    await upsertSyncState(user, {
      data_type: dataType,
      last_sync_time: end,
      provider: 'oura',
      status: 'idle',
    })
    if (historyDone) {
      await setSyncHistory(user, 'oura', dataType, { cursor: null, version: OURA_HISTORY_VERSION })
    }

    return {
      data_type: dataType,
      records_processed: recordsProcessed,
      status: 'success',
    }
  } catch (error: unknown) {
    return failedSync(user, dataType, error)
  } finally {
    if (history) runningHistoryPasses.delete(passKey)
  }
}

export const syncAllOuraData = async (
  user: string,
  oura: ReturnType<typeof ouraClient>,
  options: { fullResync?: boolean; startDate?: Date } = {},
): Promise<SyncResult[]> => {
  const accessToken = await oura.getAccessToken(user)
  const results: SyncResult[] = []

  for (const [index, dataType] of OURA_SYNC_ORDER.entries()) {
    const result = await syncOuraDataType(user, oura, dataType, accessToken, options)
    results.push(result)

    // Stop if we hit rate limiting to avoid more 429s
    if (result.status === 'rate_limited') {
      for (const remainingType of OURA_SYNC_ORDER.slice(index + 1)) {
        results.push({
          data_type: remainingType,
          records_processed: 0,
          retry_after: result.retry_after,
          status: 'skipped',
        })
      }
      break
    }
  }

  return results
}
