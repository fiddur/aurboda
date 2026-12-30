import { defaultGoals, defaultStrengthHoldTimer, MUSCLE_GROUP_FILTER_NEEDS_GROUP } from '@aurboda/api-spec'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type { UserSettings } from '../db/index.ts'

import * as db from '../db/index.ts'
import { calendarRef } from '../integrations/ical/credentials.ts'
import {
  buildTagMappingUpdates,
  calculateDefaultHrZones,
  computeHrZoneSecs,
  getEffectiveHrZones,
  getSettings,
  getSearchIndexing,
  getSettingsResponse,
  getTagMappings,
  hrZonesFromSettings,
  type HrZoneThresholds,
  lowHrCeiling,
  mergeSyncStaleDays,
  normalizeHomeAssistantUrl,
  setTagMapping,
  shouldClearHomeAssistantToken,
  syncProvidersWithNewCredentials,
  validateAndUpdateSettings,
} from './settings.ts'

vi.mock('../db', () => ({
  clearSyncAuthFailures: vi.fn(),
  getActivityTypeDefinitions: vi.fn().mockResolvedValue([]),
  getAllSyncStates: vi.fn().mockResolvedValue([]),
  getGoals: vi.fn().mockResolvedValue([]),
  getNextcloudCalendars: vi.fn().mockResolvedValue([]),
  getNextcloudConnection: vi.fn().mockResolvedValue(null),
  getOAuthToken: vi.fn(),
  getScreentimeCategories: vi.fn().mockResolvedValue([]),
  getUserSettings: vi.fn(),
  replaceGoals: vi.fn(),
  resolveOrCreateActivityType: vi.fn(),
  updateActivityTypeByTagKey: vi.fn(),
  upsertUserSettings: vi.fn(),
  upsertUserSettingsIn: vi.fn(),
  withUserTransaction: vi.fn(async (_user: string, fn: (tx: unknown) => Promise<unknown>) => fn('tx')),
}))

const central = vi.hoisted(() => ({
  getLastFmApiKey: vi.fn(async (): Promise<string | null> => null),
  getServerSetting: vi.fn(async (_key: string): Promise<string | null> => null),
  isAdmin: vi.fn(async (_username: string): Promise<boolean> => false),
}))

vi.mock('./central-db', () => ({
  getCentralDb: () => central,
}))

describe('calculateDefaultHrZones', () => {
  test('returns default zones when no birth date provided', () => {
    const zones = calculateDefaultHrZones(null)

    // Default max HR of 180 (age 40 assumed)
    // Zones at 50%, 60%, 70%, 80%, 90% of max HR
    expect(zones).toEqual({
      1: 90, // 50% of 180
      2: 108, // 60% of 180
      3: 126, // 70% of 180
      4: 144, // 80% of 180
      5: 162, // 90% of 180
    })
  })

  test('calculates age-based zones from birth date', () => {
    // Person born 1985-03-15, age ~39-40 in 2025
    // Max HR = 220 - 40 = 180 (approximately)
    const zones = calculateDefaultHrZones('1985-03-15')

    // Max HR should be 220 - age
    // For someone ~40 years old: max HR = 180
    expect(zones[1]).toBeLessThan(zones[2])
    expect(zones[2]).toBeLessThan(zones[3])
    expect(zones[3]).toBeLessThan(zones[4])
    expect(zones[4]).toBeLessThan(zones[5])
  })

  test('calculates zones for younger person', () => {
    // Person born 2000-01-01, age ~25
    // Max HR = 220 - 25 = 195
    const zones = calculateDefaultHrZones('2000-01-01')

    // Zones should be higher than for older person
    const olderZones = calculateDefaultHrZones('1970-01-01')
    expect(zones[1]).toBeGreaterThan(olderZones[1])
  })

  test('zones are rounded to whole numbers', () => {
    const zones = calculateDefaultHrZones('1990-06-15')

    expect(Number.isInteger(zones[1])).toBe(true)
    expect(Number.isInteger(zones[2])).toBe(true)
    expect(Number.isInteger(zones[3])).toBe(true)
    expect(Number.isInteger(zones[4])).toBe(true)
    expect(Number.isInteger(zones[5])).toBe(true)
  })
})

describe('getSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns empty settings when none exist', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)

    const settings = await getSettings('testuser')

    expect(settings).toEqual({})
    expect(db.getUserSettings).toHaveBeenCalledWith('testuser')
  })

  test('returns stored settings', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({
      birth_date: '1985-03-15',
      hr_zone_start: { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 },
    })

    const settings = await getSettings('testuser')

    expect(settings.birth_date).toBe('1985-03-15')
    expect(settings.hr_zone_start).toEqual({ 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 })
  })
})

describe('getSettingsResponse', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns formatted response with defaults when no settings', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.success).toBe(true)
    expect(result.birth_date).toBeNull()
    expect(result.hr_zone_start_source).toBe('default')
    expect(result.hr_zone_start).toEqual({ 1: 90, 2: 108, 3: 126, 4: 144, 5: 162 })
    expect(result.garmin_hr_zones).toBeNull()
    expect(result.hr_zone_source).toBeNull()
    expect(result.oura_connected).toBe(false)
    expect(result.rescue_time_key_set).toBe(false)
    expect(result).not.toHaveProperty('rescue_time_key')
    expect(result.maf_hr).toBeNull()
    expect(result.sleep_need_minutes).toBe(480)
    expect(result.strength_rest_seconds).toBe(120)
    expect(result.strength_weight_step).toBe(2.5)
    expect(result.strength_weight_unit).toBe('kg')
    expect(result.goal_streak_reminders).toEqual({ last_call: '18:00', morning: '07:00' })
    expect(result.strength_plan_reminder_time).toBe('07:00')
  })

  test('passes the stored strength rest length and weight step through', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ strength_rest_seconds: 180, strength_weight_step: 1 })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.strength_rest_seconds).toBe(180)
    expect(result.strength_weight_step).toBe(1)
  })

  test('answers the built-in hold timer and no rest sound until they are set, then the stored ones', async () => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    const defaults = await getSettingsResponse('testuser')
    expect(defaults.strength_hold_timer).toEqual(defaultStrengthHoldTimer)
    expect(defaults.strength_rest_sound).toBeNull()

    const hold = { ...defaultStrengthHoldTimer, count_in_s: 10 }
    vi.mocked(db.getUserSettings).mockResolvedValue({
      strength_hold_timer: hold,
      strength_rest_sound: { sound: 'chime', strikes: 1 },
    })
    const stored = await getSettingsResponse('testuser')
    expect(stored.strength_hold_timer).toEqual(hold)
    expect(stored.strength_rest_sound).toEqual({ sound: 'chime', strikes: 1 })
  })

  test.each([
    { expected: 5, stored: { strength_weight_unit: 'lb' as const } },
    { expected: 2.5, stored: { strength_weight_unit: 'kg' as const } },
    { expected: 10, stored: { strength_weight_step: 10, strength_weight_unit: 'lb' as const } },
    { expected: 5, stored: { strength_weight_step: 0.5, strength_weight_unit: 'lb' as const } },
  ])('gives the weight step $expected for the stored $stored', async ({ expected, stored }) => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.strength_weight_unit).toBe(stored.strength_weight_unit)
    expect(result.strength_weight_step).toBe(expected)
  })

  test('passes stored goal_streak_reminders through', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({
      goal_streak_reminders: { last_call: null, morning: '06:30' },
    })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.goal_streak_reminders).toEqual({ last_call: null, morning: '06:30' })
  })

  test('still reads a pair stored in reverse order', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({
      goal_streak_reminders: { last_call: '18:00', morning: '19:00' },
    })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.goal_streak_reminders).toEqual({ last_call: '18:00', morning: '19:00' })
  })

  test('passes a stored maf_hr through', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ maf_hr: 142 })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.maf_hr).toBe(142)
  })

  test('defaults the get-started guide state to shown with nothing marked done', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.onboarding_dismissed_at).toBeNull()
    expect(result.onboarding_manual_done).toEqual([])
  })

  test('passes stored get-started guide state through', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({
      onboarding_dismissed_at: '2026-11-01T10:00:00.000Z',
      onboarding_manual_done: ['ask_ai'],
    })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.onboarding_dismissed_at).toBe('2026-11-01T10:00:00.000Z')
    expect(result.onboarding_manual_done).toEqual(['ask_ai'])
  })

  test('defaults the timeline daily metrics to resting heart rate and passes a stored pick through', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValueOnce(null)
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    expect((await getSettingsResponse('testuser')).timeline_daily_metrics).toEqual(['resting_heart_rate'])

    vi.mocked(db.getUserSettings).mockResolvedValueOnce({
      timeline_daily_metrics: ['steps', 'sleep_duration'],
    })
    expect((await getSettingsResponse('testuser')).timeline_daily_metrics).toEqual([
      'steps',
      'sleep_duration',
    ])
  })

  test('returns formatted response with custom zones', async () => {
    const customZones: HrZoneThresholds = { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 }
    vi.mocked(db.getUserSettings).mockResolvedValue({
      birth_date: '1985-03-15',
      hr_zone_start: customZones,
      rescue_time_key: 'test-key',
    })
    vi.mocked(db.getOAuthToken).mockResolvedValue({ access_token: 'token', provider: 'oura' })

    const result = await getSettingsResponse('testuser')

    expect(result.success).toBe(true)
    expect(result.birth_date).toBe('1985-03-15')
    expect(result.hr_zone_start_source).toBe('custom')
    expect(result.hr_zone_start).toEqual(customZones)
    expect(result.oura_connected).toBe(true)
    expect(result.rescue_time_key_set).toBe(true)
    expect(JSON.stringify(result)).not.toContain('test-key')
  })
})

