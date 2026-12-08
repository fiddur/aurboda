import type {
  GarminDataSource,
  GarminDataSources,
  GarminDataType,
  GarminHistoryStatus,
  GarminOAuthStatus,
  GarminPersonalKeyStatus,
} from '@aurboda/api-spec'

import { formatDistance } from 'date-fns'

export const KEY_EXPIRY_CHOICES = [
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 180, label: '180 days' },
  { days: 365, label: '1 year' },
] as const

export const KEY_EXPIRY_WARNING_DAYS = 14

const DAY_MS = 86_400_000

/** A local calendar date as YYYY-MM-DD. */
export const localIsoDate = (date: Date): string => {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

const dateOnlyUtcMs = (iso: string): number => Date.parse(`${iso}T00:00:00Z`)

export const addDaysToIsoDate = (iso: string, days: number): string =>
  new Date(dateOnlyUtcMs(iso) + days * DAY_MS).toISOString().slice(0, 10)

export const daysUntil = (iso: string, today: string): number =>
  Math.round((dateOnlyUtcMs(iso) - dateOnlyUtcMs(today)) / DAY_MS)

export type KeyExpiryState = 'ok' | 'warning' | 'error'

export const keyExpiryState = (
  { expires_at, refused }: { expires_at: string | null; refused: boolean },
  today: string,
): KeyExpiryState => {
  if (refused) return 'error'
  if (!expires_at) return 'ok'
  const left = daysUntil(expires_at, today)
  if (left < 0) return 'error'
  return left <= KEY_EXPIRY_WARNING_DAYS ? 'warning' : 'ok'
}

/** The API answers a string, or field errors from validation. */
export const connectErrorText = (error: unknown): string =>
  typeof error === 'string' && error ? error : 'Check the key and the expiry date'

export interface GarminConnectionFlags {
  isConnected: boolean
  sessionConnected: boolean
  personalKey: GarminPersonalKeyStatus | undefined
  /** A key and no login: the types and details only the login serves are missing. */
  keyOnly: boolean
  oauth: GarminOAuthStatus
  /**
   * A login or a usable key (not refused, not expired): the connections the pull sync runs on.
   * Connect with Garmin only receives pushes.
   */
  canPull: boolean
}

export const NEEDS_KEY_NOTE = 'Needs a Personal API key'

/**
 * The note a data type shows for a connection that misses some of it: a key alone, or Connect with
 * Garmin alone; for a type only the key serves, that it needs one while none is connected.
 */
export const garminDataTypeNote = (
  { key_note, needs_key, push_note }: { key_note?: string; needs_key?: boolean; push_note?: string },
  { hasKey = false, keyOnly, pushOnly }: { hasKey?: boolean; keyOnly: boolean; pushOnly: boolean },
): string | undefined => {
  if (needs_key) return hasKey ? undefined : NEEDS_KEY_NOTE
  return keyOnly ? key_note : pushOnly ? push_note : undefined
}

/** A type only the key serves is listed only where a key can be connected, or one is. */
export const garminDataTypeListed = (
  { needs_key }: { needs_key?: boolean },
  personalKey: Pick<GarminPersonalKeyStatus, 'available' | 'connected'> | undefined,
): boolean => !needs_key || personalKey?.available === true || personalKey?.connected === true

const SOURCE_NOTES: Record<GarminDataSource, string> = {
  personal_key: 'Fetched with the Personal API key',
  push: 'Delivered by Connect with Garmin',
  session: 'Fetched through the Garmin login',
}

/** The line under a data type saying which connection brings it, once Connect with Garmin delivers something. */
export const garminDataTypeSourceNote = (
  type: GarminDataType,
  sources: GarminDataSources | undefined,
): string | undefined => {
  if (!sources || !Object.values(sources).includes('push')) return undefined
  const source = sources[type]
  return source ? SOURCE_NOTES[source] : undefined
}

const NO_OAUTH: GarminOAuthStatus = {
  available: false,
  connected: false,
  delivers: [],
  history: { requested_back_to: null, status: 'not_started' },
  last_received_at: null,
  needs_reconnect: false,
  permissions: [],
}

export const garminConnectionFlags = (
  settings:
    | {
        garmin_connected?: boolean
        garmin_session_connected?: boolean
        garmin_personal_key?: GarminPersonalKeyStatus
        garmin_oauth?: GarminOAuthStatus
      }
    | undefined,
  today: string = localIsoDate(new Date()),
): GarminConnectionFlags => {
  const sessionConnected = settings?.garmin_session_connected ?? false
  const personalKey = settings?.garmin_personal_key
  const keyUsable = personalKey?.connected === true && keyExpiryState(personalKey, today) !== 'error'
  return {
    canPull: sessionConnected || keyUsable,
    isConnected: settings?.garmin_connected ?? false,
    keyOnly: !sessionConnected && (personalKey?.connected ?? false),
    oauth: settings?.garmin_oauth ?? NO_OAUTH,
    personalKey,
    sessionConnected,
  }
}

export type GarminSwitchStep = 'connect' | 'wait' | 'ready'

/** Where a user with the login stands on the way to Connect with Garmin; null when there is nothing to switch. */
export const garminSwitchStep = ({
  oauth,
  sessionConnected,
}: Pick<GarminConnectionFlags, 'oauth' | 'sessionConnected'>): GarminSwitchStep | null => {
  if (!sessionConnected || (!oauth.available && !oauth.connected)) return null
  if (!oauth.connected || oauth.needs_reconnect) return 'connect'
  return oauth.last_received_at === null ? 'wait' : 'ready'
}

/** What stops arriving when the login is disconnected, given the other connections; null when the login is the only one. */
export const garminLoginOnlyData = ({
  keyConnected,
  oauthConnected,
}: {
  oauthConnected: boolean
  keyConnected: boolean
}): string[] | null => {
  if (oauthConnected && keyConnected) return ['training readiness']
  if (oauthConnected) {
    return ['training readiness', 'data from before you connected', 'syncing on demand']
  }
  if (keyConnected) return ['stress', 'the sleep stage timeline', 'training readiness']
  return null
}

export const joinList = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`

const PERMISSION_LABELS: Record<string, string> = {
  ACTIVITY_EXPORT: 'Activities',
  COURSE_IMPORT: 'Sending courses',
  HEALTH_EXPORT: 'Health data',
  HISTORICAL_DATA_EXPORT: 'Historical data',
  MCT_EXPORT: 'Cycle tracking',
  WORKOUT_IMPORT: 'Sending workouts',
}

export const garminPermissionLabel = (permission: string): string =>
  PERMISSION_LABELS[permission] ?? permission

/** The line under a Connect with Garmin connection: when Garmin last pushed, or that nothing has come yet. */
export const garminLastReceivedText = (lastReceivedAt: string | null, now: Date = new Date()): string =>
  lastReceivedAt === null
    ? 'No data received yet. Garmin sends data the next time your watch syncs.'
    : `Last data received ${formatDistance(new Date(lastReceivedAt), now, { addSuffix: true })}`

/** The words in `garminHistoryText` that link to the Garmin export import. */
export const GARMIN_EXPORT_PHRASE = 'Garmin data export'

export const GARMIN_EXPORT_IMPORT_LINK = '/data-sources/import/garmin'

/** The line under a Connect with Garmin connection on how asking Garmin for earlier data went. */
export const garminHistoryText = ({ requested_back_to, status }: GarminHistoryStatus): string => {
  const backTo = requested_back_to?.slice(0, 10) ?? null
  switch (status) {
    case 'not_started':
      return 'Aurboda will ask Garmin for your earlier data shortly.'
    case 'requesting':
      return `Asking Garmin for your earlier data${backTo ? `, back to ${backTo} so far` : ''}.`
    case 'complete':
      return `Garmin was asked for your earlier data${backTo ? ` back to ${backTo}` : ''}.`
    case 'partial':
      return `Garmin accepted requests for earlier data${backTo ? ` back to ${backTo}` : ''}, not for everything. Import your ${GARMIN_EXPORT_PHRASE} for the rest.`
    case 'unavailable':
      return `Garmin did not send data from before you connected. Import your ${GARMIN_EXPORT_PHRASE} for it.`
    case 'nothing_arrived':
      return `Garmin accepted the requests for earlier data, but none has arrived. Import your ${GARMIN_EXPORT_PHRASE} for it.`
    case 'not_shared':
      return `You did not share historical data. For your earlier data, disconnect and connect again with that option on, or import your ${GARMIN_EXPORT_PHRASE}.`
  }
}
