import {
  connectableSources,
  dataKinds,
  dataSourceGroups,
  type DataSourceId,
  type DataSourcesOverview,
  type DataSourceStatus,
  type UserSettingsResponse,
} from '@aurboda/api-spec'

import { getRecentSourceActivity, type RecentSourceActivity } from '../db/index.ts'
import { getCentralDb } from './central-db.ts'
import { getSettingsResponse } from './settings.ts'

export type SourceSettings = Pick<
  UserSettingsResponse,
  | 'calendars'
  | 'dropbox_connected'
  | 'garmin_connected'
  | 'gravl_connection'
  | 'home_assistant_entity_id'
  | 'home_assistant_token_set'
  | 'home_assistant_url'
  | 'lastfm_username'
  | 'nextcloud_connected'
  | 'oura_connected'
  | 'rescue_time_key_set'
  | 'strava_connected'
  | 'wahoo_connected'
  | 'weather_enabled'
  | 'withings_connected'
>

export interface DataSourceSignals {
  settings: SourceSettings
  activity: RecentSourceActivity
  health_bridge_devices: number
}

interface SourceState {
  status: DataSourceStatus
  detail: string
}

const activeIf = (active: boolean, activeDetail: string, inactiveDetail: string): SourceState =>
  active ? { detail: activeDetail, status: 'active' } : { detail: inactiveDetail, status: 'not_set_up' }

const connected = (active: boolean): SourceState => activeIf(active, 'Connected', 'Not connected')

export const homeAssistantConfigured = (
  settings: Pick<
    SourceSettings,
    'home_assistant_entity_id' | 'home_assistant_token_set' | 'home_assistant_url'
  >,
): boolean =>
  !!settings.home_assistant_url && settings.home_assistant_token_set && !!settings.home_assistant_entity_id

export const gravlConnected = (settings: Pick<SourceSettings, 'gravl_connection'>): boolean =>
  !!settings.gravl_connection

export const lastFmUserSet = (settings: Pick<SourceSettings, 'lastfm_username'>): boolean =>
  !!settings.lastfm_username

const hasProductivity = (activity: RecentSourceActivity, source: string, isMobile?: boolean): boolean =>
  activity.productivity.some(
    (p) => p.source === source && (isMobile === undefined || p.is_mobile === isMobile),
  )

const rescueTimeState = ({ settings, activity }: DataSourceSignals): SourceState => {
  if (!settings.rescue_time_key_set) return { detail: 'Not configured', status: 'not_set_up' }
  return hasProductivity(activity, 'rescuetime')
    ? { detail: 'Data syncing', status: 'active' }
    : { detail: 'Configured, no recent data', status: 'configured' }
}

const calendarsState = ({ settings }: DataSourceSignals): SourceState => {
  const count = settings.calendars?.length ?? 0
  return activeIf(count > 0, `${count} calendar(s) configured`, 'No calendars added')
}

const lastFmState = ({ settings, activity }: DataSourceSignals): SourceState => {
  if (lastFmUserSet(settings)) return { detail: 'Connected', status: 'active' }
  return activeIf(activity.scrobbles_received, 'Scrobbles received in the last 7 days', 'Not configured')
}

const healthBridgeState = ({ health_bridge_devices: count }: DataSourceSignals): SourceState =>
  activeIf(count > 0, `${count} iPhone${count === 1 ? '' : 's'} paired`, 'Not set up')

const sourceStates: Record<DataSourceId, (signals: DataSourceSignals) => SourceState> = {
  activitywatch_android: ({ activity }) =>
    activeIf(hasProductivity(activity, 'activitywatch', true), 'Mobile data syncing', 'Not set up'),
  activitywatch_desktop: ({ activity }) =>
    activeIf(hasProductivity(activity, 'activitywatch', false), 'Desktop data syncing', 'Not set up'),
  android_app: ({ activity }) =>
    activeIf(
      activity.health_connect,
      'Health Connect data received in the last 30 days',
      'No data from Android app yet',
    ),
  aurboda: () => ({ detail: 'Always available', status: 'active' }),
  calendars: calendarsState,
  dropbox: ({ settings }) => connected(settings.dropbox_connected),
  garmin: ({ settings }) => connected(settings.garmin_connected),
  gravl: ({ settings }) => connected(gravlConnected(settings)),
  health_bridge: healthBridgeState,
  home_assistant: ({ settings }) => connected(homeAssistantConfigured(settings)),
  lastfm: lastFmState,
  mpris: ({ activity }) =>
    activeIf(activity.media_plays, 'Data received in the last 7 days', 'No data in the last 7 days'),
  nextcloud: ({ settings }) => connected(settings.nextcloud_connected),
  oura: ({ settings }) => connected(settings.oura_connected),
  owntracks: ({ activity }) =>
    activeIf(
      activity.location_sources.includes('owntracks'),
      'Data received in the last 7 days',
      'No data in the last 7 days',
    ),
  rescuetime: rescueTimeState,
  strava: ({ settings }) => connected(settings.strava_connected),
  wahoo: ({ settings }) => connected(settings.wahoo_connected),
  weather: ({ settings }) => activeIf(settings.weather_enabled, 'Enabled', 'Not enabled'),
  withings: ({ settings }) => connected(settings.withings_connected),
}

export const buildDataSourcesOverview = (signals: DataSourceSignals): DataSourcesOverview => {
  const sources = connectableSources.map((source) => ({
    group: source.group,
    id: source.id,
    kinds: [...source.kinds],
    name: source.name,
    path: source.path,
    ...sourceStates[source.id](signals),
  }))
  const kinds = dataKinds.map((kind) => {
    const bringing = sources.filter((source) => source.kinds.includes(kind.id))
    const active = bringing.filter((source) => source.status === 'active').map((source) => source.id)
    return {
      active_sources: active,
      available_sources: bringing.map((source) => source.id),
      id: kind.id,
      label: kind.label,
      one_source_enough: kind.one_source_enough,
      overlap: kind.one_source_enough && active.length >= 2,
      overlap_hint: kind.overlap_hint ?? null,
    }
  })
  return { groups: dataSourceGroups.map(({ id, label }) => ({ id, label })), kinds, sources }
}

const DAY_MS = 24 * 60 * 60 * 1000

export interface DataSourcesOverviewDeps {
  loadSettings: (user: string) => Promise<SourceSettings>
  loadActivity: (user: string, since: { since7d: Date; since30d: Date }) => Promise<RecentSourceActivity>
  countHealthBridgeDevices: (user: string) => Promise<number>
  now: () => Date
}

const defaultDeps: DataSourcesOverviewDeps = {
  countHealthBridgeDevices: async (user) => (await getCentralDb().listHealthBridgeDevices(user)).length,
  loadActivity: getRecentSourceActivity,
  loadSettings: getSettingsResponse,
  now: () => new Date(),
}

export const getDataSourcesOverview = async (
  user: string,
  deps: DataSourcesOverviewDeps = defaultDeps,
): Promise<DataSourcesOverview> => {
  const now = deps.now().getTime()
  const [settings, activity, healthBridgeDevices] = await Promise.all([
    deps.loadSettings(user),
    deps.loadActivity(user, { since30d: new Date(now - 30 * DAY_MS), since7d: new Date(now - 7 * DAY_MS) }),
    deps.countHealthBridgeDevices(user),
  ])
  return buildDataSourcesOverview({ activity, health_bridge_devices: healthBridgeDevices, settings })
}