describe('sync_stale_days', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('mergeSyncStaleDays sets, resets and keeps sources, and answers undefined when none is left', () => {
    expect(mergeSyncStaleDays(undefined, { oura: 5 })).toEqual({ oura: 5 })
    expect(mergeSyncStaleDays({ oura: 5, owntracks: 2 }, { garmin: 0, oura: null })).toEqual({
      garmin: 0,
      owntracks: 2,
    })
    expect(mergeSyncStaleDays({ oura: 5 }, {})).toEqual({ oura: 5 })
    expect(mergeSyncStaleDays({ oura: 5 }, { oura: null })).toBeUndefined()
  })

  test('getSettingsResponse answers the effective days, a stored value (0 included) winning', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ sync_stale_days: { oura: 0, owntracks: 2 } })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const days = (await getSettingsResponse('testuser')).sync_stale_days

    expect(days.oura).toBe(0)
    expect(days.owntracks).toBe(2)
    expect(days.garmin).toBe(3)
    expect(days.android_app).toBe(7)
  })
})

describe('getSettingsResponse derived fields', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    central.getServerSetting.mockImplementation(async () => null)
    central.getLastFmApiKey.mockResolvedValue(null)
    central.isAdmin.mockResolvedValue(false)
  })

  test('says whether the user is an admin', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    expect((await getSettingsResponse('testuser')).is_admin).toBe(false)

    central.isAdmin.mockResolvedValue(true)
    expect((await getSettingsResponse('testuser')).is_admin).toBe(true)
    expect(central.isAdmin).toHaveBeenCalledWith('testuser')
  })

  test('derives every connection/config flag from one read of each source', async () => {
    const serverSettings: Record<string, string> = {
      dropbox_app_key: 'd-key',
      dropbox_app_secret: 'd-secret',
      gravl_client_id: 'g-id',
      gravl_client_secret: 'g-secret',
      oura_client_id: 'o-id',
      strava_client_id: 's-id',
      strava_client_secret: 's-secret',
      withings_client_id: 'w-id',
      withings_client_secret: 'w-secret',
      wahoo_client_id: 'w-id',
      wahoo_client_secret: 'wahoo-secret',
      wahoo_webhook_token: 'wahoo-hook-token',
    }
    central.getServerSetting.mockImplementation(async (key: string) => serverSettings[key] ?? null)
    central.getLastFmApiKey.mockResolvedValue('lastfm-key')
    vi.mocked(db.getUserSettings).mockResolvedValue({ birth_date: '1985-03-15', gravl_api_token: 'pasted' })
    vi.mocked(db.getGoals).mockResolvedValue([])
    const tokens: Record<string, { access_token: string; provider: string } | null> = {
      dropbox: { access_token: 'd-token', provider: 'dropbox' },
      garmin: { access_token: '', provider: 'garmin' },
      garmin_oauth: null,
      gravl: { access_token: 'oauth-token', provider: 'gravl' },
      oura: { access_token: 'o', provider: 'oura' },
      strava: { access_token: 's', provider: 'strava' },
      withings: { access_token: 'w', provider: 'withings' },
      wahoo: { access_token: 'w', provider: 'wahoo' },
    }
    vi.mocked(db.getOAuthToken).mockImplementation(async (_user, provider) => tokens[provider] as never)
    vi.mocked(db.getNextcloudConnection).mockResolvedValueOnce({
      app_password: 'nc-app-password',
      login_name: 'alice',
      server_url: 'https://cloud.example.org',
      user_id: 'alice',
    })

    const result = await getSettingsResponse('testuser')

    expect(db.getUserSettings).toHaveBeenCalledTimes(1)
    expect(result).toMatchObject({
      birth_date: '1985-03-15',
      dropbox_configured: true,
      dropbox_connected: true,
      garmin_connected: false,
      goals: defaultGoals,
      gravl_configured: true,
      gravl_connection: 'oauth',
      hr_zone_start: calculateDefaultHrZones('1985-03-15'),
      hr_zone_start_source: 'age_based',
      lastfm_configured: true,
      nextcloud_connected: true,
      oura_configured: false,
      oura_connected: true,
      strava_configured: true,
      strava_connected: true,
      success: true,
      withings_configured: true,
      withings_connected: true,
      wahoo_configured: true,
      wahoo_connected: true,
    })
    expect(JSON.stringify(result)).not.toMatch(
      /d-key|d-secret|d-token|w-secret|wahoo-secret|wahoo-hook-token|nc-app-password/,
    )
  })

  test('falls back to a pasted Gravl token when the OAuth grant is empty', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ gravl_api_token: 'pasted' })
    vi.mocked(db.getOAuthToken).mockImplementation(async (_user, provider) =>
      provider === 'gravl' ? ({ access_token: '', provider: 'gravl' } as never) : null,
    )

    const result = await getSettingsResponse('testuser')

    expect(result.gravl_connection).toBe('token')
    expect(result.gravl_configured).toBe(false)
    expect(result.lastfm_configured).toBe(false)
  })

  test('reports a Garmin key alone as connected, with its expiry and no session', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockImplementation(async (_user, provider) =>
      provider === 'garmin_personal'
        ? ({
            access_token: '',
            expires_at: new Date('2027-03-01T00:00:00Z'),
            provider,
            refresh_token: 'fake-key',
          } as never)
        : null,
    )

    const result = await getSettingsResponse('testuser')

    expect(result).toMatchObject({
      garmin_connected: true,
      garmin_personal_key: { available: true, connected: true, expires_at: '2027-03-01', refused: false },
      garmin_session_connected: false,
    })
  })

  test('reports a refused key, a session, and the admin switch turned off', async () => {
    central.getServerSetting.mockImplementation(async (key: string) =>
      key === 'garmin_personal_key_enabled' ? (false as never) : null,
    )
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockImplementation(async (_user, provider) =>
      provider === 'garmin_personal'
        ? ({
            access_token: '',
            expires_at: new Date('2027-03-01T00:00:00Z'),
            provider,
            refresh_token: 'fake-key',
            refused_at: new Date(),
          } as never)
        : ({ access_token: 'session', provider } as never),
    )

    const result = await getSettingsResponse('testuser')

    expect(result).toMatchObject({
      garmin_connected: true,
      garmin_personal_key: { available: false, connected: true, expires_at: '2027-03-01', refused: true },
      garmin_session_connected: true,
    })
  })

  test('reports Connect with Garmin with its permissions, and counts it as connected', async () => {
    central.getServerSetting.mockImplementation(async (key: string) =>
      key === 'garmin_client_id' || key === 'garmin_client_secret' ? 'fake-value' : null,
    )
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockImplementation(async (_user, provider) =>
      provider === 'garmin_oauth'
        ? ({ access_token: 'fake-access', provider, scopes: ['HEALTH_EXPORT', 'ACTIVITY_EXPORT'] } as never)
        : null,
    )

    const result = await getSettingsResponse('testuser')

    expect(result).toMatchObject({
      garmin_connected: true,
      garmin_oauth: {
        available: true,
        connected: true,
        delivers: [],
        last_received_at: null,
        needs_reconnect: false,
        permissions: ['HEALTH_EXPORT', 'ACTIVITY_EXPORT'],
      },
      garmin_session_connected: false,
    })
  })

  test('reports a refused Connect with Garmin grant as needing a reconnect, unavailable without credentials', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockImplementation(async (_user, provider) =>
      provider === 'garmin_oauth'
        ? ({ access_token: 'fake-access', provider, refused_at: new Date(), scopes: [] } as never)
        : null,
    )

    const result = await getSettingsResponse('testuser')

    expect(result.garmin_oauth).toEqual({
      available: false,
      connected: true,
      delivers: [],
      history: { requested_back_to: null, status: 'not_started' },
      last_received_at: null,
      needs_reconnect: true,
      permissions: [],
    })
  })

  test('reports when Garmin last pushed data, from the newest garmin_push sync state', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    const provider = 'garmin_push'
    vi.mocked(db.getAllSyncStates).mockResolvedValueOnce([
      { data_type: 'dailies', last_sync_time: new Date('2026-11-16T08:00:00Z'), provider, status: 'idle' },
      { data_type: 'sleeps', last_sync_time: new Date('2026-11-17T06:30:00Z'), provider, status: 'idle' },
      { data_type: 'hrv', provider, status: 'idle' },
    ])

    const result = await getSettingsResponse('testuser')

    expect(db.getAllSyncStates).toHaveBeenCalledWith('testuser', 'garmin_push')
    expect(result.garmin_oauth.last_received_at).toBe('2026-11-17T06:30:00.000Z')
  })

  test('reports the data types Connect with Garmin delivers from fresh pushes', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockImplementation(async (_user, provider) =>
      provider === 'garmin_oauth'
        ? ({ access_token: 'fake-access', provider, scopes: ['HEALTH_EXPORT'] } as never)
        : null,
    )
    const provider = 'garmin_push'
    const recent = new Date(Date.now() - 3_600_000)
    vi.mocked(db.getAllSyncStates).mockResolvedValueOnce([
      { data_type: 'sleeps', last_sync_time: recent, provider, status: 'idle' },
      { data_type: 'activities', last_sync_time: recent, provider, status: 'idle' },
    ])

    const result = await getSettingsResponse('testuser')

    expect(result.garmin_oauth.delivers).toEqual(['sleep'])
  })

  test('reports how the Garmin history requests stand, from the garmin_backfill sync states', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockImplementation(async (_user, provider) =>
      provider === 'garmin_oauth' ? ({ access_token: 'fake-access', provider, scopes: [] } as never) : null,
    )
    const provider = 'garmin_backfill'
    vi.mocked(db.getAllSyncStates).mockImplementation(async (_user, which) =>
      which === provider
        ? [
            {
              data_type: 'connection',
              provider,
              status: 'idle',
              sync_start_date: new Date('2026-11-01T00:00:00Z'),
            },
            {
              data_type: 'dailies',
              history_cursor: new Date('2026-10-02T00:00:00Z'),
              provider,
              status: 'idle',
            },
          ]
        : [],
    )

    const result = await getSettingsResponse('testuser')

    expect(db.getAllSyncStates).toHaveBeenCalledWith('testuser', provider)
    expect(result.garmin_oauth.history).toEqual({
      requested_back_to: '2026-10-02T00:00:00.000Z',
      status: 'requesting',
    })
    vi.mocked(db.getAllSyncStates).mockImplementation(async () => [])
  })

  test('reports nothing_arrived once the history requests recorded it', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockImplementation(async (_user, provider) =>
      provider === 'garmin_oauth' ? ({ access_token: 'fake-access', provider, scopes: [] } as never) : null,
    )
    const provider = 'garmin_backfill'
    const done = {
      history_cursor: new Date('2021-11-02T00:00:00Z'),
      history_version: 1,
      provider,
      status: 'idle' as const,
    }
    vi.mocked(db.getAllSyncStates).mockImplementation(async (_user, which) =>
      which === provider
        ? [
            { data_type: 'connection', error_message: 'nothing_arrived', provider, status: 'idle' },
            ...[
              'dailies',
              'epochs',
              'sleeps',
              'bodyComps',
              'stressDetails',
              'userMetrics',
              'pulseOx',
              'respiration',
              'healthSnapshot',
              'hrv',
              'bloodPressures',
              'skinTemp',
              'activities',
              'activityDetails',
              'moveiq',
              'mct',
            ].map((data_type) => ({ ...done, data_type })),
          ]
        : [],
    )

    const result = await getSettingsResponse('testuser')

    expect(result.garmin_oauth.history).toEqual({
      requested_back_to: '2021-11-02T00:00:00.000Z',
      status: 'nothing_arrived',
    })
    vi.mocked(db.getAllSyncStates).mockImplementation(async () => [])
  })

  test('reports no Gravl connection without a grant or a pasted token', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.gravl_connection).toBeNull()
    expect(result.garmin_connected).toBe(false)
    expect(result.strava_connected).toBe(false)
  })
})

