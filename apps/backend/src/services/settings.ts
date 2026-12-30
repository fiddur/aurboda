import {
  activityIconKey,
  blankToNull,
  DEFAULT_APP_TABS,
  defaultGoals,
  defaultSearchIndexing,
  effectiveStrengthWeightStep,
  effectiveSyncStaleDays,
  type Goal,
  isKnownTimezone,
  keepAppTabs,
  keepHideableMenuPaths,
  keepPinnableMenuPaths,
  type HrZoneSecs,
  type HrZoneSource,
  type HrZoneThresholds,
  type MenuSettingsResponse,
  normalizeTags,
  type SearchIndexing,
  type StaleAlertSourceId,
  type UpdateSettingsInput,
  updateSettingsInputSchema,
  userSettingsResponseSchema,
  type UserSettingsResponse,
} from '@aurboda/api-spec'

import {
  clearSyncAuthFailures,
  getActivityTypeDefinitions,
  getAllSyncStates,
  getGoals,
  getNextcloudCalendars,
  getNextcloudConnection,
  getOAuthToken,
  getScreentimeCategories,
  getUserSettings,
  replaceGoals,
  resolveOrCreateActivityType,
  updateActivityTypeByTagKey,
  upsertUserSettings,
  upsertUserSettingsIn,
  withUserTransaction,
} from '../db/index.ts'
import { MAX_GAP_SECONDS, SINGLE_SAMPLE_SECONDS } from '../hr-zone-constants.ts'
import { garminHistoryOutcome } from '../integrations/garmin/backfill-status.ts'
import {
  GARMIN_BACKFILL_PROVIDER,
  GARMIN_OAUTH_PROVIDER,
  GARMIN_PUSH_PROVIDER,
  garminOAuthStatusFromToken,
  garminPushLastReceivedAt,
} from '../integrations/garmin/oauth-status.ts'
import { garminPushDelivered } from '../integrations/garmin/push-coverage.ts'
import {
  garminDataSources,
  getGarminConnections,
  readGarminPersonalKeyEnabled,
} from '../integrations/garmin/source.ts'
import {
  calendarsToStore,
  storedCalendarSignIn,
  toCalendarResponse,
} from '../integrations/ical/credentials.ts'
import { calendarAllowsPrivateAddresses, webcalAsHttps } from '../integrations/ical/fetch.ts'
import { getCentralDb } from './central-db.ts'
import { dashboardConfigError } from './dashboard-config.ts'
import { type ItemIconIndex, rekeyItemIcons } from './item-icons.ts'
import { isOAuthAppConfigured } from './oauth-app-settings.ts'

export type { HrZoneSecs, HrZoneSource, HrZoneThresholds }

import type { SettingsUpdate } from '../db/settings.ts'
import type { CalendarConfig, UserSettings } from '../db/types.ts'
export type { UserSettings }

export type SettingsResponse = UserSettingsResponse & { error?: string }

/** The user's stored device timezone when it is a known IANA zone, else UTC. */
export const getUserTimezone = async (user: string): Promise<string> => {
  const tz = (await getUserSettings(user))?.device_timezone
  return tz && isKnownTimezone(tz) ? tz : 'UTC'
}

const DEFAULT_MAX_HR = 180 // Assumes age ~40

// Zone percentages of max HR
const ZONE_PERCENTAGES = {
  1: 0.5,
  2: 0.6,
  3: 0.7,
  4: 0.8,
  5: 0.9,
}

const calculateAge = (birthDate: string): number => {
  const birth = new Date(birthDate)
  const today = new Date()
  let age = today.getFullYear() - birth.getFullYear()
  const monthDiff = today.getMonth() - birth.getMonth()
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) {
    age--
  }
  return age
}

/**
 * Uses the 220-age formula for max HR, with zones at 50/60/70/80/90%.
 */
export const calculateDefaultHrZones = (birthDate: string | null): HrZoneThresholds => {
  const maxHr = birthDate ? 220 - calculateAge(birthDate) : DEFAULT_MAX_HR

  return {
    1: Math.round(maxHr * ZONE_PERCENTAGES[1]),
    2: Math.round(maxHr * ZONE_PERCENTAGES[2]),
    3: Math.round(maxHr * ZONE_PERCENTAGES[3]),
    4: Math.round(maxHr * ZONE_PERCENTAGES[4]),
    5: Math.round(maxHr * ZONE_PERCENTAGES[5]),
  }
}

