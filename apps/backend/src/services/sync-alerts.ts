import {
  connectableSources,
  effectiveSyncStaleDays,
  pushedStaleAlertSources,
  type StaleAlertSourceId,
  staleAlertSourceIds,
  type UserSettingsResponse,
} from '@aurboda/api-spec'

import type { Notifier, RaiseNotificationInput } from './notifications.ts'

import { getLastSourceData, listRefusedOAuthGrants, listSyncAuthFailures } from '../db/index.ts'
import { garminKeyExpired } from '../integrations/garmin/source.ts'
import { getCentralDb } from './central-db.ts'
import { gravlConnected, homeAssistantConfigured, lastFmUserSet } from './data-sources-overview.ts'
import { getSettingsResponse } from './settings.ts'

export type SyncAlertSettings = Pick<
  UserSettingsResponse,
  | 'calendars'
  | 'dropbox_connected'
  | 'garmin_connected'
  | 'garmin_oauth'
  | 'garmin_personal_key'
  | 'garmin_session_connected'
  | 'gravl_connection'
  | 'home_assistant_entity_id'
  | 'home_assistant_token_set'
  | 'home_assistant_url'
  | 'lastfm_configured'
  | 'lastfm_username'
  | 'nextcloud_connected'
  | 'oura_connected'
  | 'rescue_time_key_set'
  | 'strava_connected'
  | 'sync_stale_days'
  | 'withings_connected'
  | 'wahoo_connected'
>

export const SYNC_STALE_LOOKBACK_GRACE_DAYS = 7

export const SYNC_ALERT_OAUTH_PROVIDERS = [
  'oura',
  'strava',
  'garmin',
  'garmin_oauth',
  'dropbox',
  'withings',
  'wahoo',
]

export interface RefusedGrant {
  provider: string
  refused_at: Date
}

export interface SyncAuthFailure {
  provider: string
  data_type: string
  auth_failed_at: Date
}

export interface StaleSource {
  source: StaleAlertSourceId
  days: number
  last_data_at: Date
}

const DAY_MS = 24 * 60 * 60 * 1000

export const sourceInfo = (source: StaleAlertSourceId) => {
  const info = connectableSources.find((entry) => entry.id === source)
  return { link: info?.path ?? '/data-sources', name: info?.name ?? source }
}

export const connectedPulledSources = (
  settings: SyncAlertSettings,
  healthBridgeDevices: number,
): Set<StaleAlertSourceId> => {
  const checks: [StaleAlertSourceId, boolean][] = [
    ['oura', settings.oura_connected],
    ['garmin', settings.garmin_connected],
    ['strava', settings.strava_connected],
    ['gravl', gravlConnected(settings)],
    ['withings', settings.withings_connected],
    ['lastfm', lastFmUserSet(settings) && settings.lastfm_configured],
    ['rescuetime', settings.rescue_time_key_set],
    ['home_assistant', homeAssistantConfigured(settings)],
    ['calendars', (settings.calendars?.length ?? 0) > 0],
    ['nextcloud', settings.nextcloud_connected],
    ['health_bridge', healthBridgeDevices > 0],
  ]
  return new Set(checks.filter(([, connected]) => connected).map(([source]) => source))
}

/** Garmin's only connection is a Personal API key that is refused or expired, which `garmin_key_expiring` covers. */
export const garminKeyCovered = (settings: SyncAlertSettings, now: Date): boolean => {
  const key = settings.garmin_personal_key
  if (!key.connected || settings.garmin_session_connected || settings.garmin_oauth.connected) return false
  const expiresAt = key.expires_at ? new Date(`${key.expires_at}T00:00:00Z`) : null
  return key.refused || garminKeyExpired(expiresAt, now)
}

