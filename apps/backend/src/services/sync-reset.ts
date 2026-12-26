import {
  clearDropboxCursor,
  clearNextcloudFilesSeen,
  resetContactAddressbookSync,
  resetNextcloudCalendarSync,
  resetSyncState,
} from '../db/index.ts'
import { resetGravlSyncState } from '../integrations/gravl/sync.ts'
import { resetHomeAssistantSyncState } from '../integrations/home-assistant/sync.ts'
import { resetWeatherSyncState } from '../integrations/open-meteo/sync.ts'
import { resetStravaSyncState } from '../integrations/strava/sync.ts'
import { resetWithingsSyncState } from '../integrations/withings/sync.ts'

export const resettableSyncProviders = [
  'oura',
  'garmin',
  'strava',
  'gravl',
  'rescuetime',
  'calendar',
  'lastfm',
  'home_assistant',
  'weather',
  'dropbox',
  'withings',
  'wahoo',
  'nextcloud',
] as const

export type ResettableSyncProvider = (typeof resettableSyncProviders)[number]

type Reset = (user: string, dataType?: string) => Promise<void>

/**
 * Strava, Gravl and Withings set their state idle and keep the last sync time, so the next sync
 * continues from it; the others forget it, so the next sync is a first sync (Dropbox also forgets
 * its listing position, so it lists the whole folder again, and Nextcloud what it read of each calendar and address book, and
 * which activity files it has handled). Wahoo keeps which workouts it settled,
 * so a reset does not fetch them again.
 */
const resets: Record<ResettableSyncProvider, Reset> = {
  calendar: (user, dataType) => resetSyncState(user, 'calendar', dataType),
  dropbox: async (user) => {
    await resetSyncState(user, 'dropbox')
    await clearDropboxCursor(user)
  },
  garmin: (user, dataType) => resetSyncState(user, 'garmin', dataType),
  gravl: (user) => resetGravlSyncState(user),
  home_assistant: (user) => resetHomeAssistantSyncState(user),
  lastfm: (user, dataType) => resetSyncState(user, 'lastfm', dataType),
  nextcloud: async (user) => {
    await resetSyncState(user, 'nextcloud')
    await resetNextcloudCalendarSync(user)
    await resetContactAddressbookSync(user, 'nextcloud')
    await clearNextcloudFilesSeen(user)
  },
  oura: (user, dataType) => resetSyncState(user, 'oura', dataType),
  rescuetime: (user, dataType) => resetSyncState(user, 'rescuetime', dataType),
  strava: (user, dataType) => resetStravaSyncState(user, dataType),
  wahoo: (user) => resetSyncState(user, 'wahoo'),
  weather: (user) => resetWeatherSyncState(user),
  withings: (user) => resetWithingsSyncState(user),
}

/** The one reset of a provider's sync state, for both `DELETE /sync/<provider>/state` and MCP `reset_sync_state`. */
export const resetProviderSyncState = (
  user: string,
  provider: ResettableSyncProvider,
  dataType?: string,
): Promise<void> => resets[provider](user, dataType)
