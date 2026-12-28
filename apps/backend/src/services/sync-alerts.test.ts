import { effectiveSyncStaleDays } from '@aurboda/api-spec'
import { describe, expect, it, vi } from 'vitest'

import {
  authFailedNotification,
  authFailureStarts,
  connectedPulledSources,
  garminKeyCovered,
  raiseSyncAlerts,
  type SyncAlertDeps,
  type SyncAlertSettings,
  staleLookbackSince,
  staleNotification,
  staleSources,
} from './sync-alerts.ts'

const NOW = new Date('2026-12-14T12:00:00Z')
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000)

const disconnected: SyncAlertSettings = {
  calendars: [],
  dropbox_connected: false,
  garmin_connected: false,
  garmin_oauth: {
    available: true,
    connected: false,
    delivers: [],
    history: { requested_back_to: null, status: 'not_started' },
    last_received_at: null,
    needs_reconnect: false,
    permissions: [],
  },
  garmin_personal_key: { available: true, connected: false, expires_at: null, refused: false },
  garmin_session_connected: false,
  nextcloud_connected: false,
  gravl_connection: null,
  home_assistant_entity_id: null,
  home_assistant_token_set: false,
  home_assistant_url: null,
  lastfm_configured: true,
  lastfm_username: null,
  oura_connected: false,
  rescue_time_key_set: false,
  strava_connected: false,
  withings_connected: false,
  sync_stale_days: effectiveSyncStaleDays({}),
  wahoo_connected: false,
}

const settingsWith = (patch: Partial<SyncAlertSettings>): SyncAlertSettings => ({ ...disconnected, ...patch })

const everythingConnected = settingsWith({
  calendars: [{ name: 'Work', host: 'example.com', password_set: false, ref: '0123456789abcdef' }],
  garmin_connected: true,
  garmin_session_connected: true,
  gravl_connection: 'oauth',
  home_assistant_entity_id: 'device_tracker.phone',
  home_assistant_token_set: true,
  home_assistant_url: 'https://ha.example.org',
  lastfm_username: 'listener',
  oura_connected: true,
  rescue_time_key_set: true,
  strava_connected: true,
})

describe('connectedPulledSources', () => {
  it('lists nothing for a fresh account', () => {
    expect([...connectedPulledSources(disconnected, 0)]).toEqual([])
  })

  it('lists every connected pulled source, and Health Bridge with a paired device', () => {
    expect([...connectedPulledSources(everythingConnected, 1)].sort()).toEqual([
      'calendars',
      'garmin',
      'gravl',
      'health_bridge',
      'home_assistant',
      'lastfm',
      'oura',
      'rescuetime',
      'strava',
    ])
  })

  it('needs the server to have a Last.fm key and Home Assistant to be fully set up', () => {
    const connected = connectedPulledSources(
      settingsWith({
        home_assistant_url: 'https://ha.example.org',
        lastfm_configured: false,
        lastfm_username: 'x',
      }),
      0,
    )
    expect(connected.has('lastfm')).toBe(false)
    expect(connected.has('home_assistant')).toBe(false)
  })
})

describe('garminKeyCovered', () => {
  const keyOnly = (key: Partial<SyncAlertSettings['garmin_personal_key']>) =>
    settingsWith({
      garmin_connected: true,
      garmin_personal_key: {
        available: true,
        connected: true,
        expires_at: '2027-06-01',
        refused: false,
        ...key,
      },
    })

  it('is true for a refused or expired key that is the only connection', () => {
    expect(garminKeyCovered(keyOnly({ refused: true }), NOW)).toBe(true)
    expect(garminKeyCovered(keyOnly({ expires_at: '2026-12-13' }), NOW)).toBe(true)
  })

  it('is false for a working key, an expiry today, or when a session or Connect with Garmin also connects', () => {
    expect(garminKeyCovered(keyOnly({}), NOW)).toBe(false)
    expect(garminKeyCovered(keyOnly({ expires_at: '2026-12-14' }), NOW)).toBe(false)
    expect(garminKeyCovered({ ...keyOnly({ refused: true }), garmin_session_connected: true }, NOW)).toBe(
      false,
    )
    expect(
      garminKeyCovered(
        { ...keyOnly({ refused: true }), garmin_oauth: { ...disconnected.garmin_oauth, connected: true } },
        NOW,
      ),
    ).toBe(false)
  })
})

