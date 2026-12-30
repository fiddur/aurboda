import type { RequestHandler } from 'express'

import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { createSettingsRouter } from './settings-router.ts'

const store = vi.hoisted(() => ({
  previewed: [] as { definition: unknown; user: string }[],
  renamed: [] as { name: string; tagKey: string; user: string }[],
  settings: {} as Record<string, unknown>,
}))

vi.mock('../db/index.ts', () => ({
  getAllSyncStates: async () => [],
  getGoals: async () => [],
  getNextcloudCalendars: async () => [],
  getNextcloudConnection: async () => null,
  getOAuthToken: async () => null,
  getUserSettings: async () => store.settings,
  replaceGoals: async () => {},
  resolveOrCreateActivityType: async (_tx: unknown, name: string) => name.toLowerCase().replaceAll(' ', '_'),
  updateActivityTypeByTagKey: async (tx: string, tagKey: string, name: string) => {
    store.renamed.push({ name, tagKey, user: tx })
  },
  upsertUserSettings: async (_user: string, updates: Record<string, unknown>, clear: string[] = []) => {
    const next = { ...store.settings, ...updates }
    for (const key of clear) delete next[key]
    store.settings = next
    return next
  },
  upsertUserSettingsIn: async (
    _tx: unknown,
    update: Record<string, unknown> | ((stored: Record<string, unknown>) => Record<string, unknown>),
  ) => {
    const updates = typeof update === 'function' ? update(store.settings) : update
    store.settings = { ...store.settings, ...updates }
    return store.settings
  },
  withUserTransaction: async (user: string, fn: (tx: unknown) => Promise<unknown>) => fn(user),
}))

vi.mock('../services/central-db.ts', () => ({
  getCentralDb: () => ({
    getLastFmApiKey: async () => null,
    getServerSetting: async () => null,
    isAdmin: async () => false,
  }),
}))

vi.mock('../services/goal-streaks.ts', () => ({
  getGoalStreaks: async (user: string) =>
    user === 'tester'
      ? [
          {
            completed_days: 10,
            id: 'a0000003-0000-4000-8000-000000000003',
            streak: { days: 11, needed_today: 1980, state: 'open' },
          },
          { completed_days: 0, id: 'a0000001-0000-4000-8000-000000000001' },
        ]
      : [],
  getWidgetGoalsProgress: async () => [],
}))

vi.mock('../services/goals.ts', () => ({
  getGoalPreview: async (user: string, definition: unknown) => {
    store.previewed.push({ definition, user })
    return { current: 3.2, title: 'Running', unit: 'per month' }
  },
  getGoalsProgress: async () => [],
}))

const auth: RequestHandler = (req, _res, next) => {
  req.user = 'tester'
  next()
}

const app = () => express().use(express.json()).use(createSettingsRouter(auth))

beforeEach(() => {
  store.previewed = []
  store.renamed = []
  store.settings = {}
})

describe('hidden_pages over GET/PATCH /user/settings', () => {
  test('is an empty list until set', async () => {
    const res = await supertest(app()).get('/user/settings')
    expect(res.status).toBe(200)
    expect(res.body.hidden_pages).toEqual([])
  })

  test('stores the menu paths, drops one no menu offers, and reads them back', async () => {
    const patched = await supertest(app())
      .patch('/user/settings')
      .send({ hidden_pages: ['/meals', '/feed', '/a-page-from-the-future'] })
    expect(patched.status).toBe(200)
    expect(patched.body.hidden_pages).toEqual(['/meals', '/feed'])

    const read = await supertest(app()).get('/user/settings')
    expect(read.body.hidden_pages).toEqual(['/meals', '/feed'])
  })

  test('null shows every page again', async () => {
    await supertest(app())
      .patch('/user/settings')
      .send({ hidden_pages: ['/meals'] })
    const res = await supertest(app()).patch('/user/settings').send({ hidden_pages: null })
    expect(res.body.hidden_pages).toEqual([])
    expect(store.settings).not.toHaveProperty('hidden_pages')
  })

  test('refuses a path that does not start with a slash', async () => {
    const res = await supertest(app())
      .patch('/user/settings')
      .send({ hidden_pages: ['meals'] })
    expect(res.status).toBe(400)
    expect(store.settings).toEqual({})
  })
})

