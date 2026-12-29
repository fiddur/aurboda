import { type ResettableSyncProvider, resettableSyncProviders } from '@aurboda/api-spec'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as Db from '../db/index.ts'
import type * as OpenMeteo from '../integrations/open-meteo/sync.ts'
import type { McpServer } from './helpers.ts'

vi.mock('../services/central-db.ts', () => ({ getCentralDb: vi.fn() }))
vi.mock('../services/settings.ts', () => ({ getSettings: vi.fn() }))
vi.mock('../services/withings-sync.ts', () => ({ syncWithingsForUser: vi.fn() }))
vi.mock('../integrations/garmin/sync.ts', () => ({
  hasGarminConnection: vi.fn(),
  syncAllGarminData: vi.fn(),
}))
vi.mock('../integrations/gravl/sync.ts', () => ({ syncGravlWorkouts: vi.fn() }))
vi.mock('../integrations/ical/sync.ts', () => ({ syncAllCalendars: vi.fn() }))
vi.mock('../integrations/lastfm/sync.ts', () => ({ DEFAULT_SYNC_HISTORY_DAYS: 30, syncLastFmData: vi.fn() }))
vi.mock('../integrations/open-meteo/sync.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof OpenMeteo>()),
  syncWeather: vi.fn(),
}))
vi.mock('../integrations/oura/sync.ts', () => ({ syncAllOuraData: vi.fn() }))
vi.mock('../integrations/rescuetime/sync.ts', () => ({ syncRescueTimeData: vi.fn() }))
vi.mock('../integrations/strava/sync.ts', () => ({ syncStrava: vi.fn() }))
vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  getOAuthToken: vi.fn(),
}))

import { getOAuthToken } from '../db/index.ts'
import { hasGarminConnection, syncAllGarminData } from '../integrations/garmin/sync.ts'
import { syncGravlWorkouts } from '../integrations/gravl/sync.ts'
import { syncAllCalendars } from '../integrations/ical/sync.ts'
import { syncLastFmData } from '../integrations/lastfm/sync.ts'
import { NextcloudApiError } from '../integrations/nextcloud/errors.ts'
import { syncAllOuraData } from '../integrations/oura/sync.ts'
import { syncRescueTimeData } from '../integrations/rescuetime/sync.ts'
import { syncStrava } from '../integrations/strava/sync.ts'
import { getCentralDb } from '../services/central-db.ts'
import { getSettings } from '../services/settings.ts'
import { syncWithingsForUser } from '../services/withings-sync.ts'
import { registerSyncSourceTool, type SyncSourceDeps } from './sync-source-tool.ts'

interface SyncArguments {
  full_resync?: boolean
  provider: ResettableSyncProvider
  start_date?: string
}

type ToolHandler = (params: SyncArguments) => Promise<{ content: { text: string }[]; isError?: boolean }>

const callWith = async (deps: SyncSourceDeps, params: SyncArguments) => {
  let handler: ToolHandler | undefined
  const server = {
    tool: (_name: string, _description: string, _shape: unknown, run: ToolHandler) => (handler = run),
  } as unknown as McpServer
  registerSyncSourceTool(server, 'alice', deps)
  const { content, isError } = await handler!(params)
  return { isError, text: content[0]!.text }
}

const answerOf = async (deps: SyncSourceDeps, params: SyncArguments) =>
  JSON.parse((await callWith(deps, params)).text)

const settings = {
  calendars: [{ name: 'Work', url: 'https://example.com/cal.ics' }],
  garmin_disabled_data_types: ['hydration'],
  lastfm_username: 'bob',
  rescue_time_key: 'rt-key',
}

const stravaToken = { access_token: 'token' }

const everySource = () => ({
  dropbox: { startSync: vi.fn(async () => 'syncing' as const) },
  garmin: {} as never,
  gravl: { connectionKind: vi.fn(async () => 'oauth') } as never,
  nextcloud: { startSync: vi.fn(async () => 'already_syncing' as const) },
  notifier: vi.fn(),
  oura: {} as never,
  stravaQueue: {} as never,
  syncHomeAssistant: vi.fn(async () => ({
    locations_fetched: 1,
    locations_inserted: 1,
    locations_superseded: 0,
    status: 'success' as const,
  })),
  syncWeather: vi.fn(async () => ({
    cells: 1,
    cells_deferred: 0,
    hours_stored: 24,
    status: 'success' as const,
  })),
  wahoo: { startSync: vi.fn(async () => 'not_connected' as const) },
  withings: {} as never,
})