describe('authFailureStarts', () => {
  const t1 = new Date('2026-12-01T00:00:00Z')
  const t2 = new Date('2026-12-02T00:00:00Z')

  it('maps refused grants and failing sync rows to their sources', () => {
    expect(
      authFailureStarts({
        refusedGrants: [
          { provider: 'oura', refused_at: t1 },
          { provider: 'strava', refused_at: t2 },
        ],
        settings: everythingConnected,
        syncAuthFailures: [
          { auth_failed_at: t1, data_type: 'workouts', provider: 'gravl' },
          { auth_failed_at: t2, data_type: 'locations', provider: 'home_assistant' },
          { auth_failed_at: t1, data_type: 'productivity', provider: 'rescuetime' },
          { auth_failed_at: t2, data_type: 'scrobbles', provider: 'lastfm' },
          { auth_failed_at: t1, data_type: 'Work', provider: 'calendar' },
        ],
      }),
    ).toEqual({
      calendars: t1,
      gravl: t1,
      home_assistant: t2,
      lastfm: t2,
      oura: t1,
      rescuetime: t1,
      strava: t2,
    })
  })

  it('maps a refused Dropbox grant to dropbox while Dropbox is connected', () => {
    const refusedGrants = [{ provider: 'dropbox', refused_at: t1 }]
    expect(
      authFailureStarts({
        refusedGrants,
        settings: settingsWith({ dropbox_connected: true }),
        syncAuthFailures: [],
      }),
    ).toEqual({ dropbox: t1 })
    expect(authFailureStarts({ refusedGrants, settings: disconnected, syncAuthFailures: [] })).toEqual({})
  })

  it('maps a refused Nextcloud sync to nextcloud while Nextcloud is connected', () => {
    const syncAuthFailures = [{ auth_failed_at: t1, data_type: 'calendars', provider: 'nextcloud' }]
    expect(
      authFailureStarts({
        refusedGrants: [],
        settings: settingsWith({ nextcloud_connected: true }),
        syncAuthFailures,
      }),
    ).toEqual({ nextcloud: t1 })
    expect(authFailureStarts({ refusedGrants: [], settings: disconnected, syncAuthFailures })).toEqual({})
  })

  it('maps a refused Wahoo grant to wahoo while Wahoo is connected', () => {
    const refusedGrants = [{ provider: 'wahoo', refused_at: t1 }]
    expect(
      authFailureStarts({
        refusedGrants,
        settings: settingsWith({ wahoo_connected: true }),
        syncAuthFailures: [],
      }),
    ).toEqual({ wahoo: t1 })
    expect(authFailureStarts({ refusedGrants, settings: disconnected, syncAuthFailures: [] })).toEqual({})
  })

  it('maps the Garmin session and Connect with Garmin both to garmin, earliest first, and ignores the key', () => {
    const settings = settingsWith({
      garmin_connected: true,
      garmin_oauth: { ...disconnected.garmin_oauth, connected: true },
      garmin_personal_key: { available: true, connected: true, expires_at: null, refused: true },
      garmin_session_connected: true,
    })
    expect(
      authFailureStarts({
        refusedGrants: [
          { provider: 'garmin', refused_at: t2 },
          { provider: 'garmin_oauth', refused_at: t1 },
          { provider: 'garmin_personal', refused_at: new Date('2026-11-01T00:00:00Z') },
        ],
        settings,
        syncAuthFailures: [],
      }),
    ).toEqual({ garmin: t1 })
  })

  it('ignores disconnected sources and calendars that were removed', () => {
    expect(
      authFailureStarts({
        refusedGrants: [
          { provider: 'oura', refused_at: t1 },
          { provider: 'garmin', refused_at: t1 },
        ],
        settings: settingsWith({
          calendars: [{ name: 'Home', host: 'example.com', password_set: false, ref: '0123456789abcdef' }],
        }),
        syncAuthFailures: [
          { auth_failed_at: t1, data_type: 'workouts', provider: 'gravl' },
          { auth_failed_at: t1, data_type: 'Work', provider: 'calendar' },
        ],
      }),
    ).toEqual({})
  })

  it('builds a notification that links to the source page and dedupes on the streak start', () => {
    expect(authFailedNotification('rescuetime', t1)).toEqual({
      body: 'Its sign-in, token or key was turned down, so nothing new arrives until you reconnect it or enter new details on its page.',
      data: { since: '2026-12-01T00:00:00.000Z', source: 'rescuetime' },
      dedupe_key: 'sync_auth_failed:rescuetime:2026-12-01T00:00:00.000Z',
      link: '/data-sources/rescue-time',
      title: 'RescueTime refused Aurboda’s sync',
      type: 'sync_auth_failed',
    })
  })
})