export const getSettings = async (user: string): Promise<UserSettings> => {
  const settings = await getUserSettings(user)
  return settings ?? {}
}

/**
 * A key of the update input that is stored under its own name as it comes in (goals live in their
 * own table, tz is stored as device_timezone, and sync_stale_days is merged per source).
 */
const isStoredSettingsKey = (
  key: string,
): key is Exclude<keyof UpdateSettingsInput, 'goals' | 'tz' | 'sync_stale_days'> =>
  key !== 'goals' && key !== 'tz' && key !== 'sync_stale_days' && key in updateSettingsInputSchema.shape

type StoredSyncStaleDays = Partial<Record<StaleAlertSourceId, number>>

/** A per-source patch over the stored days: a number sets a source, null takes it back to its default. */
export const mergeSyncStaleDays = (
  stored: StoredSyncStaleDays | undefined,
  patch: NonNullable<UpdateSettingsInput['sync_stale_days']>,
): StoredSyncStaleDays | undefined => {
  const merged: StoredSyncStaleDays = { ...stored }
  for (const [source, days] of Object.entries(patch) as [StaleAlertSourceId, number | null | undefined][]) {
    if (days === null) delete merged[source]
    else if (days !== undefined) merged[source] = days
  }
  return Object.keys(merged).length > 0 ? merged : undefined
}

/**
 * Priority: Garmin's zones when chosen and stored > custom zones > age-based zones (from birth date) > default zones
 */
export const hrZonesFromSettings = (
  settings: UserSettings,
): { zones: HrZoneThresholds; source: HrZoneSource } => {
  if (settings.hr_zone_source === 'garmin' && settings.garmin_hr_zones) {
    return { source: 'garmin', zones: settings.garmin_hr_zones }
  }

  if (settings.hr_zone_start) {
    return { source: 'custom', zones: settings.hr_zone_start }
  }

  if (settings.birth_date) {
    return { source: 'age_based', zones: calculateDefaultHrZones(settings.birth_date) }
  }

  return { source: 'default', zones: calculateDefaultHrZones(null) }
}

export const getEffectiveHrZones = async (
  user: string,
): Promise<{ zones: HrZoneThresholds; source: HrZoneSource }> => hrZonesFromSettings(await getSettings(user))

export const lowHrCeiling = (settings: UserSettings, zones: HrZoneThresholds): number =>
  settings.maf_hr ?? zones[3]

/**
 * Get effective goals for a user (from goals table, falling back to defaults).
 */
export const getEffectiveGoals = async (user: string): Promise<Goal[]> => {
  const goals = await getGoals(user)
  return goals.length > 0 ? goals : defaultGoals
}

/** The icon goes under the id key of the type the name resolved to; an empty icon clears it. */
export const buildTagMappingUpdates = (
  currentSettings: UserSettings,
  tagKey: string,
  name: string,
  icon: string | undefined,
  activityType: string,
): Partial<UserSettings> => {
  const currentMappings = currentSettings.tag_mappings ?? {}
  const updates: Partial<UserSettings> = {
    tag_mappings: { ...currentMappings, [tagKey]: name },
  }

  if (icon !== undefined) {
    const newIcons = { ...currentSettings.item_icons }
    delete newIcons[name]
    delete newIcons[tagKey]
    if (icon) newIcons[activityIconKey(activityType)] = icon
    else delete newIcons[activityIconKey(activityType)]
    updates.item_icons = newIcons
  }

  return updates
}

/**
 * Set a tag mapping (display name + optional icon) and move the tag's activities to the type of that name,
 * creating the type the way the Oura sync does for a mapped tag, so later syncs land on the same type.
 * Used by both REST API and MCP tools.
 */
export const setTagMapping = (
  user: string,
  tagKey: string,
  name: string,
  icon?: string,
): Promise<Record<string, string>> =>
  withUserTransaction(user, async (tx) => {
    const activityType = await resolveOrCreateActivityType(tx, name)
    await updateActivityTypeByTagKey(tx, tagKey, activityType)
    const stored = await upsertUserSettingsIn(tx, (current) =>
      buildTagMappingUpdates(current, tagKey, name, icon, activityType),
    )
    return stored.tag_mappings ?? {}
  })

