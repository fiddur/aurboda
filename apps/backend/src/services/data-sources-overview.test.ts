import {
  connectableSources,
  dataKindIds,
  dataKinds,
  dataSourceGroupIds,
  dataSourceGroups,
  dataSourceIds,
} from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { RecentSourceActivity } from '../db/index.ts'

import {
  buildDataSourcesOverview,
  type DataSourceSignals,
  getDataSourcesOverview,
  type SourceSettings,
} from './data-sources-overview.ts'

const noSettings: SourceSettings = {
  calendars: [],
  dropbox_connected: false,
  garmin_connected: false,
  gravl_connection: null,
  home_assistant_entity_id: null,
  home_assistant_token_set: false,
  home_assistant_url: null,
  lastfm_username: null,
  nextcloud_connected: false,
  oura_connected: false,
  rescue_time_key_set: false,
  strava_connected: false,
  withings_connected: false,
  wahoo_connected: false,
  weather_enabled: false,
}

const noActivity: RecentSourceActivity = {
  health_connect: false,
  location_sources: [],
  media_plays: false,
  productivity: [],
  scrobbles_received: false,
}

const signals = (
  settings: Partial<SourceSettings> = {},
  activity: Partial<RecentSourceActivity> = {},
  healthBridgeDevices = 0,
): DataSourceSignals => ({
  activity: { ...noActivity, ...activity },
  health_bridge_devices: healthBridgeDevices,
  settings: { ...noSettings, ...settings },
})

const homeAssistant: Partial<SourceSettings> = {
  home_assistant_entity_id: 'person.me',
  home_assistant_token_set: true,
  home_assistant_url: 'https://ha.example.org',
}

const kind = (overview: ReturnType<typeof buildDataSourcesOverview>, id: string) =>
  overview.kinds.find((k) => k.id === id)!

const source = (overview: ReturnType<typeof buildDataSourcesOverview>, id: string) =>
  overview.sources.find((s) => s.id === id)!

describe('the connectable sources catalogue', () => {
  test('lists every source once, in id order, with known kinds and a known group', () => {
    expect(connectableSources.map((s) => s.id)).toEqual([...dataSourceIds])
    for (const s of connectableSources) {
      expect(dataSourceGroupIds).toContain(s.group)
      for (const k of s.kinds) expect(dataKindIds).toContain(k)
    }
  })

  test('every kind and every group has a source', () => {
    expect(dataKinds.map((k) => k.id)).toEqual([...dataKindIds])
    expect(dataSourceGroups.map((g) => g.id)).toEqual([...dataSourceGroupIds])
    for (const k of dataKindIds) expect(connectableSources.some((s) => s.kinds.includes(k))).toBe(true)
    for (const g of dataSourceGroupIds) expect(connectableSources.some((s) => s.group === g)).toBe(true)
  })

  test('a kind where one source is enough says what two of them both send', () => {
    for (const k of dataKinds.filter((d) => d.one_source_enough)) expect(k.overlap_hint).toBeTruthy()
  })
})