const synced = { records_processed: 3, status: 'success' as const }

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getSettings).mockResolvedValue(settings as never)
  vi.mocked(getCentralDb).mockReturnValue({ getLastFmApiKey: async () => 'api-key' } as never)
  vi.mocked(getOAuthToken).mockResolvedValue(stravaToken as never)
  vi.mocked(hasGarminConnection).mockResolvedValue(true)
  vi.mocked(syncAllGarminData).mockResolvedValue([{ ...synced, data_type: 'sleep', errors_by_day: 1 }])
  vi.mocked(syncAllOuraData).mockResolvedValue([{ ...synced, data_type: 'tags' }])
  vi.mocked(syncRescueTimeData).mockResolvedValue(synced)
  vi.mocked(syncLastFmData).mockResolvedValue({ scrobbles_processed: 2, status: 'success' })
  vi.mocked(syncStrava).mockResolvedValue({ status: 'syncing' })
  vi.mocked(syncGravlWorkouts).mockResolvedValue({
    activities_created: 0,
    activities_enriched: 1,
    status: 'success',
    workouts_processed: 1,
  })
  vi.mocked(syncWithingsForUser).mockResolvedValue({
    groups_processed: 1,
    points_written: 2,
    status: 'success',
  })
  vi.mocked(syncAllCalendars).mockResolvedValue([
    { calendar: 'Work', events_processed: 12, events_removed: 3, status: 'success' },
  ])
})

const ANSWERS: Record<ResettableSyncProvider, unknown> = {
  calendar: {
    results: [{ calendar: 'Work', events_processed: 12, events_removed: 3, status: 'success' }],
    success: true,
  },
  dropbox: { status: 'syncing', success: true },
  garmin: { results: [{ data_type: 'sleep', records_processed: 3, status: 'success' }], success: true },
  gravl: {
    result: { activities_created: 0, activities_enriched: 1, status: 'success', workouts_processed: 1 },
    success: true,
  },
  home_assistant: {
    result: { locations_fetched: 1, locations_inserted: 1, locations_superseded: 0, status: 'success' },
    success: true,
  },
  lastfm: { scrobbles_processed: 2, status: 'success', success: true },
  nextcloud: { status: 'already_syncing', success: true },
  oura: { results: [{ data_type: 'tags', records_processed: 3, status: 'success' }], success: true },
  rescuetime: { records_processed: 3, status: 'success', success: true },
  strava: { result: { status: 'syncing' }, success: true },
  wahoo: { status: 'not_connected', success: true },
  weather: { result: { cells: 1, cells_deferred: 0, hours_stored: 24, status: 'success' }, success: true },
  withings: { result: { groups_processed: 1, points_written: 2, status: 'success' }, success: true },
}

const NOT_SET_UP: Record<ResettableSyncProvider, string> = {
  calendar: 'No calendars configured in user settings. Add calendars in Settings first.',
  dropbox: 'Dropbox integration is not available on this server.',
  garmin: 'Garmin integration is not available.',
  gravl: 'Gravl integration is not available on this server.',
  home_assistant: 'Home Assistant integration is not available on this server.',
  lastfm: 'Last.fm username is not configured in user settings.',
  nextcloud: 'Nextcloud integration is not available on this server.',
  oura: 'Oura integration is not configured on this server.',
  rescuetime: 'RescueTime API key is not configured in user settings.',
  strava: 'Strava integration is not configured on this server.',
  wahoo: 'Wahoo integration is not available on this server.',
  weather: '',
  withings: 'Withings integration is not available on this server.',
}

