import type { SyncProviderType, SyncStateEntry, SyncStatusResponse } from '@aurboda/api-spec'

import type { SyncState } from '../db/index.ts'
import type { StravaQueueStatus } from './strava-queue.ts'

import { getVisibleSyncStates } from './sync-states.ts'

export const syncStatusProviders = [
  'oura',
  'garmin',
  'strava',
  'rescuetime',
  'calendar',
  'lastfm',
  'activitywatch',
  'gravl',
  'home_assistant',
  'weather',
  'dropbox',
  'withings',
  'wahoo',
] as const satisfies readonly Exclude<SyncProviderType, 'all'>[]

export interface SyncStatus {
  states: Record<string, SyncState[]>
  strava_queue?: StravaQueueStatus
}

export interface SyncStatusDeps {
  getVisibleSyncStates: (user: string, provider: string) => Promise<SyncState[]>
}

const defaultDeps: SyncStatusDeps = {
  getVisibleSyncStates: (user, provider) => getVisibleSyncStates(user, provider),
}

export const getSyncStatus = async (
  user: string,
  provider: SyncProviderType = 'all',
  stravaQueue?: { getStatus: () => Promise<StravaQueueStatus> },
  deps: SyncStatusDeps = defaultDeps,
): Promise<SyncStatus> => {
  const providers =
    provider === 'all' ? syncStatusProviders : syncStatusProviders.filter((p) => p === provider)

  const states: Record<string, SyncState[]> = {}
  for (const p of providers) {
    states[p] = await deps.getVisibleSyncStates(user, p)
  }

  const includeQueue = stravaQueue && (provider === 'all' || provider === 'strava')
  return includeQueue ? { states, strava_queue: await stravaQueue.getStatus() } : { states }
}

const serializeSyncState = (s: SyncState): SyncStateEntry => ({
  data_type: s.data_type,
  error_message: s.error_message,
  id: s.id,
  last_sync_time: s.last_sync_time?.toISOString(),
  provider: s.provider,
  retry_after: s.retry_after?.toISOString(),
  status: s.status,
  sync_start_date: s.sync_start_date?.toISOString(),
  updated_at: s.updated_at?.toISOString(),
})

export const serializeSyncStatus = ({ states, strava_queue }: SyncStatus): SyncStatusResponse => ({
  states: Object.fromEntries(Object.entries(states).map(([p, rows]) => [p, rows.map(serializeSyncState)])),
  success: true,
  ...(strava_queue ? { strava_queue } : {}),
})