describe('staleLookbackSince', () => {
  it('reaches back the longest alert plus a week', () => {
    expect(staleLookbackSince(disconnected, NOW)).toEqual(daysAgo(14))
    expect(
      staleLookbackSince(settingsWith({ sync_stale_days: effectiveSyncStaleDays({ oura: 30 }) }), NOW),
    ).toEqual(daysAgo(37))
  })

  it('is null when every source has the alert off', () => {
    const off = Object.fromEntries(Object.keys(effectiveSyncStaleDays({})).map((source) => [source, 0]))
    expect(staleLookbackSince(settingsWith({ sync_stale_days: effectiveSyncStaleDays(off) }), NOW)).toBeNull()
  })
})

describe('staleSources', () => {
  const stale = (
    lastData: Parameters<typeof staleSources>[0]['lastData'],
    settings: SyncAlertSettings = everythingConnected,
    extra: {
      healthBridgeDevices?: number
      authFailing?: Parameters<typeof staleSources>[0]['authFailing']
    } = {},
  ) =>
    staleSources({
      authFailing: extra.authFailing ?? new Set(),
      healthBridgeDevices: extra.healthBridgeDevices ?? 0,
      lastData,
      now: NOW,
      settings,
    })

  it('uses 3 days for pulled sources and 7 for pushed ones by default', () => {
    expect(stale({ oura: daysAgo(3), owntracks: daysAgo(7) })).toEqual([
      { days: 3, last_data_at: daysAgo(3), source: 'oura' },
      { days: 7, last_data_at: daysAgo(7), source: 'owntracks' },
    ])
    expect(stale({ oura: daysAgo(2.9), owntracks: daysAgo(6.9) })).toEqual([])
  })

  it('raises nothing without last data, or with the alert off', () => {
    expect(stale({})).toEqual([])
    expect(
      stale(
        { oura: daysAgo(10) },
        { ...everythingConnected, sync_stale_days: effectiveSyncStaleDays({ oura: 0 }) },
      ),
    ).toEqual([])
  })

  it('takes a stored number of days', () => {
    const settings = { ...everythingConnected, sync_stale_days: effectiveSyncStaleDays({ strava: 10 }) }
    expect(stale({ strava: daysAgo(5) }, settings)).toEqual([])
    expect(stale({ strava: daysAgo(11) }, settings)).toEqual([
      { days: 10, last_data_at: daysAgo(11), source: 'strava' },
    ])
  })

  it('skips a source whose sync is being refused', () => {
    expect(stale({ oura: daysAgo(5) }, everythingConnected, { authFailing: new Set(['oura']) })).toEqual([])
  })

  it('skips Garmin while its only connection is a refused key', () => {
    const settings = settingsWith({
      garmin_connected: true,
      garmin_personal_key: { available: true, connected: true, expires_at: null, refused: true },
    })
    expect(stale({ garmin: daysAgo(5) }, settings)).toEqual([])
  })

  it('skips a disconnected pulled source', () => {
    expect(stale({ oura: daysAgo(5), rescuetime: daysAgo(5) }, disconnected)).toEqual([])
  })

  it('counts a pushed source that delivered without any connection flag', () => {
    expect(stale({ activitywatch_desktop: daysAgo(8), android_app: daysAgo(8) }, disconnected)).toEqual([
      { days: 7, last_data_at: daysAgo(8), source: 'android_app' },
      { days: 7, last_data_at: daysAgo(8), source: 'activitywatch_desktop' },
    ])
  })

  it('needs a paired device for Health Bridge', () => {
    expect(stale({ health_bridge: daysAgo(8) }, disconnected)).toEqual([])
    expect(stale({ health_bridge: daysAgo(8) }, disconnected, { healthBridgeDevices: 1 })).toEqual([
      { days: 7, last_data_at: daysAgo(8), source: 'health_bridge' },
    ])
  })

  it('builds a notification that dedupes on the last data time', () => {
    expect(staleNotification({ days: 7, last_data_at: daysAgo(8), source: 'owntracks' })).toEqual({
      body: 'Nothing new has arrived since 2026-12-06. Check that it is still connected and syncing; you can change or turn off this alert on its page.',
      data: { days: 7, last_data_at: '2026-12-06T12:00:00.000Z', source: 'owntracks' },
      dedupe_key: 'sync_stale:owntracks:2026-12-06T12:00:00.000Z',
      link: '/data-sources/owntracks',
      title: 'OwnTracks has sent nothing for 7 days',
      type: 'sync_stale',
    })
  })
})