/** Used by both REST API and MCP tools. */
export const getTagMappings = async (
  user: string,
): Promise<{ mappings: Record<string, string>; icons: Record<string, string> }> => {
  const settings = await getSettings(user)
  return {
    icons: settings.item_icons ?? {},
    mappings: settings.tag_mappings ?? {},
  }
}

const settingsWithDefaultsSchema = userSettingsResponseSchema.pick({
  app_tabs: true,
  birth_date: true,
  calendars: true,
  dashboard: true,
  display_name: true,
  energy_source: true,
  feed_default_tags: true,
  feed_type_tag: true,
  ffmi_ignored_sources: true,
  food_sensitivity_map: true,
  garmin_disabled_data_types: true,
  garmin_hr_zones: true,
  goal_streak_reminders: true,
  hidden_pages: true,
  home_assistant_entity_id: true,
  home_assistant_url: true,
  hr_zone_source: true,
  item_icons: true,
  journal_context: true,
  journal_strip_metadata: true,
  lastfm_username: true,
  maf_hr: true,
  manually_approve_followers: true,
  meal_slots: true,
  onboarding_dismissed_at: true,
  onboarding_manual_done: true,
  pinned_pages: true,
  report_import_mapping: true,
  search_indexing: true,
  sensitivity_areas: true,
  sex: true,
  sleep_need_minutes: true,
  strength_hold_timer: true,
  strength_plan_reminder_time: true,
  strength_rest_seconds: true,
  strength_rest_sound: true,
  strength_weight_step: true,
  strength_weight_unit: true,
  sync_intervals: true,
  sync_stale_days: true,
  tag_icons: true,
  tag_mappings: true,
  timeline_daily_metrics: true,
  timeline_show_replies: true,
  training_load: true,
  tz: true,
  tz_follows_device: true,
  weather_enabled: true,
})

/** Which kinds of the user's public pages search engines may index; a switch never set is off. */
export const getSearchIndexing = async (user: string): Promise<SearchIndexing> => ({
  ...defaultSearchIndexing,
  ...(await getSettings(user)).search_indexing,
})

const withDefaults = (settings: UserSettings) =>
  settingsWithDefaultsSchema.parse({
    ...settings,
    calendars: settings.calendars?.map(toCalendarResponse),
    search_indexing: { ...defaultSearchIndexing, ...settings.search_indexing },
    strength_weight_step: effectiveStrengthWeightStep(
      settings.strength_weight_step,
      settings.strength_weight_unit ?? 'kg',
    ),
    sync_stale_days: effectiveSyncStaleDays(settings.sync_stale_days),
    tag_icons: settings.item_icons,
    tz: settings.device_timezone,
  })

export const getMenuSettings = async (user: string): Promise<MenuSettingsResponse> => {
  const [settings, isAdmin] = await Promise.all([getSettings(user), getCentralDb().isAdmin(user)])
  return {
    app_tabs: settings.app_tabs ?? [...DEFAULT_APP_TABS],
    hidden_pages: settings.hidden_pages ?? [],
    is_admin: isAdmin,
    pinned_pages: settings.pinned_pages ?? [],
    success: true,
  }
}

const hasAccessToken = (token: { access_token: string } | null): boolean => !!token?.access_token