describe('getSettingsResponse with item_icons', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns empty item_icons when none exist', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.success).toBe(true)
    expect(result.item_icons).toEqual({})
    // tag_icons should mirror item_icons for backwards compatibility
    expect(result.tag_icons).toEqual({})
  })

  test('returns stored item_icons and mirrors to tag_icons', async () => {
    const icons = { Coffee: '☕', 'activity:sleep': '😴' }
    vi.mocked(db.getUserSettings).mockResolvedValue({ item_icons: icons })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.success).toBe(true)
    expect(result.item_icons).toEqual(icons)
    expect(result.tag_icons).toEqual(icons)
  })
})

describe('getSettingsResponse with tagMappings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns empty tagMappings when none exist', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.success).toBe(true)
    expect(result.tag_mappings).toEqual({})
  })

  test('returns stored tagMappings', async () => {
    const mappings = {
      '067e2862-8cf8-4307-a621-0636dd379cda': 'Hot Chocolate',
      '4ddc8bc2-911d-467d-8c9d-dac2ece87d0a': 'YinYoga',
    }
    vi.mocked(db.getUserSettings).mockResolvedValue({ tag_mappings: mappings })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await getSettingsResponse('testuser')

    expect(result.success).toBe(true)
    expect(result.tag_mappings).toEqual(mappings)
  })
})

describe('syncProvidersWithNewCredentials', () => {
  test.each([
    [{ rescue_time_key: 'k' }, ['rescuetime']],
    [{ lastfm_username: null }, ['lastfm']],
    [{ calendars: [] }, ['calendar']],
    [{ home_assistant_token: 't' }, ['home_assistant']],
    [{ home_assistant_url: null }, ['home_assistant']],
    [{ home_assistant_token: 't', home_assistant_url: 'https://ha.example.org' }, ['home_assistant']],
    [{ gravl_api_token: null }, ['gravl']],
    [{ birth_date: '1985-03-15', rescue_time_key: 'k' }, ['rescuetime']],
    [{ birth_date: '1985-03-15' }, []],
  ])('%j → %j', (data, expected) => {
    expect(syncProvidersWithNewCredentials(data)).toEqual(expected)
  })

  const work = { name: 'Work', url: 'https://cal.example.org/work.ics' }
  const home = { name: 'Home', url: 'https://cal.example.org/home.ics' }

  test.each([
    ['a renamed calendar', [{ ...work, name: 'Job' }, home], []],
    ['the same calendars in another order', [home, work], []],
    ['a changed URL', [{ ...work, url: 'https://cal.example.org/new.ics' }, home], ['calendar']],
    ['a removed calendar', [home], ['calendar']],
    [
      'an added calendar',
      [work, home, { name: 'Gym', url: 'https://cal.example.org/gym.ics' }],
      ['calendar'],
    ],
    ['a new user name', [{ ...work, username: 'alice' }, home], ['calendar']],
    ['a new password', [{ ...work, password: 'pw', username: 'alice' }, home], ['calendar']],
  ])('calendars against the stored ones: %s', (_case, calendars, expected) => {
    expect(syncProvidersWithNewCredentials({ calendars }, { calendars: [work, home] })).toEqual(expected)
  })

  test('a changed password counts, moving the sign-in out of the URL does not', () => {
    const before = { calendars: [{ name: 'Work', url: 'https://alice:pw@cal.example.org/work.ics' }] }
    const signedIn = { ...work, password: 'pw', username: 'alice' }
    expect(syncProvidersWithNewCredentials({ calendars: [signedIn] }, before)).toEqual([])
    expect(
      syncProvidersWithNewCredentials({ calendars: [{ ...signedIn, password: 'new' }] }, before),
    ).toEqual(['calendar'])
  })

  test('clearing the calendars counts when some were stored', () => {
    expect(syncProvidersWithNewCredentials({ calendars: null }, { calendars: [work] })).toEqual(['calendar'])
  })
})

