import type {
  SyncProviderType,
  SyncStateEntry,
  SyncStatusResponse,
  WahooHistoryStatus,
} from '@aurboda/api-spec'

import type { SyncState, WahooHistory } from '../db/index.ts'
import type { StravaQueueStatus } from './strava-queue.ts'

import { getWahooHistory } from '../db/index.ts'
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
  'nextcloud',
] as const satisfies readonly Exclude<SyncProviderType, 'all'>[]

export interface SyncStatus {
  states: Record<string, SyncState[]>
  strava_queue?: StravaQueueStatus
  wahoo_history?: WahooHistoryStatus
}

export interface SyncStatusDeps {
  getVisibleSyncStates: (user: string, provider: string) => Promise<SyncState[]>
  getWahooHistory: (user: string) => Promise<WahooHistory>
}

const defaultDeps: SyncStatusDeps = {
  getVisibleSyncStates: (user, provider) => getVisibleSyncStates(user, provider),
  getWahooHistory: (user) => getWahooHistory(user),
}

export const serializeWahooHistory = ({ complete, next_page }: WahooHistory): WahooHistoryStatus => ({
  history_complete: complete,
  history_next_page: next_page,
})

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
  const includeHistory = provider === 'wahoo' || (states.wahoo ?? []).length > 0
  return {
    states,
    ...(includeQueue ? { strava_queue: await stravaQueue.getStatus() } : {}),
    ...(includeHistory ? { wahoo_history: serializeWahooHistory(await deps.getWahooHistory(user)) } : {}),
  }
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

export const serializeSyncStatus = ({
  states,
  strava_queue,
  wahoo_history,
}: SyncStatus): SyncStatusResponse => ({
  states: Object.fromEntries(Object.entries(states).map(([p, rows]) => [p, rows.map(serializeSyncState)])),
  success: true,
  ...(strava_queue ? { strava_queue } : {}),
  ...(wahoo_history ? { wahoo_history } : {}),
})