export const getSettingsResponse = async (user: string): Promise<SettingsResponse> => {
  const centralDb = getCentralDb()
  const [
    settings,
    ouraToken,
    garmin,
    stravaToken,
    gravlToken,
    lastFmApiKey,
    ouraClientId,
    ouraClientSecret,
    stravaClientId,
    stravaClientSecret,
    gravlClientId,
    gravlClientSecret,
    garminPersonalKeyEnabled,
    goals,
    garminOAuthToken,
    garminClientId,
    garminClientSecret,
    garminPushStates,
    garminBackfillStates,
    isAdmin,
    dropboxToken,
    dropboxConfigured,
    withingsToken,
    withingsConfigured,
    wahooToken,
    wahooConfigured,
    nextcloudConnection,
  ] = await Promise.all([
    getSettings(user),
    getOAuthToken(user, 'oura'),
    getGarminConnections(user),
    getOAuthToken(user, 'strava'),
    getOAuthToken(user, 'gravl'),
    centralDb.getLastFmApiKey(),
    centralDb.getServerSetting('oura_client_id'),
    centralDb.getServerSetting('oura_client_secret'),
    centralDb.getServerSetting('strava_client_id'),
    centralDb.getServerSetting('strava_client_secret'),
    centralDb.getServerSetting('gravl_client_id'),
    centralDb.getServerSetting('gravl_client_secret'),
    readGarminPersonalKeyEnabled(centralDb),
    getEffectiveGoals(user),
    getOAuthToken(user, GARMIN_OAUTH_PROVIDER),
    centralDb.getServerSetting('garmin_client_id'),
    centralDb.getServerSetting('garmin_client_secret'),
    getAllSyncStates(user, GARMIN_PUSH_PROVIDER),
    getAllSyncStates(user, GARMIN_BACKFILL_PROVIDER),
    centralDb.isAdmin(user),
    getOAuthToken(user, 'dropbox'),
    isOAuthAppConfigured(centralDb, 'dropbox'),
    getOAuthToken(user, 'withings'),
    isOAuthAppConfigured(centralDb, 'withings'),
    getOAuthToken(user, 'wahoo'),
    isOAuthAppConfigured(centralDb, 'wahoo'),
    getNextcloudConnection(user),
  ])
  const { zones, source } = hrZonesFromSettings(settings)
  // Mirrors the client's credential order: an OAuth grant wins over a pasted token.
  const gravlConnection =
    gravlToken !== null && gravlToken.access_token !== ''
      ? 'oauth'
      : settings.gravl_api_token
        ? 'token'
        : null
  const now = new Date()
  const delivers = garminPushDelivered(garminOAuthToken, garminPushStates, now)
  const garminOAuth = {
    available: !!garminClientId && !!garminClientSecret,
    ...garminOAuthStatusFromToken(garminOAuthToken),
    delivers,
    history: garminHistoryOutcome(garminOAuthToken, garminBackfillStates),
    last_received_at: garminPushLastReceivedAt(garminPushStates),
  }

  return {
    ...withDefaults(settings),
    dropbox_configured: dropboxConfigured,
    dropbox_connected: hasAccessToken(dropboxToken),
    garmin_connected: garmin.session || garmin.personal_key.connected || garminOAuth.connected,
    garmin_data_sources: garminDataSources(delivers, garmin, now),
    garmin_oauth: garminOAuth,
    garmin_personal_key: {
      available: garminPersonalKeyEnabled,
      connected: garmin.personal_key.connected,
      expires_at: garmin.personal_key.expires_at?.toISOString().slice(0, 10) ?? null,
      refused: garmin.personal_key.refused,
    },
    garmin_session_connected: garmin.session,
    goals,
    gravl_configured: !!gravlClientId && !!gravlClientSecret,
    gravl_connection: gravlConnection,
    home_assistant_token_set: !!settings.home_assistant_token,
    hr_zone_start: zones,
    hr_zone_start_source: source,
    is_admin: isAdmin,
    lastfm_configured: !!lastFmApiKey,
    nextcloud_connected: nextcloudConnection !== null,
    oura_configured: !!ouraClientId && !!ouraClientSecret,
    oura_connected: ouraToken !== null,
    rescue_time_key_set: !!settings.rescue_time_key,
    strava_configured: !!stravaClientId && !!stravaClientSecret,
    strava_connected: hasAccessToken(stravaToken),
    success: true,
    withings_configured: withingsConfigured,
    withings_connected: hasAccessToken(withingsToken),
    wahoo_configured: wahooConfigured,
    wahoo_connected: hasAccessToken(wahooToken),
  }
}

