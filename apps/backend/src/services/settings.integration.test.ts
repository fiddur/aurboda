import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import type * as CentralDbModule from './central-db.ts'

import { query } from '../db/connection.ts'
import {
  activityTypeExists,
  findActivityTypeForName,
  getActivityById,
  insertActivity,
  insertActivityTypeDefinition,
  listSyncAuthFailures,
  upsertSyncState,
} from '../db/index.ts'
import { getUserSettings, upsertUserSettings } from '../db/settings.ts'
import { calendarRef } from '../integrations/ical/credentials.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { setTagMapping, validateAndUpdateSettings } from './settings.ts'

vi.mock('./central-db.ts', async (importActual) => ({
  ...(await importActual<typeof CentralDbModule>()),
  getCentralDb: () => ({
    getLastFmApiKey: async () => null,
    getServerSetting: async () => null,
    isAdmin: async () => false,
  }),
}))

const CONTAINER_TIMEOUT = 120_000

describe('setTagMapping (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    await query(getTestUser(), `DELETE FROM activity_type_definitions WHERE is_builtin = false`)
  })

  const givenTaggedActivity = async (tagKey: string, activityType: string) => {
    const user = getTestUser()
    if (!(await activityTypeExists(user, activityType))) {
      await insertActivityTypeDefinition(user, {
        display_category: 'other',
        display_name: activityType,
        name: activityType,
      })
    }
    const id = await insertActivity(user, {
      activity_type: activityType,
      data: { tag_key: tagKey },
      end_time: new Date('2026-03-01T21:00:00Z'),
      external_id: `oura-${tagKey}`,
      source: 'oura',
      start_time: new Date('2026-03-01T20:00:00Z'),
    })
    return { id, user }
  }

  test('a name that is not a type yet creates it and moves the activities to it', async () => {
    const { id, user } = await givenTaggedActivity('tag_generic_sauna', 'yoga')
    await query(user, `DELETE FROM activity_type_definitions WHERE name = 'sauna'`)

    const mapping = await setTagMapping(user, 'tag_generic_sauna', 'sauna', '🧖')

    expect(mapping).toEqual({ tag_generic_sauna: 'sauna' })
    expect(await activityTypeExists(user, 'sauna')).toBe(true)
    expect((await getActivityById(user, id))?.activity_type).toBe('sauna')
    const settings = await getUserSettings(user)
    expect(settings?.tag_mappings).toEqual({ tag_generic_sauna: 'sauna' })
    expect(settings?.item_icons).toEqual({ 'activity:sauna': '🧖' })
  })

  test('the icon is stored under the id key of the type the name resolves to (#2366)', async () => {
    const user = getTestUser()
    await upsertUserSettings(user, { item_icons: { Coffee: '🍵' } })

    await setTagMapping(user, 'tag_x', 'Coffee', '☕')

    expect((await getUserSettings(user))?.item_icons).toEqual({ 'activity:coffee': '☕' })
  })

  test('a display name moves the activities to its snake-cased type and keeps the name in the mapping', async () => {
    const { id, user } = await givenTaggedActivity('tag_cold_plunge', 'yoga')

    const mapping = await setTagMapping(user, 'tag_cold_plunge', 'Cold Plunge')

    expect(mapping).toEqual({ tag_cold_plunge: 'Cold Plunge' })
    expect(await activityTypeExists(user, 'cold_plunge')).toBe(true)
    expect((await getActivityById(user, id))?.activity_type).toBe('cold_plunge')
    expect((await getUserSettings(user))?.tag_mappings).toEqual({ tag_cold_plunge: 'Cold Plunge' })
  })

  test('an existing type is used as it is', async () => {
    const { id, user } = await givenTaggedActivity('tag_generic_meditation', 'yoga')
    await givenTaggedActivity('tag_unrelated', 'meditation')
    const typesBefore = (await query(user, `SELECT count(*)::int AS n FROM activity_type_definitions`))
      .rows[0].n

    await setTagMapping(user, 'tag_generic_meditation', 'meditation')

    expect((await getActivityById(user, id))?.activity_type).toBe('meditation')
    expect((await query(user, `SELECT count(*)::int AS n FROM activity_type_definitions`)).rows[0].n).toBe(
      typesBefore,
    )
  })

  test('concurrent mappings of different keys to one name all land (#2299)', async () => {
    const user = getTestUser()
    const keys = ['tag_sauna', 'tag_sauna_evening', 'tag_sauna_x', 'tag_sauna_y']

    await Promise.all(keys.map((key) => setTagMapping(user, key, 'Infrared Sauna', '🧖')))

    const settings = await getUserSettings(user)
    expect(settings?.tag_mappings).toEqual(Object.fromEntries(keys.map((key) => [key, 'Infrared Sauna'])))
    expect(settings?.item_icons).toEqual({ 'activity:infrared_sauna': '🧖' })
  })

  test('concurrent mappings to different names keep every name and icon (#2299)', async () => {
    const user = getTestUser()
    const mappings = [
      { icon: '🧖', key: 'tag_sauna', name: 'Infrared Sauna' },
      { icon: '🧊', key: 'tag_cold', name: 'Cold Plunge' },
      { icon: '☕', key: 'tag_coffee', name: 'Morning Coffee' },
      { icon: '🧘', key: 'tag_yoga', name: 'Yin Yoga' },
    ]

    await Promise.all(mappings.map(({ icon, key, name }) => setTagMapping(user, key, name, icon)))

    const settings = await getUserSettings(user)
    expect(settings?.tag_mappings).toEqual(Object.fromEntries(mappings.map(({ key, name }) => [key, name])))
    const typeIcons = await Promise.all(
      mappings.map(async ({ icon, name }) => [`activity:${await findActivityTypeForName(user, name)}`, icon]),
    )
    expect(settings?.item_icons).toEqual(Object.fromEntries(typeIcons))
  })
})