describe('pinned_pages over GET/PATCH /user/settings', () => {
  const patch = (pinned_pages: unknown) => supertest(app()).patch('/user/settings').send({ pinned_pages })
  const read = async () => (await supertest(app()).get('/user/settings')).body.pinned_pages

  test('is an empty list until set', async () => {
    expect(await read()).toEqual([])
  })

  test('stores the paths in order, drops one no menu section has, and leaves the hidden pages', async () => {
    store.settings = { hidden_pages: ['/feed'] }
    const patched = await patch(['/strength', '/', '/meals'])
    expect(patched.status).toBe(200)
    expect(patched.body.pinned_pages).toEqual(['/strength', '/meals'])
    expect(await read()).toEqual(['/strength', '/meals'])
    expect(store.settings.hidden_pages).toEqual(['/feed'])
  })

  test('null unpins every page', async () => {
    await patch(['/meals'])
    expect((await patch(null)).body.pinned_pages).toEqual([])
    expect(store.settings).not.toHaveProperty('pinned_pages')
  })

  test.each([
    ['a path that does not start with a slash', ['meals']],
    ['a seventh page', ['/meals', '/strength', '/feed', '/goals', '/chart', '/data', '/media']],
  ])('refuses %s', async (_label, value) => {
    expect((await patch(value)).status).toBe(400)
    expect(store.settings).toEqual({})
  })
})

describe('app_tabs over GET/PATCH /user/settings', () => {
  const USUAL = ['/', '/add', '/feed', 'app:sync']
  const patch = (app_tabs: unknown) => supertest(app()).patch('/user/settings').send({ app_tabs })
  const read = async () => (await supertest(app()).get('/user/settings')).body.app_tabs

  test('are the usual places until set', async () => {
    expect(await read()).toEqual(USUAL)
  })

  test('stores the places in order, drops one the bar cannot hold, and reads them back', async () => {
    const patched = await patch(['app:live', '/', '/nope', 'app:nope'])
    expect(patched.status).toBe(200)
    expect(patched.body.app_tabs).toEqual(['app:live', '/'])
    expect(await read()).toEqual(['app:live', '/'])
  })

  test('an empty list stays empty', async () => {
    expect((await patch([])).body.app_tabs).toEqual([])
    expect(await read()).toEqual([])
    expect((await supertest(app()).get('/user/settings/menu')).body.app_tabs).toEqual([])
  })

  test('null goes back to the usual places', async () => {
    await patch(['/meals'])
    expect((await patch(null)).body.app_tabs).toEqual(USUAL)
    expect(store.settings).not.toHaveProperty('app_tabs')
  })

  test.each([
    ['an entry that is neither a path nor an app screen', ['sync']],
    ['a sixth place', ['/', '/add', '/meals', '/strength', '/feed', 'app:sync']],
  ])('refuses %s', async (_label, value) => {
    expect((await patch(value)).status).toBe(400)
    expect(store.settings).toEqual({})
  })
})

describe('GET /user/settings/menu', () => {
  test('returns the menu lists and the admin flag, and nothing else of the settings', async () => {
    store.settings = {
      app_tabs: ['/meals', 'app:sync'],
      hidden_pages: ['/meals'],
      pinned_pages: ['/feed'],
      rescue_time_key: 'k',
    }
    const res = await supertest(app()).get('/user/settings/menu')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      app_tabs: ['/meals', 'app:sync'],
      hidden_pages: ['/meals'],
      is_admin: false,
      pinned_pages: ['/feed'],
      success: true,
    })
  })

  test('lists are empty until set, and the app has its usual places', async () => {
    const res = await supertest(app()).get('/user/settings/menu')
    expect(res.body).toMatchObject({
      app_tabs: ['/', '/add', '/feed', 'app:sync'],
      hidden_pages: [],
      pinned_pages: [],
    })
  })
})

describe('stored secrets over GET/PATCH /user/settings', () => {
  const work = { name: 'Work', url: 'https://cal.example.org/private-abc/basic.ics' }

  test('a list read is accepted back and keeps the stored addresses; neither answer shows them', async () => {
    store.settings = { calendars: [work], rescue_time_key: 'rt-secret' }
    const read = await supertest(app()).get('/user/settings')
    expect(read.body.rescue_time_key_set).toBe(true)
    const patched = await supertest(app()).patch('/user/settings').send({ calendars: read.body.calendars })
    expect(patched.status).toBe(200)
    expect(store.settings.calendars).toEqual([work])
    for (const { text } of [read, patched]) expect(text).not.toMatch(/private-abc|rt-secret/)
  })

  test('a calendar without a URL that is not stored is a 400', async () => {
    const res = await supertest(app())
      .patch('/user/settings')
      .send({ calendars: [{ name: 'Gym' }] })
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('The calendar Gym is not saved yet, so it needs its URL')
    expect(store.settings).toEqual({})
  })
})