describe('validateAndUpdateSettings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test("a new or removed source credential clears that source's sync refusals", async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { lastfm_username: 'bob', rescue_time_key: null })

    expect(db.clearSyncAuthFailures).toHaveBeenCalledExactlyOnceWith('testuser', ['rescuetime', 'lastfm'])
  })

  test('an update that touches no source credential clears no sync refusal', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { birth_date: '1985-03-15' })

    expect(db.clearSyncAuthFailures).not.toHaveBeenCalled()
  })

  test('updates birth date with valid input', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValueOnce({ birth_date: '1985-03-15' })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({ birth_date: '1985-03-15' })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { birth_date: '1985-03-15' })

    expect(result.success).toBe(true)
    expect(result.birth_date).toBe('1985-03-15')
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { birth_date: '1985-03-15' }, [])
  })

  test('a null clears the stored key instead of being dropped (#1063)', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValueOnce({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', {
      lastfm_username: 'bob',
      timeline_show_replies: null,
    })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { lastfm_username: 'bob' }, [
      'timeline_show_replies',
    ])
  })

  test('drops hidden pages that are no longer hideable menu paths', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', {
      hidden_pages: ['/meals', '/data-sources/oura', '/settings', '/reminders', '/meals'],
    })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { hidden_pages: ['/meals', '/reminders'] },
      [],
    )
  })

  test('drops pinned pages that are no menu section link, and repeats, keeping the order', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', {
      pinned_pages: ['/strength', '/add', '/meals', '/settings', '/strength', '/admin'],
    })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { pinned_pages: ['/strength', '/meals', '/admin'] },
      [],
    )
  })

  test('unpins every page with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { pinned_pages: null })

    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', {}, ['pinned_pages'])
  })

  test('drops app tabs the bottom bar cannot hold, and repeats, keeping the order', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', {
      app_tabs: ['app:sync', '/nope', '/meals', 'app:sync'],
    })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { app_tabs: ['app:sync', '/meals'] }, [])
  })

  test('goes back to the usual app tabs with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { app_tabs: null })

    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', {}, ['app_tabs'])
  })

  test('forgets the remembered report import mapping with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { report_import_mapping: null })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', {}, ['report_import_mapping'])
  })

  test('stores tz as device_timezone and answers it, and null clears it', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ device_timezone: 'Europe/Stockholm' })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { tz: 'Europe/Stockholm' })
    expect(result.success).toBe(true)
    expect(result.tz).toBe('Europe/Stockholm')
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { device_timezone: 'Europe/Stockholm', tz_follows_device: false },
      [],
    )

    await validateAndUpdateSettings('testuser', { tz: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, [
      'device_timezone',
      'tz_follows_device',
    ])
  })

  test('a zone set with tz_follows_device given stores the flag as given', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { tz: 'Europe/Stockholm', tz_follows_device: true })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith(
      'testuser',
      { device_timezone: 'Europe/Stockholm', tz_follows_device: true },
      [],
    )

    await validateAndUpdateSettings('testuser', { tz: null, tz_follows_device: false })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', { tz_follows_device: false }, [
      'device_timezone',
    ])
  })

  test('tz_follows_device alone is stored, and null clears it', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { tz_follows_device: true })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', { tz_follows_device: true }, [])

    await validateAndUpdateSettings('testuser', { tz_follows_device: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, ['tz_follows_device'])
  })

  test('answers tz_follows_device as stored, true when unset', async () => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    expect((await getSettingsResponse('testuser')).tz_follows_device).toBe(true)

    vi.mocked(db.getUserSettings).mockResolvedValue({ tz_follows_device: false })
    expect((await getSettingsResponse('testuser')).tz_follows_device).toBe(false)
  })

  test('refuses an unknown tz and stores nothing', async () => {
    const result = await validateAndUpdateSettings('testuser', { tz: 'Mars/Olympus' })
    expect(result.success).toBe(false)
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  test('stores maf_hr and clears it with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { maf_hr: 140 })
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { maf_hr: 140 }, [])

    await validateAndUpdateSettings('testuser', { maf_hr: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, ['maf_hr'])
  })

  test('refuses a dashboard whose bar chart breaks a chart filter rule, without saving', async () => {
    const result = await validateAndUpdateSettings('testuser', {
      dashboard: {
        sections: [
          {
            id: 's',
            title: 'Strength',
            type: 'charts',
            widgets: [
              {
                config: {
                  bucket_size: '1w',
                  filter_field: 'sets.exercise.muscle_group',
                  lookback_days: 90,
                  measure: 'set_count',
                  pattern: 'strength_training',
                  source_type: 'activity_type',
                },
                id: 'bar',
                type: 'bar_chart',
              },
            ],
          },
        ],
        version: 1,
      },
    })

    expect(result.success).toBe(false)
    expect(result.error).toBe(MUSCLE_GROUP_FILTER_NEEDS_GROUP)
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  test('stores the timeline daily metrics and resets them to the default with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { timeline_daily_metrics: ['hrv_rmssd', 'weight'] })
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { timeline_daily_metrics: ['hrv_rmssd', 'weight'] },
      [],
    )

    await validateAndUpdateSettings('testuser', { timeline_daily_metrics: [] })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', { timeline_daily_metrics: [] }, [])

    await validateAndUpdateSettings('testuser', { timeline_daily_metrics: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, ['timeline_daily_metrics'])
  })

  test.each([
    ['a metric outside the five', { timeline_daily_metrics: ['heart_rate'] }],
    ['a repeated metric', { timeline_daily_metrics: ['steps', 'steps'] }],
  ])('rejects timeline daily metrics with %s', async (_label, input) => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    vi.mocked(db.upsertUserSettings).mockClear()

    const result = await validateAndUpdateSettings('testuser', input)

    expect(result.success).toBe(false)
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  test('stores the get-started guide dismissal and manual steps, and clears them with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', {
      onboarding_dismissed_at: '2026-11-01T10:00:00.000Z',
      onboarding_manual_done: ['ask_ai'],
    })
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { onboarding_dismissed_at: '2026-11-01T10:00:00.000Z', onboarding_manual_done: ['ask_ai'] },
      [],
    )

    await validateAndUpdateSettings('testuser', {
      onboarding_dismissed_at: null,
      onboarding_manual_done: null,
    })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, [
      'onboarding_dismissed_at',
      'onboarding_manual_done',
    ])
  })

  test.each([
    ['a dismissal that is not a date-time', { onboarding_dismissed_at: 'yesterday' }],
    ['an unknown step id', { onboarding_manual_done: ['learn_to_fly'] }],
  ])('rejects %s', async (_name, input) => {
    vi.mocked(db.upsertUserSettings).mockClear()

    const result = await validateAndUpdateSettings('testuser', input)

    expect(result.success).toBe(false)
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  const zones: HrZoneThresholds = { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 }

  test.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['custom zones set', {}, { hr_zone_start: zones }],
    ['custom zones cleared', { hr_zone_start: zones }, { hr_zone_start: null }],
    ['birth date set', {}, { birth_date: '1985-03-15' }],
    ['birth date cleared', { birth_date: '1985-03-15' }, { birth_date: null }],
    ['maf_hr set', {}, { maf_hr: 140 }],
    ['maf_hr cleared', { maf_hr: 140 }, { maf_hr: null }],
  ])('calls the HR settings hook when the effective inputs change: %s', async (_name, stored, input) => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    const onHrSettingsChanged = vi.fn()

    await validateAndUpdateSettings('testuser', input, onHrSettingsChanged)

    expect(onHrSettingsChanged).toHaveBeenCalledWith('testuser')
  })

  test.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['another key', {}, { lastfm_username: 'bob' }],
    ['the same maf_hr again', { maf_hr: 140 }, { maf_hr: 140 }],
    ['clearing an unset maf_hr', {}, { maf_hr: null }],
    ['a birth date under custom zones', { hr_zone_start: zones }, { birth_date: '1985-03-15' }],
    ['a rejected update', {}, { maf_hr: 300 }],
  ])('does not call the HR settings hook for %s', async (_name, stored, input) => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    const onHrSettingsChanged = vi.fn()

    await validateAndUpdateSettings('testuser', input, onHrSettingsChanged)

    expect(onHrSettingsChanged).not.toHaveBeenCalled()
  })

  const garminZones: HrZoneThresholds = { 1: 98, 2: 117, 3: 137, 4: 156, 5: 176 }

  test('calls the HR settings hook when Garmin zones are chosen', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ garmin_hr_zones: garminZones, hr_zone_start: zones })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    const onHrSettingsChanged = vi.fn()

    await validateAndUpdateSettings('testuser', { hr_zone_source: 'garmin' }, onHrSettingsChanged)

    expect(onHrSettingsChanged).toHaveBeenCalledWith('testuser')
  })

  test('calls the HR settings hook when the Garmin choice is cleared', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({
      garmin_hr_zones: garminZones,
      hr_zone_source: 'garmin',
      hr_zone_start: zones,
    })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    const onHrSettingsChanged = vi.fn()

    await validateAndUpdateSettings('testuser', { hr_zone_source: null }, onHrSettingsChanged)

    expect(onHrSettingsChanged).toHaveBeenCalledWith('testuser')
  })

  test('choosing Garmin zones stores the choice and leaves the custom zones alone', async () => {
    const stored = { garmin_hr_zones: garminZones, hr_zone_start: zones }
    vi.mocked(db.getUserSettings).mockResolvedValueOnce(stored)
    vi.mocked(db.getUserSettings).mockResolvedValue({ ...stored, hr_zone_source: 'garmin' })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { hr_zone_source: 'garmin' })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { hr_zone_source: 'garmin' }, [])
    expect(result).toMatchObject({
      garmin_hr_zones: garminZones,
      hr_zone_source: 'garmin',
      hr_zone_start: garminZones,
      hr_zone_start_source: 'garmin',
    })
  })

  test('choosing Garmin zones is refused while Garmin has reported none', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ hr_zone_start: zones })
    const onHrSettingsChanged = vi.fn()

    const result = await validateAndUpdateSettings(
      'testuser',
      { hr_zone_source: 'garmin' },
      onHrSettingsChanged,
    )

    expect(result.success).toBe(false)
    expect(result.error).toBe('Garmin has not reported heart rate zones for this account')
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
    expect(onHrSettingsChanged).not.toHaveBeenCalled()
  })

  test('clearing the Garmin choice brings back the untouched custom zones', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ garmin_hr_zones: garminZones, hr_zone_start: zones })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { hr_zone_source: null })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', {}, ['hr_zone_source'])
    expect(result).toMatchObject({
      garmin_hr_zones: garminZones,
      hr_zone_source: null,
      hr_zone_start: zones,
      hr_zone_start_source: 'custom',
    })
  })

  test('a client cannot write the Garmin zones', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { garmin_hr_zones: garminZones, maf_hr: 140 })

    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { maf_hr: 140 }, [])
  })

  test('stores a trimmed display name and clears it with null or an empty string', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { display_name: '  Ada Lovelace ' })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', { display_name: 'Ada Lovelace' }, [])

    await validateAndUpdateSettings('testuser', { display_name: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, ['display_name'])

    await validateAndUpdateSettings('testuser', { display_name: '   ' })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, ['display_name'])
  })

  test('rejects a display name over 100 characters', async () => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { display_name: 'x'.repeat(101) })

    expect(result.success).toBe(false)
    expect(result.error).toContain('at most 100 characters')
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  test('returns the display name, null when unset', async () => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    vi.mocked(db.getUserSettings).mockResolvedValue({ display_name: 'Ada' })
    expect((await getSettingsResponse('testuser')).display_name).toBe('Ada')

    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    expect((await getSettingsResponse('testuser')).display_name).toBeNull()
  })

  test.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['set', {}, { display_name: 'Ada' }],
    ['changed', { display_name: 'Ada' }, { display_name: 'Ada Lovelace' }],
    ['cleared', { display_name: 'Ada' }, { display_name: null }],
    ['emptied', { display_name: 'Ada' }, { display_name: '' }],
  ])('calls the profile hook when the display name is %s', async (_name, stored, input) => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    const onHrSettingsChanged = vi.fn()
    const onProfileChanged = vi.fn()

    await validateAndUpdateSettings('testuser', input, onHrSettingsChanged, onProfileChanged)

    expect(onProfileChanged).toHaveBeenCalledWith('testuser')
    expect(onHrSettingsChanged).not.toHaveBeenCalled()
  })

  test.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ['another key', { display_name: 'Ada' }, { lastfm_username: 'bob' }],
    ['the same name again', { display_name: 'Ada' }, { display_name: ' Ada ' }],
    ['clearing an unset name', {}, { display_name: null }],
    ['a rejected update', {}, { display_name: 'x'.repeat(101) }],
  ])('does not call the profile hook for %s', async (_name, stored, input) => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    const onProfileChanged = vi.fn()

    await validateAndUpdateSettings('testuser', input, undefined, onProfileChanged)

    expect(onProfileChanged).not.toHaveBeenCalled()
  })

  test('stores sleep_need_minutes and resets it to the default with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { sleep_need_minutes: 450 })
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { sleep_need_minutes: 450 }, [])

    await validateAndUpdateSettings('testuser', { sleep_need_minutes: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, ['sleep_need_minutes'])
  })

  test('stores the strength rest length and weight step and resets them to the default with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { strength_rest_seconds: 90, strength_weight_step: 5 })
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { strength_rest_seconds: 90, strength_weight_step: 5 },
      [],
    )

    await validateAndUpdateSettings('testuser', { strength_rest_seconds: null, strength_weight_step: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, [
      'strength_rest_seconds',
      'strength_weight_step',
    ])
  })

  test('stores a hold timer with an id filled in, a rest sound, and resets both with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    const { id: _, ...hold } = { ...defaultStrengthHoldTimer, count_in_s: 3 }

    await validateAndUpdateSettings('testuser', {
      strength_hold_timer: hold,
      strength_rest_sound: { sound: 'bell', strikes: 2 },
    })
    const stored = vi.mocked(db.upsertUserSettings).mock.lastCall?.[1] as Partial<UserSettings> | undefined
    expect(stored?.strength_hold_timer).toEqual({ ...hold, id: expect.stringMatching(/^[0-9a-f-]{36}$/) })
    expect(stored?.strength_rest_sound).toEqual({ sound: 'bell', strikes: 2 })

    await validateAndUpdateSettings('testuser', { strength_hold_timer: defaultStrengthHoldTimer })
    const kept = vi.mocked(db.upsertUserSettings).mock.lastCall?.[1] as Partial<UserSettings> | undefined
    expect(kept?.strength_hold_timer?.id).toBe(defaultStrengthHoldTimer.id)

    await validateAndUpdateSettings('testuser', { strength_hold_timer: null, strength_rest_sound: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, [
      'strength_hold_timer',
      'strength_rest_sound',
    ])
  })

  test('stores the strength weight unit and a step of 10, and resets the unit to kg with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { strength_weight_step: 10, strength_weight_unit: 'lb' })
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { strength_weight_step: 10, strength_weight_unit: 'lb' },
      [],
    )

    await validateAndUpdateSettings('testuser', { strength_weight_unit: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, ['strength_weight_unit'])
  })

  test.each([{ strength_rest_seconds: 75 }, { strength_weight_step: 2 }, { strength_weight_unit: 'stone' }])(
    'rejects a strength setting outside its list: %o',
    async (input) => {
      vi.mocked(db.getOAuthToken).mockResolvedValue(null)

      const result = await validateAndUpdateSettings('testuser', input)

      expect(result.success).toBe(false)
      expect(db.upsertUserSettings).not.toHaveBeenCalled()
    },
  )

  test('stores goal_streak_reminders and resets them to the default with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const times = { last_call: null, morning: '06:30' }
    await validateAndUpdateSettings('testuser', { goal_streak_reminders: times })
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { goal_streak_reminders: times }, [])

    await validateAndUpdateSettings('testuser', { goal_streak_reminders: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, ['goal_streak_reminders'])
  })

  test('stores strength_plan_reminder_time and resets it to the default with null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({})
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { strength_plan_reminder_time: '06:45' })
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { strength_plan_reminder_time: '06:45' },
      [],
    )

    await validateAndUpdateSettings('testuser', { strength_plan_reminder_time: null })
    expect(db.upsertUserSettings).toHaveBeenLastCalledWith('testuser', {}, ['strength_plan_reminder_time'])
  })

  test('passes a stored strength_plan_reminder_time through', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ strength_plan_reminder_time: '06:45' })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    expect((await getSettingsResponse('testuser')).strength_plan_reminder_time).toBe('06:45')
  })

  test.each(['7:00', '07:03', '24:00'])('rejects a strength_plan_reminder_time of %s', async (time) => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { strength_plan_reminder_time: time })

    expect(result.success).toBe(false)
  })

  test.each(['7:00', '07:03', '24:00'])('rejects a goal_streak_reminders time of %s', async (morning) => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', {
      goal_streak_reminders: { last_call: '18:00', morning },
    })

    expect(result.success).toBe(false)
  })

  test('rejects a morning plan at or after the last call', async () => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', {
      goal_streak_reminders: { last_call: '18:00', morning: '18:00' },
    })

    expect(result).toMatchObject({
      error: 'The morning plan must be earlier than the last call',
      success: false,
    })
  })

  test.each([120, 800, 450.5])('rejects a sleep_need_minutes of %s', async (value) => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { sleep_need_minutes: value })

    expect(result.success).toBe(false)
  })

  test('rejects a maf_hr out of range', async () => {
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { maf_hr: 300 })

    expect(result.success).toBe(false)
  })

  test('updates HR zones with valid input', async () => {
    const hrZones: HrZoneThresholds = { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 }
    // After update, getUserSettings returns the new zones
    vi.mocked(db.getUserSettings).mockResolvedValue({ hr_zone_start: hrZones })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({ hr_zone_start: hrZones })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { hr_zone_start: hrZones })

    expect(result.success).toBe(true)
    expect(result.hr_zone_start_source).toBe('custom')
  })

  test('rejects invalid birth date format', async () => {
    const result = await validateAndUpdateSettings('testuser', { birth_date: '15-03-1985' })

    expect(result.success).toBe(false)
    expect(result.error).toBeDefined()
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  test('a rejected update still reports whether Connect with Garmin is available', async () => {
    central.getServerSetting.mockImplementation(async (key: string) =>
      key === 'garmin_client_id' || key === 'garmin_client_secret' ? 'fake-value' : null,
    )
    const result = await validateAndUpdateSettings('testuser', { birth_date: '15-03-1985' })

    expect(result.success).toBe(false)
    expect(result.garmin_oauth).toEqual({
      available: true,
      connected: false,
      delivers: [],
      history: { requested_back_to: null, status: 'not_started' },
      last_received_at: null,
      needs_reconnect: false,
      permissions: [],
    })
    central.getServerSetting.mockImplementation(async () => null)
  })

  test('rejects invalid date', async () => {
    const result = await validateAndUpdateSettings('testuser', { birth_date: '2024-13-45' })

    expect(result.success).toBe(false)
    expect(result.error).toBeDefined()
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  test('rejects non-ascending HR zones', async () => {
    const result = await validateAndUpdateSettings('testuser', {
      hr_zone_start: { 1: 100, 2: 90, 3: 120, 4: 140, 5: 160 }, // zone 2 < zone 1
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('ascending')
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  test('clears birth date when set to null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ birth_date: '1985-03-15' })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})

    const result = await validateAndUpdateSettings('testuser', { birth_date: null })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', {}, ['birth_date'])
  })

  test('clears HR zones when set to null', async () => {
    const customZones: HrZoneThresholds = { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 }
    vi.mocked(db.getUserSettings).mockResolvedValue({ hr_zone_start: customZones })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})

    const result = await validateAndUpdateSettings('testuser', { hr_zone_start: null })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', {}, ['hr_zone_start'])
  })

  test('updates tag mappings with valid input', async () => {
    const tagMappings = {
      '067e2862-8cf8-4307-a621-0636dd379cda': 'Hot Chocolate',
      '4ddc8bc2-911d-467d-8c9d-dac2ece87d0a': 'YinYoga',
    }
    vi.mocked(db.getUserSettings).mockResolvedValue({ tag_mappings: tagMappings })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({ tag_mappings: tagMappings })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { tag_mappings: tagMappings })

    expect(result.success).toBe(true)
    expect(result.tag_mappings).toEqual(tagMappings)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { tag_mappings: tagMappings }, [])
  })

  test('clears tag mappings when set to null', async () => {
    const tagMappings = { 'test-uuid': 'Test Tag' }
    vi.mocked(db.getUserSettings).mockResolvedValue({ tag_mappings: tagMappings })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { tag_mappings: null })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', {}, ['tag_mappings'])
  })

  const storedUpdate = () => {
    const update = vi.mocked(db.upsertUserSettings).mock.calls[0][1]
    if (typeof update !== 'function') throw new Error('expected a function update')
    return update
  }

  test('updates item_icons with valid input', async () => {
    const icons = { Coffee: '☕', 'activity:sleep': '😴', 'exercise:Running': '🏃' }
    vi.mocked(db.getUserSettings).mockResolvedValue({ item_icons: icons })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({ item_icons: icons })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { item_icons: icons })

    expect(result.success).toBe(true)
    expect(result.item_icons).toEqual(icons)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', expect.any(Function), [])
    expect(storedUpdate()({})).toEqual({ item_icons: icons })
  })

  test('merges partial item_icons into the icons as stored under the lock', async () => {
    const existingIcons = { Coffee: '☕', 'exercise:Running': '🏃' }
    vi.mocked(db.getUserSettings).mockResolvedValue({ item_icons: existingIcons })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({
      item_icons: { ...existingIcons, 'exercise:Yoga': '🧘' },
    })
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', {
      item_icons: { 'exercise:Yoga': '🧘' },
      maf_hr: 140,
    })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', expect.any(Function), [])
    expect(storedUpdate()({ item_icons: existingIcons, maf_hr: 150 })).toEqual({
      item_icons: { Coffee: '☕', 'exercise:Running': '🏃', 'exercise:Yoga': '🧘' },
      maf_hr: 140,
    })
  })

  test('re-keys name keys by id when merging, keeping those that name no item (#2366)', async () => {
    const work = '11111111-1111-4111-8111-111111111111'
    vi.mocked(db.getActivityTypeDefinitions).mockResolvedValueOnce([
      { aliases: ['coffee'], display_name: 'Coffee', name: 'coffee' } as never,
    ])
    vi.mocked(db.getScreentimeCategories).mockResolvedValueOnce([{ id: work, name: ['Work'] } as never])
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { item_icons: { Coffee: '🍵', 'category:Work': '💼' } })

    expect(storedUpdate()({ item_icons: { 'activity:coffee': '☕', Nowhere: '❓' } })).toEqual({
      item_icons: { 'activity:coffee': '🍵', [`category:${work}`]: '💼', Nowhere: '❓' },
    })
  })

  test('re-keys a deprecated tag_icons map like item_icons, so a name key updates the stored id key', async () => {
    vi.mocked(db.getActivityTypeDefinitions).mockResolvedValueOnce([
      { aliases: [], display_name: 'Coffee', name: 'coffee' } as never,
    ])
    vi.mocked(db.getScreentimeCategories).mockResolvedValueOnce([])
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', { tag_icons: { Coffee: '🔥' } })

    expect(storedUpdate()({ item_icons: { 'activity:coffee': '☕' } })).toEqual({
      item_icons: { 'activity:coffee': '🔥' },
    })
  })

  test('lets item_icons win over tag_icons when one request names the same item in both', async () => {
    vi.mocked(db.getActivityTypeDefinitions).mockResolvedValueOnce([
      { aliases: ['coffee'], display_name: 'Coffee', name: 'coffee' } as never,
    ])
    vi.mocked(db.getScreentimeCategories).mockResolvedValueOnce([])
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    await validateAndUpdateSettings('testuser', {
      item_icons: { coffee: '🍵' },
      tag_icons: { Coffee: '🔥', Tea: '🫖' },
    })

    expect(storedUpdate()({})).toEqual({ item_icons: { 'activity:coffee': '🍵', Tea: '🫖' } })
  })

  test('clears item_icons when set to null', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ item_icons: { Coffee: '☕' } })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { item_icons: null })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', {}, ['item_icons'])
  })
})