describe('validateAndUpdateSettings (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('concurrent icon updates of different items all land (#2311)', async () => {
    const user = getTestUser()
    await upsertUserSettings(user, { item_icons: { Coffee: '☕' } })
    const icons = { 'exercise:Running': '🏃', 'exercise:Yoga': '🧘', Sauna: '🧖', Tea: '🍵' }

    const results = await Promise.all(
      Object.entries(icons).map(([item, icon]) =>
        validateAndUpdateSettings(user, { item_icons: { [item]: icon } }),
      ),
    )

    expect(results.every((result) => result.success)).toBe(true)
    expect((await getUserSettings(user))?.item_icons).toEqual({ Coffee: '☕', ...icons })
  })

  test('concurrent stale-data days of different sources both land', async () => {
    const user = getTestUser()

    await Promise.all([
      validateAndUpdateSettings(user, { sync_stale_days: { oura: 5 } }),
      validateAndUpdateSettings(user, { sync_stale_days: { owntracks: 0 } }),
    ])

    expect((await getUserSettings(user))?.sync_stale_days).toEqual({ oura: 5, owntracks: 0 })
  })

  test("a unit change reads the other unit's step as the new unit's default", async () => {
    const user = getTestUser()
    await validateAndUpdateSettings(user, { strength_weight_step: 0.5 })

    const lb = await validateAndUpdateSettings(user, { strength_weight_unit: 'lb' })

    expect(lb.strength_weight_unit).toBe('lb')
    expect(lb.strength_weight_step).toBe(5)
    expect((await getUserSettings(user))?.strength_weight_step).toBe(0.5)
  })

  test('null on a source resets it to its default, and null for the field resets every source', async () => {
    const user = getTestUser()
    await validateAndUpdateSettings(user, { sync_stale_days: { oura: 5, owntracks: 0 } })

    const reset = await validateAndUpdateSettings(user, { sync_stale_days: { oura: null } })
    expect(reset.sync_stale_days.oura).toBe(3)
    expect(reset.sync_stale_days.owntracks).toBe(0)

    await validateAndUpdateSettings(user, { sync_stale_days: { owntracks: null } })
    expect((await getUserSettings(user))?.sync_stale_days).toBeUndefined()

    await validateAndUpdateSettings(user, { sync_stale_days: { garmin: 10, lastfm: 0 } })
    const all = await validateAndUpdateSettings(user, { sync_stale_days: null })
    expect(all.sync_stale_days.garmin).toBe(3)
    expect(all.sync_stale_days.lastfm).toBe(3)
    expect((await getUserSettings(user))?.sync_stale_days).toBeUndefined()
  })

  test('a calendar URL and password are stored, kept by a list sent back without them, and never returned', async () => {
    const user = getTestUser()
    const home = { name: 'Home', url: 'https://cloud.example.org/home.ics', username: 'alice' }
    await validateAndUpdateSettings(user, { calendars: [{ ...home, password: 's3cret' }] })

    const work = { name: 'Work', url: 'https://cal.example.org/work.ics' }
    const result = await validateAndUpdateSettings(user, {
      calendars: [{ name: 'Home', username: 'alice' }, work],
    })

    expect((await getUserSettings(user))?.calendars).toEqual([{ ...home, password: 's3cret' }, work])
    expect(result.calendars).toEqual([
      {
        host: 'cloud.example.org',
        name: 'Home',
        password_set: true,
        ref: calendarRef(home.url),
        username: 'alice',
      },
      { host: 'cal.example.org', name: 'Work', password_set: false, ref: calendarRef(work.url) },
    ])
  })

  test("a new source key clears that source's stored sync refusal", async () => {
    const user = getTestUser()
    const refused = new Date('2026-11-01T10:00:00Z')
    await upsertSyncState(user, {
      auth_failed_at: refused,
      data_type: 'productivity',
      provider: 'rescuetime',
      status: 'error',
    })
    await upsertSyncState(user, {
      auth_failed_at: refused,
      data_type: 'scrobbles',
      provider: 'lastfm',
      status: 'error',
    })

    const result = await validateAndUpdateSettings(user, { rescue_time_key: 'new-key' })

    expect(result.success).toBe(true)
    expect(await listSyncAuthFailures(user)).toEqual([
      { auth_failed_at: refused, data_type: 'scrobbles', provider: 'lastfm' },
    ])
  })
})