const buildErrorSettingsResponse = async (errorMessage: string): Promise<SettingsResponse> => {
  const centralDb = getCentralDb()
  const [
    lastFmApiKey,
    ouraClientId,
    ouraClientSecret,
    garminPersonalKeyEnabled,
    garminClientId,
    garminClientSecret,
  ] = await Promise.all([
    centralDb.getLastFmApiKey(),
    centralDb.getServerSetting('oura_client_id'),
    centralDb.getServerSetting('oura_client_secret'),
    readGarminPersonalKeyEnabled(centralDb),
    centralDb.getServerSetting('garmin_client_id'),
    centralDb.getServerSetting('garmin_client_secret'),
  ])
  return {
    ...settingsWithDefaultsSchema.parse({}),
    dropbox_configured: false,
    dropbox_connected: false,
    error: errorMessage,
    goals: defaultGoals,
    gravl_configured: false,
    gravl_connection: null,
    home_assistant_token_set: false,
    hr_zone_start: calculateDefaultHrZones(null),
    hr_zone_start_source: 'default' as const,
    lastfm_configured: !!lastFmApiKey,
    oura_configured: !!ouraClientId && !!ouraClientSecret,
    garmin_connected: false,
    garmin_data_sources: {},
    garmin_oauth: {
      available: !!garminClientId && !!garminClientSecret,
      connected: false,
      delivers: [],
      history: { requested_back_to: null, status: 'not_started' as const },
      last_received_at: null,
      needs_reconnect: false,
      permissions: [],
    },
    garmin_personal_key: {
      available: garminPersonalKeyEnabled,
      connected: false,
      expires_at: null,
      refused: false,
    },
    garmin_session_connected: false,
    nextcloud_connected: false,
    oura_connected: false,
    rescue_time_key_set: false,
    strava_configured: false,
    withings_configured: false,
    withings_connected: false,
    strava_connected: false,
    success: false,
    wahoo_configured: false,
    wahoo_connected: false,
  }
}

const HR_SETTINGS_KEYS = ['hr_zone_start', 'hr_zone_source', 'birth_date', 'maf_hr'] as const

export type HrSettingsChanged = (user: string) => void

/** Fires when what the user's federated actor shows changed, so followers' servers get an `Update{Person}`. */
export type ProfileChanged = (user: string) => void

const displayNameOf = (settings: UserSettings): string | null => settings.display_name ?? null

/** What the activity features read from the settings: the effective zones and the low-HR ceiling. */
const featureInputs = (settings: UserSettings): string => {
  const { zones } = hrZonesFromSettings(settings)
  return JSON.stringify({ ceiling: lowHrCeiling(settings, zones), zones })
}

const applyUpdate = (
  settings: UserSettings,
  updates: Partial<UserSettings>,
  clear: (keyof UserSettings)[],
): UserSettings => {
  const next: UserSettings = { ...settings, ...updates }
  for (const key of clear) delete next[key]
  return next
}

const dropUnknownMenuPaths = (updates: Partial<UserSettings>): void => {
  if (updates.app_tabs) updates.app_tabs = keepAppTabs(updates.app_tabs)
  if (updates.hidden_pages) updates.hidden_pages = keepHideableMenuPaths(updates.hidden_pages)
  if (updates.pinned_pages) updates.pinned_pages = keepPinnableMenuPaths(updates.pinned_pages)
}

/**
 * The deprecated `tag_icons` map is written as `item_icons`, so its name keys are re-keyed the same way.
 * When one request sends the same item in both, the newer `item_icons` wins: its keys come first, and
 * among name keys for one item the first wins.
 */
const foldTagIcons = (updates: Partial<UserSettings>): void => {
  if (!updates.tag_icons) return
  const items = updates.item_icons ?? {}
  updates.item_icons = {
    ...items,
    ...Object.fromEntries(Object.entries(updates.tag_icons).filter(([key]) => !(key in items))),
  }
  delete updates.tag_icons
}

/** A hold timer sent without an id is stored with a new one. */
const holdTimerUpdate = (timer: UpdateSettingsInput['strength_hold_timer']): Partial<UserSettings> =>
  timer ? { strength_hold_timer: { ...timer, id: timer.id ?? crypto.randomUUID() } } : {}

/**
 * The stored keys an update writes and the ones it clears. A `null` (or an empty display name)
 * clears the stored key so the field falls back to its default — `undefined` would be dropped by
 * the merge in `upsertUserSettings` and silently keep the old value. The field list is derived
 * from the schema so it stays in sync with api-spec. A zone set without `tz_follows_device` is a
 * hand choice, so the phone stops replacing it; clearing the zone follows the phone again.
 */
