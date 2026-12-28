import { isAfter, subHours, subMinutes } from 'date-fns'

import type { SyncState } from '../db/types.ts'

/** Whether a rate-limit hold recorded by `rateLimitedState` is still in force. */
export const isRateLimited = (state: SyncState | null, now: Date = new Date()): boolean =>
  !!state?.retry_after && state.status === 'rate_limited' && isAfter(state.retry_after, now)

/** The sync-state fields of a pass the provider's rate limit stopped, held until `retryAfter`. */
export const rateLimitedState = (
  retryAfter: Date,
  message: string,
): Pick<SyncState, 'error_message' | 'retry_after' | 'status'> => ({
  error_message: message,
  retry_after: retryAfter,
  status: 'rate_limited',
})

/** Whether the wait a failed pass asked for is still on. A success or new credentials (`clearSyncAuthFailures`) end it. */
export const isWaitingAfterError = (state: SyncState | null, now: Date = new Date()): boolean =>
  !!state?.retry_after && state.status === 'error' && isAfter(state.retry_after, now)

const REFUSED_RETRY_HOURS = 6

/**
 * A refused key or token is tried again a few times a day, which notices one the provider accepts again.
 * New credentials clear the refusal, so they are tried at once.
 */
export const isRefusedLately = (state: SyncState | null, now: Date = new Date()): boolean =>
  !!state?.auth_failed_at &&
  !!state.updated_at &&
  isAfter(state.updated_at, subHours(now, REFUSED_RETRY_HOURS))

/** Whether the last successful sync is newer than the interval, so that the automatic sync has nothing to do yet. */
export const isSyncedWithin = (state: SyncState | null, minutes: number, now: Date = new Date()): boolean =>
  !!state?.last_sync_time && isAfter(state.last_sync_time, subMinutes(now, minutes))