describe('search_indexing', () => {
  const allOff = {
    articles: false,
    challenges: false,
    dashboards: false,
    exercises: false,
    posts: false,
    profile: false,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
  })

  test('reads as all off when nothing is stored', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)

    expect((await getSettingsResponse('testuser')).search_indexing).toEqual(allOff)
    expect(await getSearchIndexing('testuser')).toEqual(allOff)
  })

  test('reads the stored switches', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ search_indexing: { ...allOff, articles: true } })

    expect((await getSettingsResponse('testuser')).search_indexing).toEqual({ ...allOff, articles: true })
    expect(await getSearchIndexing('testuser')).toEqual({ ...allOff, articles: true })
  })

  test('reads a switch the stored value does not have as off', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ search_indexing: { articles: true } })

    expect((await getSettingsResponse('testuser')).search_indexing).toEqual({ ...allOff, articles: true })
    expect(await getSearchIndexing('testuser')).toEqual({ ...allOff, articles: true })
  })

  test('a partial update hands only the switches it names to the store, which merges them', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({
      search_indexing: { ...allOff, articles: true, profile: true },
    })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})

    const result = await validateAndUpdateSettings('testuser', {
      search_indexing: { profile: false, posts: true },
    })

    expect(result.success).toBe(true)
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { search_indexing: { profile: false, posts: true } },
      [],
    )
  })

  test('an update that does not mention it leaves it alone', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ search_indexing: { ...allOff, posts: true } })
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})

    await validateAndUpdateSettings('testuser', { weather_enabled: true })

    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', { weather_enabled: true }, [])
  })

  test('refuses an unknown kind without storing anything', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)

    const result = await validateAndUpdateSettings('testuser', { search_indexing: { blog: true } })

    expect(result.success).toBe(false)
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })
})