const storedUpdates = (
  data: ResolvedUpdate,
): {
  updates: Partial<UserSettings>
  clear: (keyof UserSettings)[]
  staleDaysPatch?: NonNullable<UpdateSettingsInput['sync_stale_days']>
} => {
  const updates: Partial<UserSettings> = {}
  const clear: (keyof UserSettings)[] = []
  const input: ResolvedUpdate = { ...data, display_name: blankToNull(data.display_name) }
  for (const field of Object.keys(updateSettingsInputSchema.shape)) {
    if (!isStoredSettingsKey(field)) continue
    const value = input[field]
    if (value === null) clear.push(field)
    else if (value !== undefined) (updates as Record<string, unknown>)[field] = value
  }
  if (input.tz === null) clear.push('device_timezone')
  else if (input.tz !== undefined) updates.device_timezone = input.tz
  if (input.tz_follows_device === undefined) {
    if (input.tz === null) clear.push('tz_follows_device')
    else if (input.tz !== undefined) updates.tz_follows_device = false
  }
  foldTagIcons(updates)
  Object.assign(updates, holdTimerUpdate(input.strength_hold_timer))
  if (updates.feed_default_tags) updates.feed_default_tags = normalizeTags(updates.feed_default_tags)
  dropUnknownMenuPaths(updates)
  const haUrl = updates.home_assistant_url
  if (haUrl) updates.home_assistant_url = normalizeHomeAssistantUrl(haUrl)
  if (input.sync_stale_days === null) clear.push('sync_stale_days')
  return { clear, staleDaysPatch: input.sync_stale_days ?? undefined, updates }
}