describe('ffmi_ignored_sources over GET/PATCH /user/settings', () => {
  test('is an empty list until set, stores the sources and reads them back', async () => {
    expect((await supertest(app()).get('/user/settings')).body.ffmi_ignored_sources).toEqual([])

    const patched = await supertest(app())
      .patch('/user/settings')
      .send({ ffmi_ignored_sources: ['health_connect', 'withings'] })
    expect(patched.status).toBe(200)
    expect(patched.body.ffmi_ignored_sources).toEqual(['health_connect', 'withings'])
    expect((await supertest(app()).get('/user/settings')).body.ffmi_ignored_sources).toEqual([
      'health_connect',
      'withings',
    ])

    const cleared = await supertest(app()).patch('/user/settings').send({ ffmi_ignored_sources: null })
    expect(cleared.body.ffmi_ignored_sources).toEqual([])
    expect(store.settings).not.toHaveProperty('ffmi_ignored_sources')
  })

  test.each([
    ['an empty source', ['']],
    ['a source over 50 characters', ['a'.repeat(51)]],
    ['more than 20 sources', Array.from({ length: 21 }, (_, i) => `s${i}`)],
  ])('refuses %s', async (_label, value) => {
    const res = await supertest(app()).patch('/user/settings').send({ ffmi_ignored_sources: value })
    expect(res.status).toBe(400)
    expect(store.settings).toEqual({})
  })
})

describe('journal_strip_metadata over GET/PATCH /user/settings', () => {
  test('is false until set, and reads back what was stored', async () => {
    expect((await supertest(app()).get('/user/settings')).body.journal_strip_metadata).toBe(false)

    const patched = await supertest(app()).patch('/user/settings').send({ journal_strip_metadata: true })
    expect(patched.status).toBe(200)
    expect(patched.body.journal_strip_metadata).toBe(true)
    expect((await supertest(app()).get('/user/settings')).body.journal_strip_metadata).toBe(true)
  })

  test('refuses a value that is not a boolean', async () => {
    const res = await supertest(app()).patch('/user/settings').send({ journal_strip_metadata: 'yes' })
    expect(res.status).toBe(400)
    expect(store.settings).toEqual({})
  })
})

describe('strength_rest_seconds and strength_weight_step over GET/PATCH /user/settings', () => {
  const get = async () => (await supertest(app()).get('/user/settings')).body

  test('read as the defaults until set, store and read back, and reset with null', async () => {
    expect(await get()).toMatchObject({ strength_rest_seconds: 120, strength_weight_step: 2.5 })

    const patched = await supertest(app())
      .patch('/user/settings')
      .send({ strength_rest_seconds: 90, strength_weight_step: 0.5 })
    expect(patched.status).toBe(200)
    expect(patched.body).toMatchObject({ strength_rest_seconds: 90, strength_weight_step: 0.5 })
    expect(await get()).toMatchObject({ strength_rest_seconds: 90, strength_weight_step: 0.5 })

    const reset = await supertest(app())
      .patch('/user/settings')
      .send({ strength_rest_seconds: null, strength_weight_step: null })
    expect(reset.status).toBe(200)
    expect(await get()).toMatchObject({ strength_rest_seconds: 120, strength_weight_step: 2.5 })
  })

  test('refuses a rest length outside the list', async () => {
    const res = await supertest(app()).patch('/user/settings').send({ strength_rest_seconds: 75 })
    expect(res.status).toBe(400)
    expect(store.settings).toEqual({})
  })
})

describe('strength_weight_unit over GET/PATCH /user/settings', () => {
  const get = async () => (await supertest(app()).get('/user/settings')).body

  test('reads as kg until set, moves the default step with the unit, and resets with null', async () => {
    expect(await get()).toMatchObject({ strength_weight_step: 2.5, strength_weight_unit: 'kg' })

    const patched = await supertest(app()).patch('/user/settings').send({ strength_weight_unit: 'lb' })
    expect(patched.status).toBe(200)
    expect(patched.body).toMatchObject({ strength_weight_step: 5, strength_weight_unit: 'lb' })

    await supertest(app()).patch('/user/settings').send({ strength_weight_step: 10 })
    expect(await get()).toMatchObject({ strength_weight_step: 10, strength_weight_unit: 'lb' })

    const reset = await supertest(app())
      .patch('/user/settings')
      .send({ strength_weight_step: null, strength_weight_unit: null })
    expect(reset.status).toBe(200)
    expect(await get()).toMatchObject({ strength_weight_step: 2.5, strength_weight_unit: 'kg' })
  })

  test('refuses a unit other than kg or lb', async () => {
    const res = await supertest(app()).patch('/user/settings').send({ strength_weight_unit: 'stone' })
    expect(res.status).toBe(400)
    expect(store.settings).toEqual({})
  })
})

describe('weather_enabled over GET/PATCH /user/settings', () => {
  test('is false until set, and reads back what was stored', async () => {
    expect((await supertest(app()).get('/user/settings')).body.weather_enabled).toBe(false)

    const patched = await supertest(app()).patch('/user/settings').send({ weather_enabled: true })
    expect(patched.status).toBe(200)
    expect(patched.body.weather_enabled).toBe(true)
    expect((await supertest(app()).get('/user/settings')).body.weather_enabled).toBe(true)
  })
})