describe('buildDataSourcesOverview', () => {
  test('Home Assistant and OwnTracks both active overlap on location', () => {
    const overview = buildDataSourcesOverview(signals(homeAssistant, { location_sources: ['owntracks'] }))

    expect(kind(overview, 'location')).toEqual({
      active_sources: ['owntracks', 'home_assistant'],
      available_sources: ['owntracks', 'home_assistant'],
      id: 'location',
      label: 'Location',
      one_source_enough: true,
      overlap: true,
      overlap_hint: "your phone's position",
    })
    expect(source(overview, 'owntracks')).toMatchObject({
      detail: 'Data received in the last 7 days',
      status: 'active',
    })
    expect(source(overview, 'home_assistant')).toMatchObject({ detail: 'Connected', status: 'active' })
  })

  test('one location source is no overlap', () => {
    const overview = buildDataSourcesOverview(signals(homeAssistant))

    expect(kind(overview, 'location')).toMatchObject({ active_sources: ['home_assistant'], overlap: false })
    expect(source(overview, 'owntracks')).toMatchObject({
      detail: 'No data in the last 7 days',
      status: 'not_set_up',
    })
  })

  test('Home Assistant without a picked entity is not active', () => {
    const overview = buildDataSourcesOverview(signals({ ...homeAssistant, home_assistant_entity_id: null }))

    expect(source(overview, 'home_assistant')).toMatchObject({
      detail: 'Not connected',
      status: 'not_set_up',
    })
  })

  test('weather is active once enabled, and is a kind of its own', () => {
    expect(source(buildDataSourcesOverview(signals()), 'weather')).toMatchObject({
      detail: 'Not enabled',
      group: 'location',
      kinds: ['weather'],
      status: 'not_set_up',
    })
    const overview = buildDataSourcesOverview(signals({ weather_enabled: true }))
    expect(source(overview, 'weather')).toMatchObject({ detail: 'Enabled', status: 'active' })
    expect(kind(overview, 'weather')).toMatchObject({ active_sources: ['weather'], overlap: false })
    expect(kind(overview, 'location').available_sources).not.toContain('weather')
  })

  test('Garmin and Oura both feed sleep without an overlap warning', () => {
    const overview = buildDataSourcesOverview(signals({ garmin_connected: true, oura_connected: true }))

    expect(kind(overview, 'sleep')).toMatchObject({
      active_sources: ['oura', 'garmin'],
      available_sources: ['android_app', 'health_bridge', 'oura', 'garmin'],
      one_source_enough: false,
      overlap: false,
      overlap_hint: null,
    })
  })

  test('a RescueTime key without recent data is configured', () => {
    const overview = buildDataSourcesOverview(signals({ rescue_time_key_set: true }))

    expect(source(overview, 'rescuetime')).toMatchObject({
      detail: 'Configured, no recent data',
      status: 'configured',
    })
    expect(kind(overview, 'computer_screen_time').active_sources).toEqual([])
  })

  test('ActivityWatch on the desktop and RescueTime overlap on computer screen time', () => {
    const overview = buildDataSourcesOverview(
      signals(
        { rescue_time_key_set: true },
        {
          productivity: [
            { is_mobile: false, source: 'activitywatch' },
            { is_mobile: false, source: 'rescuetime' },
          ],
        },
      ),
    )

    expect(kind(overview, 'computer_screen_time')).toMatchObject({
      active_sources: ['activitywatch_desktop', 'rescuetime'],
      overlap: true,
      overlap_hint: "your computer's app usage",
    })
    expect(source(overview, 'activitywatch_android').status).toBe('not_set_up')
  })

  test('ActivityWatch on a phone counts as phone screen time only', () => {
    const overview = buildDataSourcesOverview(
      signals({}, { productivity: [{ is_mobile: true, source: 'activitywatch' }] }),
    )

    expect(source(overview, 'activitywatch_android')).toMatchObject({
      detail: 'Mobile data syncing',
      status: 'active',
    })
    expect(source(overview, 'activitywatch_desktop').status).toBe('not_set_up')
  })

  test('the Android app is active on recent Health Connect records', () => {
    expect(
      source(buildDataSourcesOverview(signals({}, { health_connect: true })), 'android_app').status,
    ).toBe('active')
  })

  test('Health Bridge is active with a paired iPhone and counts them', () => {
    expect(source(buildDataSourcesOverview(signals()), 'health_bridge')).toMatchObject({
      detail: 'Not set up',
      group: 'health',
      kinds: ['sleep', 'heart_rate', 'steps', 'workouts', 'body'],
      name: 'Apple Health (Health Bridge)',
      path: '/data-sources/health-bridge',
      status: 'not_set_up',
    })
    expect(source(buildDataSourcesOverview(signals({}, {}, 1)), 'health_bridge')).toMatchObject({
      detail: '1 iPhone paired',
      status: 'active',
    })
    const overview = buildDataSourcesOverview(signals({}, {}, 2))
    expect(source(overview, 'health_bridge')).toMatchObject({ detail: '2 iPhones paired', status: 'active' })
    expect(kind(overview, 'sleep').active_sources).toEqual(['health_bridge'])
  })

  test('media plays in the last 7 days make the media players a music source', () => {
    const overview = buildDataSourcesOverview(signals({}, { media_plays: true }))

    expect(source(overview, 'mpris')).toMatchObject({
      detail: 'Data received in the last 7 days',
      group: 'music',
      kinds: ['music'],
      status: 'active',
    })
    expect(kind(overview, 'music')).toMatchObject({
      active_sources: ['mpris'],
      available_sources: ['lastfm', 'mpris'],
    })
  })

  test('without recent media plays the media players are not set up', () => {
    const overview = buildDataSourcesOverview(signals())

    expect(source(overview, 'mpris')).toMatchObject({
      detail: 'No data in the last 7 days',
      status: 'not_set_up',
    })
    expect(kind(overview, 'music').active_sources).toEqual([])
  })

  test('Last.fm and media players both feed music without an overlap warning', () => {
    const overview = buildDataSourcesOverview(signals({ lastfm_username: 'me' }, { media_plays: true }))

    expect(kind(overview, 'music')).toMatchObject({
      active_sources: ['lastfm', 'mpris'],
      one_source_enough: false,
      overlap: false,
    })
  })

  test('nothing connected leaves only Aurboda active', () => {
    const overview = buildDataSourcesOverview(signals())

    expect(overview.sources.filter((s) => s.status === 'active').map((s) => s.id)).toEqual(['aurboda'])
    expect(source(overview, 'aurboda').detail).toBe('Always available')
    expect(overview.kinds.every((k) => !k.overlap)).toBe(true)
    expect(source(overview, 'calendars').detail).toBe('No calendars added')
  })

  test('calendars count what is configured', () => {
    const overview = buildDataSourcesOverview(
      signals({
        calendars: [
          { name: 'Work', host: 'example.org', password_set: false, ref: '0123456789abcdef' },
          { name: 'Home', host: 'example.org', password_set: false, ref: 'fedcba9876543210' },
        ],
        dropbox_connected: true,
        gravl_connection: 'token',
        lastfm_username: 'me',
        nextcloud_connected: true,
        strava_connected: true,
        wahoo_connected: true,
      }),
    )

    expect(source(overview, 'calendars')).toMatchObject({
      detail: '2 calendar(s) configured',
      status: 'active',
    })
    expect(source(overview, 'gravl').status).toBe('active')
    expect(source(overview, 'lastfm')).toMatchObject({ detail: 'Connected', status: 'active' })
    expect(source(overview, 'strava').status).toBe('active')
    expect(source(overview, 'dropbox').status).toBe('active')
    expect(source(overview, 'nextcloud').status).toBe('active')
    expect(source(overview, 'wahoo').status).toBe('active')
  })

  test('Last.fm is active with pushed scrobbles and no username', () => {
    expect(
      source(buildDataSourcesOverview(signals({}, { scrobbles_received: true })), 'lastfm'),
    ).toMatchObject({
      detail: 'Scrobbles received in the last 7 days',
      status: 'active',
    })
    expect(
      source(
        buildDataSourcesOverview(signals({ lastfm_username: 'me' }, { scrobbles_received: true })),
        'lastfm',
      ),
    ).toMatchObject({ detail: 'Connected', status: 'active' })
    expect(source(buildDataSourcesOverview(signals()), 'lastfm')).toMatchObject({
      detail: 'Not configured',
      status: 'not_set_up',
    })
  })

  test('lists the groups in display order', () => {
    expect(buildDataSourcesOverview(signals()).groups.map((g) => g.id)).toEqual([...dataSourceGroupIds])
  })
})

describe('getDataSourcesOverview', () => {
  test('loads the settings, the last 7 and 30 days of activity and the paired iPhones for the user', async () => {
    const calls: unknown[] = []
    const overview = await getDataSourcesOverview('alice', {
      countHealthBridgeDevices: async (user) => {
        calls.push(['devices', user])
        return 1
      },
      loadActivity: async (user, since) => {
        calls.push([user, since])
        return { ...noActivity, location_sources: ['owntracks'] }
      },
      loadSettings: async (user) => {
        calls.push(user)
        return { ...noSettings, ...homeAssistant }
      },
      now: () => new Date('2026-11-23T12:00:00Z'),
    })

    expect(kind(overview, 'location').overlap).toBe(true)
    expect(source(overview, 'health_bridge').status).toBe('active')
    expect(calls).toContainEqual('alice')
    expect(calls).toContainEqual(['devices', 'alice'])
    expect(calls).toContainEqual([
      'alice',
      { since30d: new Date('2026-10-24T12:00:00Z'), since7d: new Date('2026-11-16T12:00:00Z') },
    ])
  })
})