describe('sync_source', () => {
  test.each(resettableSyncProviders)('syncs %s and answers its result', async (provider) => {
    expect(await answerOf(everySource(), { full_resync: false, provider })).toEqual(ANSWERS[provider])
  })

  test.each(resettableSyncProviders.filter((provider) => provider !== 'weather'))(
    'says what is missing where %s is not set up',
    async (provider) => {
      vi.mocked(getSettings).mockResolvedValue({} as never)
      expect(await callWith({}, { provider })).toEqual({ isError: true, text: NOT_SET_UP[provider] })
    },
  )

  test('says so where the account is not connected', async () => {
    vi.mocked(hasGarminConnection).mockResolvedValue(false)
    vi.mocked(getOAuthToken).mockResolvedValue(null as never)
    vi.mocked(syncWithingsForUser).mockResolvedValue(null as never)
    const deps = { ...everySource(), gravl: { connectionKind: async () => null } as never }
    const textOf = async (provider: ResettableSyncProvider) => {
      const { isError, text } = await callWith(deps, { provider })
      expect(isError).toBe(true)
      return text
    }
    expect(await textOf('garmin')).toBe('Garmin is not connected. Please connect Garmin in Settings first.')
    expect(await textOf('strava')).toBe('Strava is not connected. Please connect Strava in Settings first.')
    expect(await textOf('gravl')).toBe(
      'Gravl is not connected. Connect via OAuth or add a personal token in settings first.',
    )
    expect(await textOf('withings')).toBe(
      'Withings is not connected. Connect it on its data source page first.',
    )
    vi.mocked(getCentralDb).mockReturnValue({ getLastFmApiKey: async () => null } as never)
    expect(await textOf('lastfm')).toBe('Last.fm API key is not configured on this server.')
  })

  test('passes the window on', async () => {
    const deps = everySource()
    const window = { full_resync: true, start_date: '2024-01-01' }
    const options = { fullResync: true, startDate: new Date('2024-01-01') }

    await callWith(deps, { ...window, provider: 'weather' })
    expect(deps.syncWeather).toHaveBeenCalledWith('alice', options)
    await callWith(deps, { ...window, provider: 'home_assistant' })
    expect(deps.syncHomeAssistant).toHaveBeenCalledWith('alice', options)
    await callWith(deps, { ...window, provider: 'oura' })
    expect(syncAllOuraData).toHaveBeenCalledWith('alice', deps.oura, options)
    await callWith(deps, { ...window, provider: 'garmin' })
    expect(syncAllGarminData).toHaveBeenCalledWith('alice', deps.garmin, {
      ...options,
      disabledTypes: ['hydration'],
    })
    await callWith(deps, { ...window, provider: 'rescuetime' })
    expect(syncRescueTimeData).toHaveBeenCalledWith('alice', 'rt-key', options)
    await callWith(deps, { ...window, provider: 'gravl' })
    expect(syncGravlWorkouts).toHaveBeenCalledWith('alice', deps.gravl, options)
    await callWith(deps, { ...window, provider: 'withings' })
    expect(syncWithingsForUser).toHaveBeenCalledWith('alice', deps.withings, options, deps.notifier)
    await callWith(deps, { full_resync: true, provider: 'strava' })
    expect(syncStrava).toHaveBeenCalledWith('alice', deps.stravaQueue, { fullResync: true })
  })

  const START_OVER = 'To start over, call reset_sync_state for it and sync again.'

  test.each([
    ['dropbox', { full_resync: true }, `provider "dropbox" does not take full_resync. ${START_OVER}`],
    [
      'wahoo',
      { start_date: '2024-01-01' },
      'provider "wahoo" does not take start_date. It always reads what is not imported yet, from the whole history.',
    ],
    [
      'nextcloud',
      { full_resync: true, start_date: '2024-01-01' },
      `provider "nextcloud" does not take full_resync or start_date. ${START_OVER}`,
    ],
    [
      'calendar',
      { start_date: '2024-01-01' },
      'provider "calendar" does not take start_date. It always reads the whole calendar.',
    ],
    [
      'strava',
      { start_date: '2024-01-01' },
      'provider "strava" does not take start_date. To read everything again, use full_resync.',
    ],
  ] as const)('refuses what %s does not take, and syncs nothing', async (provider, args, text) => {
    const deps = everySource()
    expect(await callWith(deps, { ...args, provider })).toEqual({ isError: true, text })
    expect(deps.dropbox.startSync).not.toHaveBeenCalled()
    expect(deps.wahoo.startSync).not.toHaveBeenCalled()
    expect(deps.nextcloud.startSync).not.toHaveBeenCalled()
    expect(syncAllCalendars).not.toHaveBeenCalled()
    expect(syncStrava).not.toHaveBeenCalled()
  })

  test('calendar takes full_resync, which changes nothing', async () => {
    expect(await answerOf({}, { full_resync: true, provider: 'calendar' })).toEqual(ANSWERS.calendar)
  })

  test('triggers deduction evaluation after a Last.fm sync with new scrobbles, over the synced window', async () => {
    const deps = everySource()
    await callWith(deps, { provider: 'lastfm', start_date: '2024-01-01' })
    expect(deps.notifier).toHaveBeenCalledExactlyOnceWith(
      'alice',
      '*',
      new Date('2024-01-01'),
      expect.any(Date),
    )
  })

  test('does not trigger deduction when no new scrobbles were processed', async () => {
    vi.mocked(syncLastFmData).mockResolvedValue({ scrobbles_processed: 0, status: 'success' })
    const deps = everySource()
    await callWith(deps, { provider: 'lastfm' })
    expect(deps.notifier).not.toHaveBeenCalled()
  })

  test('a skipped sync is not a success', async () => {
    const syncWeather = vi.fn(async () => ({
      cells: 0,
      cells_deferred: 0,
      error: 'Weather is not enabled',
      hours_stored: 0,
      status: 'skipped' as const,
    }))
    expect((await answerOf({ syncWeather }, { provider: 'weather' })).success).toBe(false)
  })

  test('answers a failed sync with its reason', async () => {
    vi.mocked(syncAllOuraData).mockRejectedValue(new Error('User has no Oura OAuth token'))
    expect(await answerOf(everySource(), { provider: 'oura' })).toEqual({
      error: 'User has no Oura OAuth token',
      success: false,
    })
    const deps = everySource()
    deps.nextcloud.startSync.mockRejectedValue(new NextcloudApiError('Nextcloud answered 503', 503))
    expect(await callWith(deps, { provider: 'nextcloud' })).toEqual({
      isError: true,
      text: 'Nextcloud answered 503',
    })
  })

  test.each(['oura', 'dropbox'] as const)('logs which source failed: %s', async (provider) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const error = new TypeError('x is undefined')
    vi.mocked(syncAllOuraData).mockRejectedValue(error)
    const deps = everySource()
    deps.dropbox.startSync.mockRejectedValue(error)
    expect((await callWith(deps, { provider })).text).toContain('Internal server error')
    expect(logged).toHaveBeenCalledWith(`MCP tool sync_source ${provider} failed:`, error)
    logged.mockRestore()
  })
})
