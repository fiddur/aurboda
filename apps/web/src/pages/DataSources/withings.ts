import type { WithingsSyncResponse } from '@aurboda/api-spec'

/** Why a sync did not succeed, or null when it did. */
export const withingsSyncError = ({ error, result }: WithingsSyncResponse): string | null => {
  if (result?.status === 'success') return null
  if (result?.error) return result.error
  if (result?.retry_after) {
    return `Withings' rate limit was reached; sync again after ${new Date(result.retry_after).toLocaleTimeString()}`
  }
  return error ?? 'Sync failed'
}
