/**
 * Fetches scrobbles from Last.fm and stores them in two places:
 *   - raw_records (kept for sync dedup and as the data source for the
 *     `scrobble` condition in deduction rules)
 *   - activities with activity_type='music_scrobble', so scrobbles can be
 *     queried, charted, and broken down by artist via the unified activity
 *     pipeline. These are excluded from the main activity-column timeline
 *     rendering (see EXCLUDED_ACTIVITY_SOURCES on the frontend) and rendered
 *     separately on the music staff track.
 */

import { subDays } from 'date-fns'

import { getSyncState, upsertSyncState } from '../../db/index.ts'
import { defaultScrobbleStoreDeps, storeScrobbles } from '../../services/scrobbles.ts'
import { lastfmClient } from './client.ts'

/** Default start date for historical sync (30 days back) */
export const DEFAULT_SYNC_HISTORY_DAYS = 30

/**
 * Last.fm's error codes that are the user's to fix: 17, a private profile. Every other code on a
 * 401/403 (10 and 26, an invalid or suspended key; 29; "Pro Required" since 2026-12-01) is about
 * the server's own API key, an admin's problem, so the user is not told to reconnect.
 */
const USER_AUTH_ERRORS = new Set([17])

interface LastFmErrorResponse {
  status?: unknown
  data?: { error?: unknown; message?: unknown }
}

const lastFmResponseOf = (error: unknown): LastFmErrorResponse | undefined =>
  (error as { response?: LastFmErrorResponse } | null)?.response

export const isLastFmAuthFailure = (error: unknown): boolean => {
  const response = lastFmResponseOf(error)
  if (response?.status !== 401 && response?.status !== 403) return false
  return USER_AUTH_ERRORS.has(Number(response.data?.error))
}

/** Last.fm's own message (such as "Pro Required…") when it gave one, else the error's. */
export const lastFmErrorMessage = (error: unknown): string => {
  const message = lastFmResponseOf(error)?.data?.message
  if (typeof message === 'string' && message.trim() !== '') return message
  return error instanceof Error ? error.message : 'Unknown error'
}

export interface LastFmSyncResult {
  scrobbles_processed: number
  status: 'success' | 'skipped' | 'error'
  error?: string
}

export const syncLastFmData = async (
  user: string,
  apiKey: string,
  username: string,
  options: { fullResync?: boolean; startDate?: Date } = {},
): Promise<LastFmSyncResult> => {
  const dataType = 'scrobbles'

  const syncState = await getSyncState(user, 'lastfm', dataType)

  const end = new Date()
  let start: Date

  if (options.fullResync || !syncState?.last_sync_time) {
    start = options.startDate || subDays(end, DEFAULT_SYNC_HISTORY_DAYS)
  } else {
    start = syncState.last_sync_time
  }

  await upsertSyncState(user, {
    data_type: dataType,
    provider: 'lastfm',
    status: 'syncing',
    sync_start_date: start,
  })

  try {
    const client = lastfmClient(apiKey)
    const scrobbles = await client.getRecentTracks(username, start, end)

    await storeScrobbles(defaultScrobbleStoreDeps, user, scrobbles)

    await upsertSyncState(user, {
      data_type: dataType,
      last_sync_time: end,
      provider: 'lastfm',
      status: 'idle',
    })

    return {
      scrobbles_processed: scrobbles.length,
      status: 'success',
    }
  } catch (error: unknown) {
    const errorMessage = lastFmErrorMessage(error)
    const statusCode = lastFmResponseOf(error)?.status

    await upsertSyncState(user, {
      auth_failed_at: isLastFmAuthFailure(error) ? new Date() : undefined,
      data_type: dataType,
      error_message: `${errorMessage}${typeof statusCode === 'number' ? ` (HTTP ${statusCode})` : ''}`,
      provider: 'lastfm',
      status: 'error',
    })

    return {
      error: errorMessage,
      scrobbles_processed: 0,
      status: 'error',
    }
  }
}