const oauthSources = (settings: SyncAlertSettings): Record<string, StaleAlertSourceId | null> => ({
  dropbox: settings.dropbox_connected ? 'dropbox' : null,
  garmin: settings.garmin_session_connected ? 'garmin' : null,
  garmin_oauth: settings.garmin_oauth.connected ? 'garmin' : null,
  oura: settings.oura_connected ? 'oura' : null,
  strava: settings.strava_connected ? 'strava' : null,
  withings: settings.withings_connected ? 'withings' : null,
  wahoo: settings.wahoo_connected ? 'wahoo' : null,
})

const syncStateSources: Record<string, StaleAlertSourceId> = {
  calendar: 'calendars',
  gravl: 'gravl',
  home_assistant: 'home_assistant',
  lastfm: 'lastfm',
  nextcloud: 'nextcloud',
  rescuetime: 'rescuetime',
  withings: 'withings',
}

/** When each connected source's current refusal streak began, the earliest refusal per source. */
export const authFailureStarts = ({
  settings,
  refusedGrants,
  syncAuthFailures,
}: {
  settings: SyncAlertSettings
  refusedGrants: RefusedGrant[]
  syncAuthFailures: SyncAuthFailure[]
}): Partial<Record<StaleAlertSourceId, Date>> => {
  const connected = connectedPulledSources(settings, 0)
  const calendarNames = new Set((settings.calendars ?? []).map((calendar) => calendar.name))
  const byOAuth = oauthSources(settings)
  const starts: [StaleAlertSourceId, Date][] = [
    ...refusedGrants.flatMap(({ provider, refused_at }): [StaleAlertSourceId, Date][] => {
      const source = byOAuth[provider]
      return source ? [[source, refused_at]] : []
    }),
    ...syncAuthFailures.flatMap(({ provider, data_type, auth_failed_at }): [StaleAlertSourceId, Date][] => {
      const source = syncStateSources[provider]
      if (!source || !connected.has(source)) return []
      if (source === 'calendars' && !calendarNames.has(data_type)) return []
      return [[source, auth_failed_at]]
    }),
  ]
  const earliest: Partial<Record<StaleAlertSourceId, Date>> = {}
  for (const [source, at] of starts) {
    const current = earliest[source]
    if (!current || at < current) earliest[source] = at
  }
  return earliest
}

export const authFailedNotification = (source: StaleAlertSourceId, since: Date): RaiseNotificationInput => {
  const { link, name } = sourceInfo(source)
  return {
    body: 'Its sign-in, token or key was turned down, so nothing new arrives until you reconnect it or enter new details on its page.',
    data: { since: since.toISOString(), source },
    dedupe_key: `sync_auth_failed:${source}:${since.toISOString()}`,
    link,
    title: `${name} refused Aurboda’s sync`,
    type: 'sync_auth_failed',
  }
}

/** How far back to look for each source's last data, or null when every source has the alert off. */
export const staleLookbackSince = (settings: SyncAlertSettings, now: Date): Date | null => {
  const longest = Math.max(...Object.values(effectiveSyncStaleDays(settings.sync_stale_days)))
  if (longest <= 0) return null
  return new Date(now.getTime() - (longest + SYNC_STALE_LOOKBACK_GRACE_DAYS) * DAY_MS)
}

export const staleSources = ({
  settings,
  healthBridgeDevices,
  lastData,
  authFailing,
  now,
}: {
  settings: SyncAlertSettings
  healthBridgeDevices: number
  lastData: Partial<Record<StaleAlertSourceId, Date>>
  authFailing: Set<StaleAlertSourceId>
  now: Date
}): StaleSource[] => {
  const days = effectiveSyncStaleDays(settings.sync_stale_days)
  const connected = connectedPulledSources(settings, healthBridgeDevices)
  return staleAlertSourceIds.flatMap((source): StaleSource[] => {
    const limit = days[source]
    const last = lastData[source]
    if (limit <= 0 || !last || now.getTime() - last.getTime() < limit * DAY_MS) return []
    const needsConnection = !pushedStaleAlertSources.has(source) || source === 'health_bridge'
    if (needsConnection && !connected.has(source)) return []
    if (authFailing.has(source)) return []
    if (source === 'garmin' && garminKeyCovered(settings, now)) return []
    return [{ days: limit, last_data_at: last, source }]
  })
}