describe('a weather journal_context item over GET/PATCH /user/settings', () => {
  test('is stored with its default and read back', async () => {
    const patched = await supertest(app())
      .patch('/user/settings')
      .send({ journal_context: [{ id: 'w', kind: 'weather', label: '' }] })
    expect(patched.status).toBe(200)
    const expected = [{ decimals: 0, id: 'w', kind: 'weather', label: '', show_temperature: false }]
    expect(patched.body.journal_context).toEqual(expected)
    expect((await supertest(app()).get('/user/settings')).body.journal_context).toEqual(expected)
  })
})

describe('tz over PATCH /user/settings', () => {
  test('stores the zone as device_timezone and answers it as tz', async () => {
    const res = await supertest(app()).patch('/user/settings').send({ tz: 'Europe/Stockholm' })
    expect(res.status).toBe(200)
    expect(res.body.tz).toBe('Europe/Stockholm')
    expect(res.body.tz_follows_device).toBe(false)
    expect(store.settings).toEqual({ device_timezone: 'Europe/Stockholm', tz_follows_device: false })
  })

  test('refuses an unknown zone', async () => {
    const res = await supertest(app()).patch('/user/settings').send({ tz: 'Mars/Olympus' })
    expect(res.status).toBe(400)
    expect(store.settings).toEqual({})
  })
})

describe('GET /goals/streaks', () => {
  test("returns the user's goal streaks", async () => {
    const res = await supertest(app()).get('/goals/streaks')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      streaks: [
        {
          completed_days: 10,
          id: 'a0000003-0000-4000-8000-000000000003',
          streak: { days: 11, needed_today: 1980, state: 'open' },
        },
        { completed_days: 0, id: 'a0000001-0000-4000-8000-000000000001' },
      ],
      success: true,
    })
  })
})

describe('POST /goals/preview', () => {
  const preview = (body: Record<string, unknown>) => supertest(app()).post('/goals/preview').send(body)

  test('answers the current value of a goal that is not saved', async () => {
    const res = await preview({ goal_type: 'trend', pattern: 'running', source_type: 'activity_type' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ current: 3.2, success: true, title: 'Running', unit: 'per month' })
    expect(store.previewed).toEqual([
      {
        definition: {
          display_period: 'monthly',
          goal_type: 'trend',
          half_life_days: 15,
          pattern: 'running',
          source_type: 'activity_type',
        },
        user: 'tester',
      },
    ])
  })

  test.each([
    ['a window that is not a duration', { goal_type: 'metric', metric: 'steps', window: 'a week' }],
    ['a window that no date can hold', { goal_type: 'metric', metric: 'steps', window: '99999999d' }],
    [
      'a trend slower than ten years',
      { goal_type: 'trend', half_life_days: 3651, pattern: 'running', source_type: 'activity_type' },
    ],
    ['a trend without a pattern', { goal_type: 'trend', pattern: '', source_type: 'activity_type' }],
    [
      'a filter without its value',
      {
        activity_type: 'strength_training',
        filter_field: 'sets.exercise',
        goal_type: 'measure',
        measure: 'e1rm',
      },
    ],
  ])('refuses %s', async (_what, body) => {
    const res = await preview(body)
    expect(res.status).toBe(400)
    expect(store.previewed).toEqual([])
  })
})

describe('PUT /user/tag-mappings/:tag_key', () => {
  test('maps the tag key, sets its icon and moves the activities carrying it', async () => {
    store.settings = { tag_mappings: { tag_other: 'Other' } }
    const res = await supertest(app()).put('/user/tag-mappings/tag_sauna').send({ icon: '🧖', name: 'Sauna' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ mapping: { tag_other: 'Other', tag_sauna: 'Sauna' }, success: true })
    expect(store.settings.item_icons).toEqual({ 'activity:sauna': '🧖' })
    expect(store.renamed).toEqual([{ name: 'sauna', tagKey: 'tag_sauna', user: 'tester' }])
  })

  test('moves the activities to the type a new display name resolves to', async () => {
    const res = await supertest(app()).put('/user/tag-mappings/tag_plunge').send({ name: 'Cold Plunge' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ mapping: { tag_plunge: 'Cold Plunge' }, success: true })
    expect(store.renamed).toEqual([{ name: 'cold_plunge', tagKey: 'tag_plunge', user: 'tester' }])
  })

  test('refuses a name that is only whitespace', async () => {
    const res = await supertest(app()).put('/user/tag-mappings/tag_sauna').send({ name: '   ' })
    expect(res.status).toBe(400)
    expect(store.renamed).toEqual([])
  })

  test('refuses an empty name', async () => {
    const res = await supertest(app()).put('/user/tag-mappings/tag_sauna').send({ name: '' })
    expect(res.status).toBe(400)
    expect(store.renamed).toEqual([])
  })
})
