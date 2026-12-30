import { JOURNAL_BREAKDOWN_ERROR } from '@aurboda/api-spec'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import { calendarRef } from '../integrations/ical/credentials.ts'
import { registerSettingsTools } from './settings-tools.ts'

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const store = vi.hoisted(() => ({ settings: {} as Record<string, unknown> }))

vi.mock('../db/index.ts', () => ({
  getActivityTypeNames: async () => [],
  getAllSyncStates: async () => [],
  getGoals: async () => [],
  getNextcloudCalendars: async () => [],
  getNextcloudConnection: async () => null,
  getOAuthToken: async () => null,
  getUserSettings: async () => store.settings,
  replaceGoals: async () => {},
  upsertUserSettings: async (
    _user: string,
    update: Record<string, unknown> | ((stored: Record<string, unknown>) => Record<string, unknown>),
    clear: string[] = [],
  ) => {
    const updates = typeof update === 'function' ? update(store.settings) : update
    const next = { ...store.settings, ...updates }
    for (const key of clear) delete next[key]
    store.settings = next
    return next
  },
}))

vi.mock('../services/central-db.ts', () => ({
  getCentralDb: () => ({
    getLastFmApiKey: async () => null,
    getServerSetting: async () => null,
    isAdmin: async () => false,
  }),
}))

const setup = () => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerSettingsTools(server, 'alice')
  return async (name: string, params: Record<string, unknown> = {}) =>
    JSON.parse((await tools.get(name)!(params)).content[0]!.text) as Record<string, unknown>
}

beforeEach(() => {
  store.settings = {}
})

describe('hidden_pages through the settings MCP tools', () => {
  test('get_user_settings lists none until set', async () => {
    const call = setup()
    expect((await call('get_user_settings')).hidden_pages).toEqual([])
  })

  test('update_user_settings stores the menu paths, drops an unknown one, and get reads them back', async () => {
    const call = setup()

    const updated = await call('update_user_settings', { hidden_pages: ['/strength', '/no-such-page'] })
    expect(updated.success).toBe(true)
    expect(updated.hidden_pages).toEqual(['/strength'])
    expect((await call('get_user_settings')).hidden_pages).toEqual(['/strength'])

    await call('update_user_settings', { hidden_pages: [] })
    expect((await call('get_user_settings')).hidden_pages).toEqual([])
  })
})

describe('pinned_pages through the settings MCP tools', () => {
  test('is empty until set, keeps the order, drops an unknown path, and null unpins all', async () => {
    const call = setup()
    expect((await call('get_user_settings')).pinned_pages).toEqual([])

    const updated = await call('update_user_settings', {
      pinned_pages: ['/strength', '/no-such-page', '/meals'],
    })
    expect(updated).toMatchObject({ hidden_pages: [], pinned_pages: ['/strength', '/meals'], success: true })
    expect((await call('get_user_settings')).pinned_pages).toEqual(['/strength', '/meals'])

    await call('update_user_settings', { pinned_pages: null })
    expect((await call('get_user_settings')).pinned_pages).toEqual([])
  })

  test('refuses a seventh page, without saving', async () => {
    const call = setup()
    const seven = ['/meals', '/strength', '/feed', '/goals', '/chart', '/data', '/media']
    expect(await call('update_user_settings', { pinned_pages: seven })).toMatchObject({ success: false })
    expect(store.settings).toEqual({})
  })
})

describe('app_tabs through the settings MCP tools', () => {
  test('are the usual places until set, keep the order, drop an unknown entry, and null resets them', async () => {
    const call = setup()
    expect((await call('get_user_settings')).app_tabs).toEqual(['/', '/add', '/feed', 'app:sync'])

    const updated = await call('update_user_settings', { app_tabs: ['app:sync', 'app:nope', '/meals'] })
    expect(updated).toMatchObject({ app_tabs: ['app:sync', '/meals'], success: true })
    expect((await call('get_user_settings')).app_tabs).toEqual(['app:sync', '/meals'])

    await call('update_user_settings', { app_tabs: null })
    expect((await call('get_user_settings')).app_tabs).toEqual(['/', '/add', '/feed', 'app:sync'])
  })

  test('refuses a sixth place, without saving', async () => {
    const call = setup()
    const six = ['/', '/add', '/meals', '/strength', '/feed', 'app:sync']
    expect(await call('update_user_settings', { app_tabs: six })).toMatchObject({ success: false })
    expect(store.settings).toEqual({})
  })
})