export const staleNotification = ({ source, days, last_data_at }: StaleSource): RaiseNotificationInput => {
  const { link, name } = sourceInfo(source)
  return {
    body: `Nothing new has arrived since ${last_data_at.toISOString().slice(0, 10)}. Check that it is still connected and syncing; you can change or turn off this alert on its page.`,
    data: { days, last_data_at: last_data_at.toISOString(), source },
    dedupe_key: `sync_stale:${source}:${last_data_at.toISOString()}`,
    link,
    title: `${name} has sent nothing for ${days} days`,
    type: 'sync_stale',
  }
}

export interface SyncAlertDeps {
  loadSettings: (user: string) => Promise<SyncAlertSettings>
  countHealthBridgeDevices: (user: string) => Promise<number>
  listRefusedGrants: (user: string) => Promise<RefusedGrant[]>
  listSyncAuthFailures: (user: string) => Promise<SyncAuthFailure[]>
  getLastSourceData: (
    user: string,
    range: { since: Date; now: Date },
  ) => Promise<Partial<Record<StaleAlertSourceId, Date>>>
  isReadOnly: (user: string) => Promise<boolean>
  raiseBestEffort: Notifier['raiseBestEffort']
  now?: () => Date
  logError?: (message: string, error: unknown) => void
}

/** Raises `sync_auth_failed` and `sync_stale` for one user. Best-effort: never throws; the dedupe keys make repeats no-ops. */
export const raiseSyncAlerts =
  (deps: SyncAlertDeps) =>
  async (user: string): Promise<void> => {
    const logError = deps.logError ?? ((message, error) => console.error(message, error))
    try {
      if (await deps.isReadOnly(user)) return
      const now = (deps.now ?? (() => new Date()))()
      const [settings, healthBridgeDevices, refusedGrants, syncAuthFailures] = await Promise.all([
        deps.loadSettings(user),
        deps.countHealthBridgeDevices(user),
        deps.listRefusedGrants(user),
        deps.listSyncAuthFailures(user),
      ])

      const failing = authFailureStarts({ refusedGrants, settings, syncAuthFailures })
      for (const [source, since] of Object.entries(failing) as [StaleAlertSourceId, Date][]) {
        await deps.raiseBestEffort(user, authFailedNotification(source, since))
      }

      const since = staleLookbackSince(settings, now)
      if (!since) return
      const lastData = await deps.getLastSourceData(user, { now, since })
      const authFailing = new Set(Object.keys(failing) as StaleAlertSourceId[])
      for (const stale of staleSources({ authFailing, healthBridgeDevices, lastData, now, settings })) {
        await deps.raiseBestEffort(user, staleNotification(stale))
      }
    } catch (error) {
      logError(`⚠️ Could not check sync alerts for ${user}:`, error)
    }
  }

/** Reads db/index at call time, as key-reminder.ts does, so modules that mock it without these functions still load. */
export const defaultSyncAlertDeps = ({
  isReadOnly,
  raiseBestEffort,
}: Pick<SyncAlertDeps, 'isReadOnly' | 'raiseBestEffort'>): SyncAlertDeps => ({
  countHealthBridgeDevices: async (user) => (await getCentralDb().listHealthBridgeDevices(user)).length,
  getLastSourceData: (user, range) => getLastSourceData(user, range),
  isReadOnly,
  listRefusedGrants: (user) => listRefusedOAuthGrants(user, SYNC_ALERT_OAUTH_PROVIDERS),
  listSyncAuthFailures: (user) => listSyncAuthFailures(user),
  loadSettings: (user) => getSettingsResponse(user),
  raiseBestEffort,
})
