import { isAfter } from 'date-fns'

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