describe('raiseSyncAlerts', () => {
  const makeDeps = (patch: Partial<SyncAlertDeps> = {}): SyncAlertDeps => ({
    countHealthBridgeDevices: vi.fn().mockResolvedValue(0),
    getLastSourceData: vi.fn().mockResolvedValue({}),
    isReadOnly: vi.fn().mockResolvedValue(false),
    listRefusedGrants: vi.fn().mockResolvedValue([]),
    listSyncAuthFailures: vi.fn().mockResolvedValue([]),
    loadSettings: vi.fn().mockResolvedValue(everythingConnected),
    logError: vi.fn(),
    now: () => NOW,
    raiseBestEffort: vi.fn().mockResolvedValue(undefined),
    ...patch,
  })

  it('does nothing for a read-only account', async () => {
    const deps = makeDeps({ isReadOnly: vi.fn().mockResolvedValue(true) })
    await raiseSyncAlerts(deps)('alice')
    expect(deps.loadSettings).not.toHaveBeenCalled()
    expect(deps.raiseBestEffort).not.toHaveBeenCalled()
  })

  it('raises one alert per refusal streak and per quiet period, not a stale one for a refused source', async () => {
    const refusedAt = new Date('2026-12-10T00:00:00Z')
    const deps = makeDeps({
      getLastSourceData: vi.fn().mockResolvedValue({ oura: daysAgo(5), owntracks: daysAgo(8) }),
      listRefusedGrants: vi.fn().mockResolvedValue([{ provider: 'oura', refused_at: refusedAt }]),
    })

    await raiseSyncAlerts(deps)('alice')

    expect(deps.getLastSourceData).toHaveBeenCalledWith('alice', { now: NOW, since: daysAgo(14) })
    expect(vi.mocked(deps.raiseBestEffort).mock.calls).toEqual([
      ['alice', authFailedNotification('oura', refusedAt)],
      ['alice', staleNotification({ days: 7, last_data_at: daysAgo(8), source: 'owntracks' })],
    ])
  })

  it('does not look for last data when every alert is off', async () => {
    const off = Object.fromEntries(Object.keys(effectiveSyncStaleDays({})).map((source) => [source, 0]))
    const deps = makeDeps({
      loadSettings: vi
        .fn()
        .mockResolvedValue({ ...everythingConnected, sync_stale_days: effectiveSyncStaleDays(off) }),
    })
    await raiseSyncAlerts(deps)('alice')
    expect(deps.getLastSourceData).not.toHaveBeenCalled()
  })

  it('logs a failing dependency and does not throw', async () => {
    const deps = makeDeps({ loadSettings: vi.fn().mockRejectedValue(new Error('db down')) })
    await expect(raiseSyncAlerts(deps)('alice')).resolves.toBeUndefined()
    expect(deps.logError).toHaveBeenCalledWith(expect.stringContaining('alice'), expect.any(Error))
    expect(deps.raiseBestEffort).not.toHaveBeenCalled()
  })
})