describe('stored secrets through the settings MCP tools', () => {
  test('neither tool answers a key or a calendar address, and a list read is accepted back', async () => {
    const work = { name: 'Work', url: 'https://cal.example.org/private-abc/basic.ics' }
    store.settings = { calendars: [work], rescue_time_key: 'rt-secret' }
    const call = setup()

    const read = await call('get_user_settings')
    expect(read).toMatchObject({
      calendars: [{ host: 'cal.example.org', name: 'Work', password_set: false, ref: calendarRef(work.url) }],
      rescue_time_key_set: true,
    })
    const updated = await call('update_user_settings', { calendars: read.calendars })
    expect(store.settings.calendars).toEqual([work])
    expect(JSON.stringify([read, updated])).not.toMatch(/private-abc|rt-secret/)
  })

  test('update_user_settings refuses a calendar without a URL that is not stored', async () => {
    expect(await setup()('update_user_settings', { calendars: [{ name: 'Gym' }] })).toMatchObject({
      error: 'The calendar Gym is not saved yet, so it needs its URL',
      success: false,
    })
  })
})

describe('ffmi_ignored_sources through the settings MCP tools', () => {
  test('get lists none until set; update stores the list and get reads it back', async () => {
    const call = setup()
    expect((await call('get_user_settings')).ffmi_ignored_sources).toEqual([])

    const updated = await call('update_user_settings', { ffmi_ignored_sources: ['withings'] })
    expect(updated.success).toBe(true)
    expect(updated.ffmi_ignored_sources).toEqual(['withings'])
    expect((await call('get_user_settings')).ffmi_ignored_sources).toEqual(['withings'])
  })
})

describe('journal_strip_metadata through the settings MCP tools', () => {
  test('is false until set, true once set, and null resets it', async () => {
    const call = setup()
    expect((await call('get_user_settings')).journal_strip_metadata).toBe(false)

    const updated = await call('update_user_settings', { journal_strip_metadata: true })
    expect(updated.journal_strip_metadata).toBe(true)
    expect((await call('get_user_settings')).journal_strip_metadata).toBe(true)

    await call('update_user_settings', { journal_strip_metadata: null })
    expect(store.settings).not.toHaveProperty('journal_strip_metadata')
    expect((await call('get_user_settings')).journal_strip_metadata).toBe(false)
  })
})

describe('weather_enabled through the settings MCP tools', () => {
  test('is false until set, true once set, and null resets it', async () => {
    const call = setup()
    expect((await call('get_user_settings')).weather_enabled).toBe(false)

    const updated = await call('update_user_settings', { weather_enabled: true })
    expect(updated.weather_enabled).toBe(true)
    expect((await call('get_user_settings')).weather_enabled).toBe(true)

    await call('update_user_settings', { weather_enabled: null })
    expect(store.settings).not.toHaveProperty('weather_enabled')
    expect((await call('get_user_settings')).weather_enabled).toBe(false)
  })
})

describe('strength_rest_seconds and strength_weight_step through the settings MCP tools', () => {
  test('read as the defaults until set, store and read back, and null resets them', async () => {
    const call = setup()
    expect(await call('get_user_settings')).toMatchObject({
      strength_rest_seconds: 120,
      strength_weight_step: 2.5,
    })

    const updated = await call('update_user_settings', {
      strength_rest_seconds: 180,
      strength_weight_step: 1,
    })
    expect(updated).toMatchObject({ strength_rest_seconds: 180, strength_weight_step: 1, success: true })
    expect(await call('get_user_settings')).toMatchObject({
      strength_rest_seconds: 180,
      strength_weight_step: 1,
    })

    await call('update_user_settings', { strength_rest_seconds: null, strength_weight_step: null })
    expect(store.settings).not.toHaveProperty('strength_rest_seconds')
    expect(store.settings).not.toHaveProperty('strength_weight_step')
    expect(await call('get_user_settings')).toMatchObject({
      strength_rest_seconds: 120,
      strength_weight_step: 2.5,
    })
  })

  test('refuses a weight step outside the list, without saving', async () => {
    const call = setup()
    expect(await call('update_user_settings', { strength_weight_step: 2 })).toMatchObject({ success: false })
    expect(store.settings).toEqual({})
  })
})