describe('buildTagMappingUpdates', () => {
  test('builds mapping update without icon', () => {
    const result = buildTagMappingUpdates({}, 'tag_abc123', 'Coffee', undefined, 'coffee')

    expect(result).toEqual({ tag_mappings: { tag_abc123: 'Coffee' } })
    expect(result.item_icons).toBeUndefined()
  })

  test('stores the icon under the id key of the type', () => {
    const result = buildTagMappingUpdates({}, 'tag_abc123', 'Coffee', '☕', 'coffee')

    expect(result).toEqual({
      item_icons: { 'activity:coffee': '☕' },
      tag_mappings: { tag_abc123: 'Coffee' },
    })
  })

  test('preserves existing mappings and icons', () => {
    const settings = {
      item_icons: { 'activity:running': '🏃' },
      tag_mappings: { tag_xyz: 'Running' },
    }

    const result = buildTagMappingUpdates(settings, 'tag_abc', 'Coffee', '☕', 'coffee')

    expect(result.tag_mappings).toEqual({ tag_abc: 'Coffee', tag_xyz: 'Running' })
    expect(result.item_icons).toEqual({ 'activity:coffee': '☕', 'activity:running': '🏃' })
  })

  test('replaces the name keys from before with the id key', () => {
    const settings = { item_icons: { Coffee: '🍵', tag_abc: '🍵' } }

    const result = buildTagMappingUpdates(settings, 'tag_abc', 'Coffee', '☕', 'coffee')

    expect(result.item_icons).toEqual({ 'activity:coffee': '☕' })
  })

  test('clears icon when empty string is provided', () => {
    const settings = {
      item_icons: { 'activity:coffee': '☕', Running: '🏃' },
      tag_mappings: { tag_abc: 'Coffee' },
    }

    const result = buildTagMappingUpdates(settings, 'tag_abc', 'Coffee', '', 'coffee')

    expect(result.item_icons).toEqual({ Running: '🏃' })
  })

  test('clears icon by id key, display name and tag_key', () => {
    const settings = {
      item_icons: { Coffee: '☕', 'activity:coffee': '☕', tag_abc: '☕' },
      tag_mappings: { tag_abc: 'Coffee' },
    }

    const result = buildTagMappingUpdates(settings, 'tag_abc', 'Coffee', '', 'coffee')

    expect(result.item_icons).toEqual({})
  })
})

describe('setTagMapping', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  const settingsUpdate = () => {
    const update = vi.mocked(db.upsertUserSettingsIn).mock.calls[0][1]
    if (typeof update !== 'function') throw new Error('expected a function update')
    return update
  }

  test('resolves the type, moves the activities to it and saves the mapping in one transaction', async () => {
    vi.mocked(db.resolveOrCreateActivityType).mockResolvedValue('morning_coffee')
    vi.mocked(db.upsertUserSettingsIn).mockResolvedValue({
      item_icons: { 'activity:morning_coffee': '☕' },
      tag_mappings: { concurrent: 'Concurrent', existing: 'Existing', tag_abc: 'Morning Coffee' },
    })
    vi.mocked(db.updateActivityTypeByTagKey).mockResolvedValue(1)

    const result = await setTagMapping('testuser', 'tag_abc', 'Morning Coffee', '☕')

    expect(result).toEqual({ concurrent: 'Concurrent', existing: 'Existing', tag_abc: 'Morning Coffee' })
    expect(db.withUserTransaction).toHaveBeenCalledWith('testuser', expect.any(Function))
    expect(db.resolveOrCreateActivityType).toHaveBeenCalledWith('tx', 'Morning Coffee')
    expect(db.updateActivityTypeByTagKey).toHaveBeenCalledWith('tx', 'tag_abc', 'morning_coffee')
    expect(db.upsertUserSettingsIn).toHaveBeenCalledWith('tx', expect.any(Function))
    expect(settingsUpdate()({ tag_mappings: { existing: 'Existing' } })).toEqual({
      item_icons: { 'activity:morning_coffee': '☕' },
      tag_mappings: { existing: 'Existing', tag_abc: 'Morning Coffee' },
    })
    expect(db.getUserSettings).not.toHaveBeenCalled()
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  test('sets mapping without icon', async () => {
    vi.mocked(db.resolveOrCreateActivityType).mockResolvedValue('coffee')
    vi.mocked(db.upsertUserSettingsIn).mockResolvedValue({ tag_mappings: { tag_abc: 'Coffee' } })
    vi.mocked(db.updateActivityTypeByTagKey).mockResolvedValue(0)

    const result = await setTagMapping('testuser', 'tag_abc', 'Coffee')

    expect(result).toEqual({ tag_abc: 'Coffee' })
    expect(settingsUpdate()({})).toEqual({ tag_mappings: { tag_abc: 'Coffee' } })
  })

  test('saves nothing when the activities cannot be moved', async () => {
    vi.mocked(db.resolveOrCreateActivityType).mockResolvedValue('coffee')
    vi.mocked(db.updateActivityTypeByTagKey).mockRejectedValue(new Error('boom'))

    await expect(setTagMapping('testuser', 'tag_abc', 'Coffee')).rejects.toThrow('boom')
    expect(db.upsertUserSettingsIn).not.toHaveBeenCalled()
  })
})

describe('getTagMappings', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns mappings and icons from settings', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({
      item_icons: { Coffee: '☕' },
      tag_mappings: { tag_abc: 'Coffee' },
    })

    const result = await getTagMappings('testuser')

    expect(result).toEqual({
      icons: { Coffee: '☕' },
      mappings: { tag_abc: 'Coffee' },
    })
  })

  test('returns empty objects when no settings', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)

    const result = await getTagMappings('testuser')

    expect(result).toEqual({ icons: {}, mappings: {} })
  })
})