/** Origin plus path without trailing slashes: `https://ha.example.org/` is stored as `https://ha.example.org`. */
export const normalizeHomeAssistantUrl = (raw: string): string => {
  const url = new URL(raw)
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

const originOf = (raw: string | null | undefined): string | null => {
  if (!raw) return null
  try {
    return new URL(raw).origin
  } catch {
    return null
  }
}

/**
 * Whether an update must drop the stored Home Assistant token: it moves the URL to
 * another origin (or clears it) without bringing a new token. The token is write-only,
 * so this keeps a hijacked session from pointing the stored token at a host it controls.
 */
export const shouldClearHomeAssistantToken = (before: UserSettings, data: UpdateSettingsInput): boolean =>
  data.home_assistant_url !== undefined &&
  typeof data.home_assistant_token !== 'string' &&
  !!before.home_assistant_token &&
  originOf(data.home_assistant_url) !== originOf(before.home_assistant_url)

const CREDENTIAL_PROVIDERS: [keyof UpdateSettingsInput, string][] = [
  ['rescue_time_key', 'rescuetime'],
  ['lastfm_username', 'lastfm'],
  ['calendars', 'calendar'],
  ['home_assistant_token', 'home_assistant'],
  ['home_assistant_url', 'home_assistant'],
  ['gravl_api_token', 'gravl'],
]

/** An update whose calendars are in their stored form: sign-ins resolved, kept URLs and passwords filled in. */
type ResolvedUpdate = Omit<UpdateSettingsInput, 'calendars'> & { calendars?: CalendarConfig[] | null }

const resolveCalendars = (
  { calendars, ...data }: UpdateSettingsInput,
  before: UserSettings | undefined,
): { data: ResolvedUpdate } | { refusal: string } => {
  if (!calendars) return { data: { ...data, ...(calendars === null && { calendars }) } }
  const resolved = calendarsToStore(calendars, before?.calendars ?? [])
  return 'refusal' in resolved ? resolved : { data: { ...data, calendars: resolved.calendars } }
}

const calendarSignIns = (calendars: CalendarConfig[] | null | undefined): string => {
  const signIns = (calendars ?? []).map((calendar) => {
    const { password, url, username } = storedCalendarSignIn(calendar)
    return JSON.stringify([url, username, password])
  })
  return [...new Set(signIns)].sort().join('\n')
}

/**
 * The sync providers whose credentials an update sets or removes, so that their old refusals no longer stand.
 * Calendars count only when a URL, user name or password changes: renaming one leaves a still-refused
 * calendar's refusal standing.
 */
export const syncProvidersWithNewCredentials = (
  data: ResolvedUpdate,
  before?: Pick<UserSettings, 'calendars'>,
): string[] => [
  ...new Set(
    CREDENTIAL_PROVIDERS.filter(
      ([key]) =>
        data[key] !== undefined &&
        (key !== 'calendars' ||
          !before ||
          calendarSignIns(data.calendars) !== calendarSignIns(before.calendars)),
    ).map(([, provider]) => provider),
  ),
]

interface SettingsHooks {
  onHrSettingsChanged?: HrSettingsChanged
  onProfileChanged?: ProfileChanged
}

/** Which hooks an update may fire: only those given whose inputs the update touches. */
const touchedHooks = (data: UpdateSettingsInput, hooks: SettingsHooks): SettingsHooks => ({
  onHrSettingsChanged: HR_SETTINGS_KEYS.some((key) => data[key] !== undefined)
    ? hooks.onHrSettingsChanged
    : undefined,
  onProfileChanged: data.display_name !== undefined ? hooks.onProfileChanged : undefined,
})

const fireChangedHooks = (user: string, before: UserSettings, after: UserSettings, hooks: SettingsHooks) => {
  if (featureInputs(before) !== featureInputs(after)) hooks.onHrSettingsChanged?.(user)
  if (displayNameOf(before) !== displayNameOf(after)) hooks.onProfileChanged?.(user)
}

/**
 * Setting one icon keeps the others, and one source's stale-data days keeps the other sources': merged into the
 * maps as stored under the settings lock, so concurrent updates all land. A merge that leaves no source is
 * cleared; `upsertUserSettingsIn` reads `clear` after calling the update.
 */
const mergedUpdate = (
  updates: Partial<UserSettings>,
  clear: (keyof UserSettings)[],
  staleDaysPatch: NonNullable<UpdateSettingsInput['sync_stale_days']> | undefined,
  iconIndex: ItemIconIndex | undefined,
): SettingsUpdate => {
  const icons = updates.item_icons
  if (!icons && !staleDaysPatch) return updates
  return (stored) => {
    const merged: Partial<UserSettings> = { ...updates }
    if (icons && iconIndex) merged.item_icons = mergeItemIcons(stored.item_icons, icons, iconIndex)
    if (staleDaysPatch) {
      const days = mergeSyncStaleDays(stored.sync_stale_days, staleDaysPatch)
      if (days) merged.sync_stale_days = days
      else clear.push('sync_stale_days')
    }
    return merged
  }
}

/**
 * The incoming icons are re-keyed before the merge, so a name key sent by an older client replaces the stored
 * id key it stands for rather than losing to it. A name key that names no item is kept.
 */
const mergeItemIcons = (
  stored: Record<string, string> | undefined,
  incoming: Record<string, string>,
  index: ItemIconIndex,
): Record<string, string> => {
  const keep = { dropUnmatched: false }
  return rekeyItemIcons({ ...stored, ...rekeyItemIcons(incoming, index, keep).icons }, index, keep).icons
}

const loadItemIconIndex = async (user: string): Promise<ItemIconIndex> => {
  const [types, categories] = await Promise.all([
    getActivityTypeDefinitions(user),
    getScreentimeCategories(user),
  ])
  return {
    categories,
    types: types.map(({ aliases, display_name, name }) => ({ aliases: aliases ?? [], display_name, name })),
  }
}

const sendsSignInInClear = ({ url, username }: CalendarConfig): boolean =>
  !!username && URL.parse(webcalAsHttps(url))?.protocol === 'http:'

/**
 * Why an update the schema accepts is still refused: a broken dashboard, Garmin zones chosen while none are
 * stored, a calendar sign-in that would be sent without https, or a calendar named like a synced
 * Nextcloud one, whose events would mix with its own.
 */
const updateRefusal = async (user: string, data: ResolvedUpdate): Promise<string | undefined> => {
  const configError = data.dashboard && dashboardConfigError(data.dashboard)
  if (configError) return configError
  if (data.hr_zone_source === 'garmin' && !(await getSettings(user)).garmin_hr_zones) {
    return 'Garmin has not reported heart rate zones for this account'
  }
  const inClear = !calendarAllowsPrivateAddresses() && data.calendars?.find(sendsSignInInClear)
  if (inClear) return `The calendar ${inClear.name} has a sign-in, so its URL must use https`
  if (data.calendars?.length) {
    const nextcloudNames = new Set((await getNextcloudCalendars(user)).map(({ name }) => name))
    const clash = data.calendars.find(({ name }) => nextcloudNames.has(name))
    if (clash) return `Calendar names must be unique: ${clash.name} is a Nextcloud calendar`
  }
  return undefined
}

const resolveUpdate = async (
  user: string,
  input: UpdateSettingsInput,
  before: UserSettings | undefined,
): Promise<{ data: ResolvedUpdate } | { refusal: string }> => {
  const resolved = resolveCalendars(input, before)
  if ('refusal' in resolved) return resolved
  const refusal = await updateRefusal(user, resolved.data)
  return refusal ? { refusal } : resolved
}

/**
 * `onHrSettingsChanged` fires when the update changes what the activity features depend on: the
 * effective HR zones (Garmin's when chosen, custom, or from the birth date) or the low-HR ceiling (`maf_hr`).
 * `onProfileChanged` fires when the update changes the display name.
 */
export const validateAndUpdateSettings = async (
  user: string,
  input: unknown,
  onHrSettingsChanged?: HrSettingsChanged,
  onProfileChanged?: ProfileChanged,
): Promise<SettingsResponse> => {
  const parsed = updateSettingsInputSchema.safeParse(input)
  if (!parsed.success) {
    return buildErrorSettingsResponse(parsed.error.issues.map((e) => e.message).join('; '))
  }
  const hooks = touchedHooks(parsed.data, { onHrSettingsChanged, onProfileChanged })
  const needsBefore =
    hooks.onHrSettingsChanged ||
    hooks.onProfileChanged ||
    parsed.data.home_assistant_url !== undefined ||
    parsed.data.calendars !== undefined
  const before = needsBefore ? await getSettings(user) : undefined

  const resolved = await resolveUpdate(user, parsed.data, before)
  if ('refusal' in resolved) return buildErrorSettingsResponse(resolved.refusal)
  const { data } = resolved

  if (data.goals !== undefined) await replaceGoals(user, data.goals ?? [])

  const { updates, clear, staleDaysPatch } = storedUpdates(data)

  if (
    before &&
    shouldClearHomeAssistantToken(before, parsed.data) &&
    !clear.includes('home_assistant_token')
  ) {
    clear.push('home_assistant_token')
  }

  const iconIndex = updates.item_icons ? await loadItemIconIndex(user) : undefined
  await upsertUserSettings(user, mergedUpdate(updates, clear, staleDaysPatch, iconIndex), clear)
  const recredentialed = syncProvidersWithNewCredentials(data, before)
  if (recredentialed.length > 0) await clearSyncAuthFailures(user, recredentialed)

  if (before) fireChangedHooks(user, before, applyUpdate(before, updates, clear), hooks)

  return getSettingsResponse(user)
}

/**
 * Zone 0: below zone 1 threshold
 * Zone 1-4: between zone N and zone N+1 threshold
 * Zone 5: at or above zone 5 threshold
 */
const getZone = (hr: number, zones: HrZoneThresholds): 0 | 1 | 2 | 3 | 4 | 5 => {
  if (hr >= zones[5]) return 5
  if (hr >= zones[4]) return 4
  if (hr >= zones[3]) return 3
  if (hr >= zones[2]) return 2
  if (hr >= zones[1]) return 1
  return 0
}

/**
 * Uses actual time gaps between consecutive samples, capped at MAX_GAP_SECONDS.
 * Last sample uses mean gap time from preceding samples.
 */
export const computeHrZoneSecs = (hrData: [Date, number][], zones: HrZoneThresholds): HrZoneSecs => {
  const result: HrZoneSecs = { 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 }

  if (hrData.length === 0) {
    return result
  }

  if (hrData.length === 1) {
    const zone = getZone(hrData[0][1], zones)
    result[zone] = SINGLE_SAMPLE_SECONDS
    return result
  }

  const gaps: number[] = []

  for (let i = 0; i < hrData.length - 1; i++) {
    const [time, hr] = hrData[i]
    const nextTime = hrData[i + 1][0]

    const gapMs = nextTime.getTime() - time.getTime()
    const gapSec = Math.min(gapMs / 1000, MAX_GAP_SECONDS)
    gaps.push(gapSec)

    const zone = getZone(hr, zones)
    result[zone] += gapSec
  }

  const meanGap = gaps.reduce((a, b) => a + b, 0) / gaps.length
  const lastZone = getZone(hrData[hrData.length - 1][1], zones)
  result[lastZone] += Math.min(meanGap, MAX_GAP_SECONDS)

  return result
}
