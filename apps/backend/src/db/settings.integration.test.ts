import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query, withUserTransaction } from './connection.ts'
import {
  claimSettingsFlag,
  getUserSettings,
  mutateTrainingLoadSettings,
  readUserSettingsIn,
  upsertUserSettings,
} from './settings.ts'

const CONTAINER_TIMEOUT = 120_000

describe('Settings Integration Tests', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('readUserSettingsIn', () => {
    test('reads the stored settings in a transaction, and null when there are none', async () => {
      const user = getTestUser()
      expect(await withUserTransaction(user, (tx) => readUserSettingsIn(tx))).toBeNull()
      await upsertUserSettings(user, { item_icons: { 'activity:sleep': '😴' } })
      expect((await withUserTransaction(user, (tx) => readUserSettingsIn(tx)))?.item_icons).toEqual({
        'activity:sleep': '😴',
      })
    })
  })

  describe('claimSettingsFlag', () => {
    test('concurrent claims without a settings row: exactly one wins and one row exists', async () => {
      const user = getTestUser()
      const results = await Promise.all([
        claimSettingsFlag(user, 'run_category_rules_seeded'),
        claimSettingsFlag(user, 'run_category_rules_seeded'),
      ])
      expect(results.filter(Boolean)).toHaveLength(1)
      expect((await query(user, `SELECT 1 FROM user_settings`)).rowCount).toBe(1)
      expect(await claimSettingsFlag(user, 'run_category_rules_seeded')).toBe(false)
    })

    test('an upsert running alongside a claim does not drop the flag', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { sex: 'male' })
      for (let i = 0; i < 5; i++) {
        await Promise.all([
          upsertUserSettings(user, { lastfm_username: `me-${i}` }),
          claimSettingsFlag(user, `flag_${i}`),
        ])
        expect(await getUserSettings(user)).toMatchObject({ lastfm_username: `me-${i}`, [`flag_${i}`]: true })
      }
    })

    test('sets the flag on an existing row and keeps the other settings', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { lastfm_username: 'me' })
      expect(await claimSettingsFlag(user, 'run_category_rules_seeded')).toBe(true)
      expect(await claimSettingsFlag(user, 'run_category_rules_seeded')).toBe(false)
      expect(await getUserSettings(user)).toMatchObject({
        lastfm_username: 'me',
        run_category_rules_seeded: true,
      })
    })
  })

  describe('training_load internal fields', () => {
    test('a stale copy written back changes the time constant and keeps the dirty mark and lease', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { training_load: { tau_acute: 7 } })
      const stale = (await getUserSettings(user))!.training_load!
      const marked = await mutateTrainingLoadSettings(user, (current) => ({
        ...current,
        impulse_dirty_rev: 1,
        impulse_recompute_lease: { holder: 'process-a', until: '2026-11-18T12:02:00.000Z' },
        impulse_watermark: '2026-11-17T08:00:00.000Z',
      }))

      await upsertUserSettings(user, { training_load: { ...stale, tau_chronic: 50 } })

      expect((await getUserSettings(user))?.training_load).toEqual({ ...marked, tau_chronic: 50 })
    })

    test('the clear list still removes training_load', async () => {
      const user = getTestUser()
      await mutateTrainingLoadSettings(user, () => ({ impulse_watermark: '2026-11-17T08:00:00.000Z' }))
      await upsertUserSettings(user, {}, ['training_load'])
      expect(await getUserSettings(user)).not.toHaveProperty('training_load')
    })

    test('clearing training_load keeps a recompute lease in progress', async () => {
      const user = getTestUser()
      const lease = { holder: 'process-a', until: '2026-11-18T12:02:00.000Z' }
      await mutateTrainingLoadSettings(user, () => ({
        impulse_recompute_lease: lease,
        impulse_watermark: '2026-11-17T08:00:00.000Z',
        tau_acute: 5,
      }))
      await upsertUserSettings(user, {}, ['training_load'])
      expect((await getUserSettings(user))?.training_load).toEqual({ impulse_recompute_lease: lease })
    })
  })

  describe('mutateTrainingLoadSettings', () => {
    test('concurrent changes to training_load are all kept, along with the other settings', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { sex: 'female', training_load: { tau_acute: 7 } })
      await Promise.all(
        Array.from({ length: 10 }, () =>
          mutateTrainingLoadSettings(user, (current) => ({
            ...current,
            impulse_dirty_rev: (current?.impulse_dirty_rev ?? 0) + 1,
          })),
        ),
      )
      expect(await getUserSettings(user)).toMatchObject({
        sex: 'female',
        training_load: { impulse_dirty_rev: 10, tau_acute: 7 },
      })
    })

    test('returns what it stored, creates a first row, and undefined removes training_load', async () => {
      const user = getTestUser()
      expect(
        await mutateTrainingLoadSettings(user, () => ({ impulse_watermark: undefined, tau_acute: 5 })),
      ).toEqual({
        tau_acute: 5,
      })
      expect((await getUserSettings(user))?.training_load).toEqual({ tau_acute: 5 })

      expect(await mutateTrainingLoadSettings(user, () => undefined)).toBeUndefined()
      expect(await getUserSettings(user)).not.toHaveProperty('training_load')
    })
  })

  describe('search_indexing', () => {
    test('an update of one switch keeps the others', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { search_indexing: { articles: true, profile: true } })
      await upsertUserSettings(user, { search_indexing: { posts: true, profile: false } })
      expect((await getUserSettings(user))?.search_indexing).toEqual({
        articles: true,
        posts: true,
        profile: false,
      })
    })

    test('switches flipped by concurrent updates all land', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { search_indexing: { articles: true } })
      await Promise.all([
        upsertUserSettings(user, { search_indexing: { profile: true } }),
        upsertUserSettings(user, { search_indexing: { articles: false } }),
        upsertUserSettings(user, { search_indexing: { dashboards: true } }),
        upsertUserSettings(user, { search_indexing: { exercises: true } }),
      ])
      expect((await getUserSettings(user))?.search_indexing).toEqual({
        articles: false,
        dashboards: true,
        exercises: true,
        profile: true,
      })
    })

    test('an update that does not name it leaves it as stored', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { search_indexing: { posts: true } })
      await upsertUserSettings(user, { sex: 'male' })
      expect((await getUserSettings(user))?.search_indexing).toEqual({ posts: true })
    })
  })

  describe('a function update', () => {
    test('is given the stored settings and its result is merged', async () => {
      const user = getTestUser()
      await upsertUserSettings(user, { sex: 'female', tag_mappings: { tag_a: 'A' } })
      const seen: unknown[] = []

      const stored = await upsertUserSettings(user, (current) => {
        seen.push(current)
        return { tag_mappings: { ...current.tag_mappings, tag_b: 'B' } }
      })

      expect(seen).toEqual([{ sex: 'female', tag_mappings: { tag_a: 'A' } }])
      expect(stored).toEqual({ sex: 'female', tag_mappings: { tag_a: 'A', tag_b: 'B' } })
      expect(await getUserSettings(user)).toEqual(stored)
    })

    test('concurrent function updates that each add a key all land', async () => {
      const user = getTestUser()
      const keys = ['tag_a', 'tag_b', 'tag_c', 'tag_d']

      await Promise.all(
        keys.map((key) =>
          upsertUserSettings(user, (current) => ({ tag_mappings: { ...current.tag_mappings, [key]: key } })),
        ),
      )

      expect((await getUserSettings(user))?.tag_mappings).toEqual(
        Object.fromEntries(keys.map((key) => [key, key])),
      )
    })
  })

  describe('User Settings with tag_mappings', () => {
    test('stores and retrieves tag_mappings', async () => {
      const user = getTestUser()
      const mappings = {
        '067e2862-8cf8-4307-a621-0636dd379cda': 'Hot Chocolate',
        '4ddc8bc2-911d-467d-8c9d-dac2ece87d0a': 'YinYoga',
      }

      await upsertUserSettings(user, { tag_mappings: mappings })

      const settings = await getUserSettings(user)
      expect(settings?.tag_mappings).toEqual(mappings)
    })

    test('updates tag_mappings while preserving other settings', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { birth_date: '1990-01-15' })

      const mappings = { 'test-uuid': 'Test Tag' }
      await upsertUserSettings(user, { tag_mappings: mappings })

      const settings = await getUserSettings(user)
      expect(settings?.birth_date).toBe('1990-01-15')
      expect(settings?.tag_mappings).toEqual(mappings)
    })

    test('replaces tag_mappings with empty object to clear', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { tag_mappings: { 'test-uuid': 'Test' } })
      // Setting to empty object effectively clears the mappings
      await upsertUserSettings(user, { tag_mappings: {} })

      const settings = await getUserSettings(user)
      expect(settings?.tag_mappings).toEqual({})
    })

    test('clears a key listed in clear so the setting reverts to its default (#1063)', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { lastfm_username: 'bob', tag_mappings: { 'test-uuid': 'Test' } })
      await upsertUserSettings(user, {}, ['tag_mappings'])

      const settings = await getUserSettings(user)
      expect(settings?.tag_mappings).toBeUndefined()
      expect(settings?.lastfm_username).toBe('bob')
    })

    test('preserves tag_mappings when update does not include tag_mappings', async () => {
      const user = getTestUser()
      const mappings = { 'test-uuid': 'Test' }

      await upsertUserSettings(user, { tag_mappings: mappings })
      // Updating other fields should not affect tag_mappings
      await upsertUserSettings(user, { birth_date: '2000-01-01' })

      const settings = await getUserSettings(user)
      expect(settings?.tag_mappings).toEqual(mappings)
      expect(settings?.birth_date).toBe('2000-01-01')
    })
  })

  describe('User Settings with calendars', () => {
    test('stores and retrieves calendars', async () => {
      const user = getTestUser()
      const calendars = [
        { name: 'Work', url: 'https://example.com/work.ics' },
        { name: 'Personal', url: 'https://example.com/personal.ics' },
      ]

      await upsertUserSettings(user, { calendars })

      const settings = await getUserSettings(user)
      expect(settings?.calendars).toEqual(calendars)
    })

    test('updates calendars while preserving other settings', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { birth_date: '1990-01-15' })

      const calendars = [{ name: 'Work', url: 'https://example.com/work.ics' }]
      await upsertUserSettings(user, { calendars })

      const settings = await getUserSettings(user)
      expect(settings?.birth_date).toBe('1990-01-15')
      expect(settings?.calendars).toEqual(calendars)
    })

    test('replaces calendars with empty array to clear', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, {
        calendars: [{ name: 'Work', url: 'https://example.com/work.ics' }],
      })
      await upsertUserSettings(user, { calendars: [] })

      const settings = await getUserSettings(user)
      expect(settings?.calendars).toEqual([])
    })

    test('preserves calendars when update does not include calendars', async () => {
      const user = getTestUser()
      const calendars = [{ name: 'Work', url: 'https://example.com/work.ics' }]

      await upsertUserSettings(user, { calendars })
      await upsertUserSettings(user, { birth_date: '2000-01-01' })

      const settings = await getUserSettings(user)
      expect(settings?.calendars).toEqual(calendars)
      expect(settings?.birth_date).toBe('2000-01-01')
    })
  })

  describe('User Settings with dashboard', () => {
    const sampleDashboard = {
      sections: [
        {
          id: 'test-section',
          title: 'Test Section',
          type: 'metrics' as const,
          widgets: [
            {
              config: { metric: 'hrv_7day' as const, title: 'Test HRV' },
              id: 'test-widget',
              type: 'metric_card' as const,
            },
          ],
        },
      ],
      version: 1 as const,
    }

    test('stores and retrieves dashboard config', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { dashboard: sampleDashboard })

      const settings = await getUserSettings(user)
      expect(settings?.dashboard).toEqual(sampleDashboard)
    })

    test('updates dashboard while preserving other settings', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { birth_date: '1990-01-15' })
      await upsertUserSettings(user, { dashboard: sampleDashboard })

      const settings = await getUserSettings(user)
      expect(settings?.birth_date).toBe('1990-01-15')
      expect(settings?.dashboard).toEqual(sampleDashboard)
    })

    test('preserves dashboard when explicitly set to undefined (undefined means no change)', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { dashboard: sampleDashboard })
      // Note: undefined at db level means "don't update", not "clear"
      // Clearing is handled at the service layer by omitting the key from merged object
      await upsertUserSettings(user, { dashboard: undefined })

      const settings = await getUserSettings(user)
      // Dashboard should be preserved since undefined means "no change"
      expect(settings?.dashboard).toEqual(sampleDashboard)
    })

    test('preserves dashboard when update does not include dashboard', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { dashboard: sampleDashboard })
      await upsertUserSettings(user, { birth_date: '2000-01-01' })

      const settings = await getUserSettings(user)
      expect(settings?.dashboard).toEqual(sampleDashboard)
      expect(settings?.birth_date).toBe('2000-01-01')
    })

    test('stores complex dashboard with multiple sections and widget types', async () => {
      const user = getTestUser()
      const complexDashboard = {
        sections: [
          {
            id: 'metrics-section',
            title: 'Health Metrics',
            type: 'metrics' as const,
            widgets: [
              {
                config: { metric: 'hrv_7day' as const, title: 'HRV', unit: 'ms' },
                id: 'hrv-card',
                type: 'metric_card' as const,
              },
              {
                config: { color: '#3b82f6', lookback_days: 30, metric: 'sleep_score' as const },
                id: 'sleep-sparkline',
                type: 'sparkline_card' as const,
              },
            ],
          },
          {
            collapsed: true,
            id: 'charts-section',
            title: 'Trends',
            type: 'charts' as const,
            widgets: [
              {
                config: { half_life_days: 15, pattern: 'coffee', source_type: 'tag' as const },
                id: 'coffee-trend',
                type: 'trend_chart' as const,
              },
            ],
          },
          {
            id: 'links-section',
            title: 'Quick Links',
            type: 'links' as const,
            widgets: [
              {
                config: { href: '/sleep', icon: 'sleep' as const, label: 'Sleep' },
                id: 'link-sleep',
                type: 'quick_link' as const,
              },
            ],
          },
        ],
        version: 1 as const,
      }

      await upsertUserSettings(user, { dashboard: complexDashboard })

      const settings = await getUserSettings(user)
      expect(settings?.dashboard).toEqual(complexDashboard)
      expect(settings?.dashboard?.sections).toHaveLength(3)
      expect(settings?.dashboard?.sections[0].widgets).toHaveLength(2)
      expect(settings?.dashboard?.sections[1].collapsed).toBe(true)
    })
  })

  describe('User Settings with sex', () => {
    test('stores and retrieves sex', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { sex: 'male' })

      const settings = await getUserSettings(user)
      expect(settings?.sex).toBe('male')
    })

    test('updates sex while preserving other settings', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { birth_date: '1990-01-15' })
      await upsertUserSettings(user, { sex: 'female' })

      const settings = await getUserSettings(user)
      expect(settings?.birth_date).toBe('1990-01-15')
      expect(settings?.sex).toBe('female')
    })

    test('preserves sex when update does not include sex', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { sex: 'male' })
      await upsertUserSettings(user, { birth_date: '2000-01-01' })

      const settings = await getUserSettings(user)
      expect(settings?.sex).toBe('male')
      expect(settings?.birth_date).toBe('2000-01-01')
    })
  })

  describe('User Settings with the time zone choice', () => {
    test('stores a zone chosen by hand with tz_follows_device false, and clears both', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { device_timezone: 'Europe/Stockholm', tz_follows_device: false })

      const stored = await getUserSettings(user)
      expect(stored?.device_timezone).toBe('Europe/Stockholm')
      expect(stored?.tz_follows_device).toBe(false)

      await upsertUserSettings(user, {}, ['device_timezone', 'tz_follows_device'])

      const cleared = await getUserSettings(user)
      expect(cleared?.device_timezone).toBeUndefined()
      expect(cleared?.tz_follows_device).toBeUndefined()
    })
  })

  describe('User Settings with the get-started guide state', () => {
    test('stores the dismissal and manual steps, and clears them', async () => {
      const user = getTestUser()

      await upsertUserSettings(user, { sex: 'male' })
      await upsertUserSettings(user, {
        onboarding_dismissed_at: '2026-11-01T10:00:00.000Z',
        onboarding_manual_done: ['ask_ai'],
      })

      const stored = await getUserSettings(user)
      expect(stored?.onboarding_dismissed_at).toBe('2026-11-01T10:00:00.000Z')
      expect(stored?.onboarding_manual_done).toEqual(['ask_ai'])
      expect(stored?.sex).toBe('male')

      await upsertUserSettings(user, {}, ['onboarding_dismissed_at', 'onboarding_manual_done'])

      const cleared = await getUserSettings(user)
      expect(cleared?.onboarding_dismissed_at).toBeUndefined()
      expect(cleared?.onboarding_manual_done).toBeUndefined()
      expect(cleared?.sex).toBe('male')
    })
  })
})