describe('strength_weight_unit through the settings MCP tools', () => {
  test('reads as kg until set, moves the default step with the unit, and null resets it', async () => {
    const call = setup()
    expect(await call('get_user_settings')).toMatchObject({
      strength_weight_step: 2.5,
      strength_weight_unit: 'kg',
    })

    const updated = await call('update_user_settings', { strength_weight_unit: 'lb' })
    expect(updated).toMatchObject({ strength_weight_step: 5, strength_weight_unit: 'lb', success: true })
    expect(await call('get_user_settings')).toMatchObject({
      strength_weight_step: 5,
      strength_weight_unit: 'lb',
    })

    await call('update_user_settings', { strength_weight_unit: null })
    expect(store.settings).not.toHaveProperty('strength_weight_unit')
    expect(await call('get_user_settings')).toMatchObject({
      strength_weight_step: 2.5,
      strength_weight_unit: 'kg',
    })
  })

  test('refuses a unit other than kg or lb, without saving', async () => {
    const call = setup()
    expect(await call('update_user_settings', { strength_weight_unit: 'stone' })).toMatchObject({
      success: false,
    })
    expect(store.settings).toEqual({})
  })
})

describe('tz through the settings MCP tools', () => {
  test('update_user_settings sets the time zone and null clears it', async () => {
    const call = setup()

    const updated = await call('update_user_settings', { tz: 'Asia/Kolkata' })
    expect(updated.tz).toBe('Asia/Kolkata')
    expect(updated.tz_follows_device).toBe(false)
    expect(store.settings.device_timezone).toBe('Asia/Kolkata')

    const cleared = await call('update_user_settings', { tz: null })
    expect(cleared.tz).toBeNull()
    expect(cleared.tz_follows_device).toBe(true)
    expect(store.settings).not.toHaveProperty('device_timezone')
    expect(store.settings).not.toHaveProperty('tz_follows_device')
  })
})

describe('the home dashboard through update_user_settings', () => {
  test('refuses a journal chart the chart tools refuse, without saving', async () => {
    const call = setup()
    const updated = await call('update_user_settings', {
      dashboard: {
        sections: [
          {
            id: 's',
            title: 'Journal',
            type: 'charts',
            widgets: [
              {
                config: { breakdown_fields: ['mood'], source_type: 'journal' },
                id: 'trend',
                type: 'trend_chart',
              },
            ],
          },
        ],
        version: 1,
      },
    })
    expect(updated).toMatchObject({ error: JOURNAL_BREAKDOWN_ERROR, success: false })
    expect(store.settings).not.toHaveProperty('dashboard')
  })
})

describe('a weather journal_context item through the settings MCP tools', () => {
  test('is stored and read back', async () => {
    const call = setup()
    const item = { decimals: 0, id: 'w', kind: 'weather', label: '🌡', show_temperature: true }
    const updated = await call('update_user_settings', { journal_context: [item] })
    expect(updated.success).toBe(true)
    expect((await call('get_user_settings')).journal_context).toEqual([item])
  })
})

describe('sync_stale_days through the settings MCP tools', () => {
  test('get reads the effective days; update sets one source and keeps the others', async () => {
    const call = setup()
    const before = (await call('get_user_settings')).sync_stale_days as Record<string, number>
    expect(before.oura).toBe(3)
    expect(before.owntracks).toBe(7)

    const updated = await call('update_user_settings', { sync_stale_days: { oura: 5, owntracks: 0 } })
    expect(updated.success).toBe(true)
    await call('update_user_settings', { sync_stale_days: { garmin: 10 } })

    const after = (await call('get_user_settings')).sync_stale_days as Record<string, number>
    expect(after).toMatchObject({ garmin: 10, oura: 5, owntracks: 0, strava: 3 })
  })
})