describe('hrZonesFromSettings', () => {
  const garminZones: HrZoneThresholds = { 1: 98, 2: 117, 3: 137, 4: 156, 5: 176 }
  const ownZones: HrZoneThresholds = { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 }

  test('the Garmin choice wins over custom and age-based zones', () => {
    expect(
      hrZonesFromSettings({
        birth_date: '1985-03-15',
        garmin_hr_zones: garminZones,
        hr_zone_source: 'garmin',
        hr_zone_start: ownZones,
      }),
    ).toEqual({ source: 'garmin', zones: garminZones })
  })

  test('without stored Garmin zones the Garmin choice falls back', () => {
    expect(hrZonesFromSettings({ hr_zone_source: 'garmin', hr_zone_start: ownZones })).toEqual({
      source: 'custom',
      zones: ownZones,
    })
    expect(hrZonesFromSettings({ birth_date: '1985-03-15', hr_zone_source: 'garmin' })).toEqual({
      source: 'age_based',
      zones: calculateDefaultHrZones('1985-03-15'),
    })
  })

  test('stored Garmin zones are not used without the choice', () => {
    expect(hrZonesFromSettings({ garmin_hr_zones: garminZones, hr_zone_start: ownZones })).toEqual({
      source: 'custom',
      zones: ownZones,
    })
  })

  test('custom zones win over a birth date', () => {
    const customZones: HrZoneThresholds = { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 }
    expect(hrZonesFromSettings({ birth_date: '1985-03-15', hr_zone_start: customZones })).toEqual({
      source: 'custom',
      zones: customZones,
    })
  })

  test('age-based zones from a birth date', () => {
    expect(hrZonesFromSettings({ birth_date: '1985-03-15' })).toEqual({
      source: 'age_based',
      zones: calculateDefaultHrZones('1985-03-15'),
    })
  })

  test('default zones without settings', () => {
    expect(hrZonesFromSettings({})).toEqual({ source: 'default', zones: calculateDefaultHrZones(null) })
  })
})

describe('lowHrCeiling', () => {
  const zones: HrZoneThresholds = { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 }

  test('the MAF setting wins', () => {
    expect(lowHrCeiling({ maf_hr: 142 }, zones)).toBe(142)
  })

  test('falls back to the zone-2 upper bound (start of zone 3)', () => {
    expect(lowHrCeiling({}, zones)).toBe(121)
  })
})

describe('getEffectiveHrZones', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns custom zones when configured', async () => {
    const customZones: HrZoneThresholds = { 1: 86, 2: 103, 3: 121, 4: 138, 5: 155 }
    vi.mocked(db.getUserSettings).mockResolvedValue({
      birth_date: '1985-03-15',
      hr_zone_start: customZones,
    })

    const { zones, source } = await getEffectiveHrZones('testuser')

    expect(zones).toEqual(customZones)
    expect(source).toBe('custom')
  })

  test('returns age-based zones when birth date set but no custom zones', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({
      birth_date: '1985-03-15',
    })

    const { zones, source } = await getEffectiveHrZones('testuser')

    expect(source).toBe('age_based')
    // Zones should be calculated from birth date
    expect(zones[1]).toBeLessThan(zones[2])
  })

  test('returns default zones when no settings configured', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)

    const { zones, source } = await getEffectiveHrZones('testuser')

    expect(source).toBe('default')
    expect(zones).toEqual({
      1: 90,
      2: 108,
      3: 126,
      4: 144,
      5: 162,
    })
  })
})

describe('computeHrZoneSecs', () => {
  const defaultZones: HrZoneThresholds = {
    1: 90, // Zone 1: 90-107
    2: 108, // Zone 2: 108-125
    3: 126, // Zone 3: 126-143
    4: 144, // Zone 4: 144-161
    5: 162, // Zone 5: 162+
  }

  test('returns all zeros for empty data', () => {
    const result = computeHrZoneSecs([], defaultZones)

    expect(result).toEqual({ 0: 0, 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 })
  })

  test('correctly buckets HR into zone 0 (below zone 1)', () => {
    const hrData: [Date, number][] = [
      [new Date('2024-01-15T10:00:00Z'), 80],
      [new Date('2024-01-15T10:00:02Z'), 85],
    ]

    const result = computeHrZoneSecs(hrData, defaultZones)

    // 2 seconds between samples, plus some time for the last sample
    expect(result[0]).toBeGreaterThan(0)
    expect(result[1]).toBe(0)
    expect(result[2]).toBe(0)
  })

  test('correctly buckets HR into zone 1', () => {
    const hrData: [Date, number][] = [
      [new Date('2024-01-15T10:00:00Z'), 95],
      [new Date('2024-01-15T10:00:02Z'), 100],
    ]

    const result = computeHrZoneSecs(hrData, defaultZones)

    expect(result[0]).toBe(0)
    expect(result[1]).toBeGreaterThan(0)
  })

  test('correctly buckets HR into zone 5', () => {
    const hrData: [Date, number][] = [
      [new Date('2024-01-15T10:00:00Z'), 175],
      [new Date('2024-01-15T10:00:02Z'), 180],
    ]

    const result = computeHrZoneSecs(hrData, defaultZones)

    expect(result[5]).toBeGreaterThan(0)
  })

  test('counts a sample until the next one for gaps up to 60 seconds', () => {
    const hrData: [Date, number][] = Array.from({ length: 11 }, (_, i) => [
      new Date(Date.parse('2024-01-15T10:00:00Z') + i * 12_000),
      130,
    ])

    const result = computeHrZoneSecs(hrData, defaultZones)

    expect(result[3]).toBe(132)
  })

  test('caps time gap at 60 seconds', () => {
    const hrData: [Date, number][] = [
      [new Date('2024-01-15T10:00:00Z'), 95],
      [new Date('2024-01-15T10:05:00Z'), 100],
    ]

    const result = computeHrZoneSecs(hrData, defaultZones)

    expect(result[1]).toBe(120)
  })

  test('handles mixed zones correctly', () => {
    const hrData: [Date, number][] = [
      [new Date('2024-01-15T10:00:00Z'), 80], // Zone 0
      [new Date('2024-01-15T10:00:02Z'), 95], // Zone 1
      [new Date('2024-01-15T10:00:04Z'), 110], // Zone 2
      [new Date('2024-01-15T10:00:06Z'), 130], // Zone 3
      [new Date('2024-01-15T10:00:08Z'), 150], // Zone 4
      [new Date('2024-01-15T10:00:10Z'), 170], // Zone 5
    ]

    const result = computeHrZoneSecs(hrData, defaultZones)

    // Each sample should have 2 seconds
    expect(result[0]).toBe(2)
    expect(result[1]).toBe(2)
    expect(result[2]).toBe(2)
    expect(result[3]).toBe(2)
    expect(result[4]).toBe(2)
    expect(result[5]).toBeGreaterThan(0) // Last sample uses mean gap
  })

  test('uses mean gap time for last sample', () => {
    const hrData: [Date, number][] = [
      [new Date('2024-01-15T10:00:00Z'), 95],
      [new Date('2024-01-15T10:00:02Z'), 95],
      [new Date('2024-01-15T10:00:04Z'), 95],
      [new Date('2024-01-15T10:00:06Z'), 95], // Last sample
    ]

    const result = computeHrZoneSecs(hrData, defaultZones)

    // 3 gaps of 2 seconds = 6 seconds, plus mean gap (2 seconds) for last sample = 8 total
    expect(result[1]).toBe(8)
  })

  test('single sample gets default time', () => {
    const hrData: [Date, number][] = [[new Date('2024-01-15T10:00:00Z'), 95]]

    const result = computeHrZoneSecs(hrData, defaultZones)

    // Single sample gets 1 second default
    expect(result[1]).toBe(1)
  })

  test('boundary values are handled correctly', () => {
    const zones: HrZoneThresholds = { 1: 100, 2: 120, 3: 140, 4: 160, 5: 180 }

    // Test exact boundary values
    const hrData: [Date, number][] = [
      [new Date('2024-01-15T10:00:00Z'), 99], // Zone 0 (below 100)
      [new Date('2024-01-15T10:00:02Z'), 100], // Zone 1 (>= 100)
      [new Date('2024-01-15T10:00:04Z'), 119], // Zone 1 (< 120)
      [new Date('2024-01-15T10:00:06Z'), 120], // Zone 2 (>= 120)
    ]

    const result = computeHrZoneSecs(hrData, zones)

    expect(result[0]).toBe(2) // First sample below zone 1
    expect(result[1]).toBe(4) // Two samples in zone 1
  })
})

describe('calendar sign-ins', () => {
  const url = 'https://cloud.example.org/home.ics'
  const home = { name: 'Home', password: 's3cret', url, username: 'alice' }
  const legacy = { name: 'Old', url: 'https://bob:hunter2@cal.example.org/old.ics' }
  const secret = { name: 'Secret', url: 'https://cal.example.org/private-abc/basic.ics?key=token-def' }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
    vi.mocked(db.getUserSettings).mockResolvedValue({ calendars: [home] })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const storedCalendars = () => {
    const update = vi.mocked(db.upsertUserSettings).mock.lastCall?.[1]
    if (typeof update !== 'object') throw new Error('expected a plain update')
    return update.calendars
  }

  test('the response never carries a password or an address, only whether a password is set and the host', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ calendars: [home, legacy, secret] })
    const result = await getSettingsResponse('testuser')
    expect(JSON.stringify(result)).not.toMatch(/s3cret|hunter2|home\.ics|old\.ics|private-abc|token-def/)
    expect(result.calendars).toEqual([
      {
        host: 'cloud.example.org',
        name: 'Home',
        password_set: true,
        ref: calendarRef(url),
        username: 'alice',
      },
      {
        host: 'cal.example.org',
        name: 'Old',
        password_set: true,
        ref: calendarRef('https://cal.example.org/old.ics'),
        username: 'bob',
      },
      { host: 'cal.example.org', name: 'Secret', password_set: false, ref: calendarRef(secret.url) },
    ])
  })

  test('either of two stored calendars sharing a name can be removed from the list as read', async () => {
    const pair = [home, { ...secret, name: 'Home' }]
    vi.mocked(db.getUserSettings).mockResolvedValue({ calendars: pair })
    const { calendars } = await getSettingsResponse('testuser')
    for (const index of [0, 1]) {
      const result = await validateAndUpdateSettings('testuser', { calendars: [calendars[index]] })
      expect(result.success).toBe(true)
      expect(storedCalendars()).toEqual([pair[index]])
    }
  })

  test('the list as the response shows it, sent back, keeps every URL and password and clears no refusal', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue({ calendars: [home, legacy, secret] })
    const { calendars } = await getSettingsResponse('testuser')
    expect(calendars.some((calendar) => 'url' in calendar)).toBe(false)
    await validateAndUpdateSettings('testuser', { calendars })
    expect(storedCalendars()).toEqual([
      home,
      { name: 'Old', password: 'hunter2', url: 'https://cal.example.org/old.ics', username: 'bob' },
      secret,
    ])
    expect(db.clearSyncAuthFailures).not.toHaveBeenCalled()
  })

  test('a calendar without a URL is refused when none of that name is stored', async () => {
    const result = await validateAndUpdateSettings('testuser', {
      calendars: [{ name: 'Home', username: 'alice' }, { name: 'Gym' }],
      goals: [],
    })
    expect(result).toMatchObject({
      error: 'The calendar Gym is not saved yet, so it needs its URL',
      success: false,
    })
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
    expect(db.replaceGoals).not.toHaveBeenCalled()
  })

  test('null clears the calendars', async () => {
    await validateAndUpdateSettings('testuser', { calendars: null })
    expect(vi.mocked(db.upsertUserSettings).mock.lastCall?.[2]).toEqual(['calendars'])
  })

  test('changing the URL drops the password', async () => {
    const moved = { name: 'Home', url: 'https://evil.example.com/home.ics', username: 'alice' }
    await validateAndUpdateSettings('testuser', { calendars: [moved] })
    expect(storedCalendars()).toEqual([moved])
  })

  test('a new password clears the refusal', async () => {
    await validateAndUpdateSettings('testuser', { calendars: [{ ...home, password: 'newer' }] })
    expect(storedCalendars()).toEqual([{ ...home, password: 'newer' }])
    expect(db.clearSyncAuthFailures).toHaveBeenCalledExactlyOnceWith('testuser', ['calendar'])
  })

  test('a sign-in over http is refused, also a kept password or a user name alone, unless private addresses are allowed', async () => {
    vi.stubEnv('CALENDAR_ALLOW_PRIVATE_ADDRESSES', '')
    const lan = { ...home, url: 'http://nextcloud.lan/home.ics' }
    const { password: _password, ...kept } = lan
    vi.mocked(db.getUserSettings).mockResolvedValue({ calendars: [lan] })

    const token = { name: lan.name, url: 'http://token@nextcloud.lan/home.ics' }
    for (const calendar of [lan, kept, { ...lan, password: null }, token]) {
      const result = await validateAndUpdateSettings('testuser', { calendars: [calendar], goals: [] })
      expect(result).toMatchObject({
        error: `The calendar ${lan.name} has a sign-in, so its URL must use https`,
        success: false,
      })
    }
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
    expect(db.replaceGoals).not.toHaveBeenCalled()

    const without = await validateAndUpdateSettings('testuser', {
      calendars: [{ ...lan, password: null, username: null }],
    })
    expect(without.success).toBe(true)
    const webcal = { ...home, url: 'webcal://cloud.example.org/home.ics' }
    expect((await validateAndUpdateSettings('testuser', { calendars: [webcal] })).success).toBe(true)

    vi.stubEnv('CALENDAR_ALLOW_PRIVATE_ADDRESSES', 'true')
    expect((await validateAndUpdateSettings('testuser', { calendars: [lan] })).success).toBe(true)
  })

  test('a repeated name is refused', async () => {
    const result = await validateAndUpdateSettings('testuser', { calendars: [home, { name: 'Home ', url }] })
    expect(result).toMatchObject({ error: 'Calendar names must be unique: Home', success: false })
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })

  test('the name of a chosen Nextcloud calendar is refused', async () => {
    const chosen = {
      color: null,
      ctag: null,
      display_name: 'Home',
      error: null,
      href: '/remote.php/dav/calendars/alice/home/',
      last_synced_at: null,
      name: 'Home',
    }
    vi.mocked(db.getNextcloudCalendars).mockResolvedValueOnce([chosen])
    const result = await validateAndUpdateSettings('testuser', { calendars: [home] })
    expect(result).toMatchObject({
      error: 'Calendar names must be unique: Home is a Nextcloud calendar',
      success: false,
    })
    expect(db.upsertUserSettings).not.toHaveBeenCalled()

    vi.mocked(db.getNextcloudCalendars).mockResolvedValueOnce([{ ...chosen, name: 'Home (Nextcloud)' }])
    expect((await validateAndUpdateSettings('testuser', { calendars: [home] })).success).toBe(true)
  })

  test('the Nextcloud calendars are only read when the calendars change', async () => {
    await validateAndUpdateSettings('testuser', { lastfm_username: 'me' })
    expect(db.getNextcloudCalendars).not.toHaveBeenCalled()
  })
})

describe('Home Assistant settings', () => {
  const TOKEN = 'ha-long-lived-token-xyz'
  const stored = {
    home_assistant_entity_id: 'device_tracker.pixel_8',
    home_assistant_token: TOKEN,
    home_assistant_url: 'https://ha.example.org',
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.getOAuthToken).mockResolvedValue(null)
    vi.mocked(db.upsertUserSettings).mockResolvedValue({})
  })

  test('the response never carries the token, only whether one is set', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    const result = await getSettingsResponse('testuser')
    expect(JSON.stringify(result)).not.toContain(TOKEN)
    expect(result).toMatchObject({
      home_assistant_entity_id: 'device_tracker.pixel_8',
      home_assistant_token_set: true,
      home_assistant_url: 'https://ha.example.org',
    })
    expect(result).not.toHaveProperty('home_assistant_token')
  })

  test('home_assistant_token_set is false without a token', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(null)
    const result = await getSettingsResponse('testuser')
    expect(result.home_assistant_token_set).toBe(false)
    expect(result.home_assistant_url).toBeNull()
  })

  test('normalizeHomeAssistantUrl drops trailing slashes', () => {
    expect(normalizeHomeAssistantUrl('https://ha.example.org/')).toBe('https://ha.example.org')
    expect(normalizeHomeAssistantUrl('https://ha.example.org:8123/ha//')).toBe(
      'https://ha.example.org:8123/ha',
    )
  })

  test.each([
    ['another origin', { home_assistant_url: 'https://evil.example.com' }, true],
    ['another port', { home_assistant_url: 'https://ha.example.org:8443' }, true],
    ['a cleared URL', { home_assistant_url: null }, true],
    ['only the path', { home_assistant_url: 'https://ha.example.org/ha' }, false],
    ['a trailing slash', { home_assistant_url: 'https://ha.example.org/' }, false],
    [
      'a new token with the move',
      { home_assistant_token: 'new', home_assistant_url: 'https://evil.example.com' },
      false,
    ],
    ['an untouched URL', { home_assistant_entity_id: 'person.me' }, false],
  ])('shouldClearHomeAssistantToken: %s → %s', (_label, data, expected) => {
    expect(shouldClearHomeAssistantToken(stored, data)).toBe(expected)
  })

  test('shouldClearHomeAssistantToken: nothing to clear without a stored token', () => {
    expect(shouldClearHomeAssistantToken({}, { home_assistant_url: 'https://ha.example.org' })).toBe(false)
  })

  test('moving the URL to another origin clears the stored token', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    await validateAndUpdateSettings('testuser', { home_assistant_url: 'https://evil.example.com/' })
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { home_assistant_url: 'https://evil.example.com' },
      ['home_assistant_token'],
    )
  })

  test('changing only the path keeps the token and normalises the trailing slash', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    await validateAndUpdateSettings('testuser', { home_assistant_url: 'https://ha.example.org/ha/' })
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { home_assistant_url: 'https://ha.example.org/ha' },
      [],
    )
  })

  test('a new token in the same update is kept', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    await validateAndUpdateSettings('testuser', {
      home_assistant_token: 'fresh',
      home_assistant_url: 'https://other.example.org',
    })
    expect(db.upsertUserSettings).toHaveBeenCalledWith(
      'testuser',
      { home_assistant_token: 'fresh', home_assistant_url: 'https://other.example.org' },
      [],
    )
  })

  test('clearing the URL clears the token with it', async () => {
    vi.mocked(db.getUserSettings).mockResolvedValue(stored)
    await validateAndUpdateSettings('testuser', { home_assistant_url: null })
    expect(db.upsertUserSettings).toHaveBeenCalledWith('testuser', {}, [
      'home_assistant_url',
      'home_assistant_token',
    ])
  })

  test('rejects a URL with credentials, query or another scheme', async () => {
    for (const url of ['https://u:p@ha.example.org', 'https://ha.example.org/?x=1', 'ftp://ha.example.org']) {
      const result = await validateAndUpdateSettings('testuser', { home_assistant_url: url })
      expect(result.success).toBe(false)
    }
    expect(db.upsertUserSettings).not.toHaveBeenCalled()
  })
})
