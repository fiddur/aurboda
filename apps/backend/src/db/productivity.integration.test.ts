import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { ProductivityRecord } from '../db/types.ts'

import {
  batchUpdateResolvedCategory,
  deleteProductivityRecord,
  getAllProductivityForCategorization,
  getDistinctApps,
  getProductivity,
  getProductivityBucketed,
  getUncategorizedAppTitles,
  insertProductivity,
  restoreProductivityRecord,
  supersedeClippedProductivity,
} from '../db/index.ts'
import { syncProductivitySegments } from '../services/productivity-segments.ts'
import { categoryResolver } from '../services/screentime-rules.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { withUserTransaction } from './connection.ts'

const CONTAINER_TIMEOUT = 120_000

const makeRecord = (
  partial: Partial<ProductivityRecord> & Pick<ProductivityRecord, 'activity'>,
): ProductivityRecord => ({
  device_name: '',
  duration_sec: 300,
  end_time: new Date('2024-01-15T10:05:00Z'),
  source: 'activitywatch' as const,
  start_time: new Date('2024-01-15T10:00:00Z'),
  ...partial,
})

describe('Productivity Integration Tests', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('insertProductivity', () => {
    test('inserts records and retrieves them', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'vscode', title: 'main.ts — myproject' })])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records).toHaveLength(1)
      expect(records[0].activity).toBe('vscode')
      expect(records[0].title).toBe('main.ts — myproject')
    })

    test('inserts records with resolved_category as string array', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'vscode',
          resolved_category: ['Work', 'Programming'],
        }),
      ])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records).toHaveLength(1)
      expect(records[0].resolved_category).toEqual(['Work', 'Programming'])
    })

    test('keeps a deeper stored category only after a rule timed out, and only for the same title', async () => {
      const user = getTestUser()
      const store = async (
        options: { ruleTimedOut?: boolean },
        partial: Partial<ProductivityRecord>,
      ): Promise<string[] | undefined> => {
        await insertProductivity(
          user,
          [makeRecord({ activity: 'vscode', title: 'main.ts', ...partial })],
          options,
        )
        const [record] = await getProductivity(
          user,
          new Date('2024-01-15T00:00:00Z'),
          new Date('2024-01-15T23:59:59Z'),
        )
        return record.resolved_category
      }
      const timedOut = { ruleTimedOut: true }

      expect(await store(timedOut, { resolved_category: ['Work', 'Code'] })).toEqual(['Work', 'Code'])
      expect(await store(timedOut, {})).toEqual(['Work', 'Code'])
      expect(await store(timedOut, { resolved_category: ['Work'] })).toEqual(['Work', 'Code'])
      expect(await store(timedOut, { resolved_category: ['Media', 'TV'] })).toEqual(['Media', 'TV'])
      expect(await store(timedOut, { title: 'other.ts' })).toBeUndefined()
      expect(await store(timedOut, { resolved_category: ['Work'], title: 'other.ts' })).toEqual(['Work'])
      expect(await store({}, { title: 'other.ts' })).toBeUndefined()
    })

    test('inserts records with single-element resolved_category', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'netflix',
          resolved_category: ['TV'],
        }),
      ])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records).toHaveLength(1)
      expect(records[0].resolved_category).toEqual(['TV'])
    })

    test('inserts records with no resolved_category', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'unknown-app' })])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records).toHaveLength(1)
      expect(records[0].resolved_category).toBeUndefined()
    })

    test('inserts multiple records at once', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'vscode',
          end_time: new Date('2024-01-15T10:05:00Z'),
          resolved_category: ['Work', 'Programming'],
          start_time: new Date('2024-01-15T10:00:00Z'),
        }),
        makeRecord({
          activity: 'firefox',
          end_time: new Date('2024-01-15T10:10:00Z'),
          resolved_category: ['Media', 'Social Media'],
          start_time: new Date('2024-01-15T10:05:00Z'),
        }),
        makeRecord({
          activity: 'slack',
          end_time: new Date('2024-01-15T10:15:00Z'),
          start_time: new Date('2024-01-15T10:10:00Z'),
        }),
      ])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records).toHaveLength(3)
      expect(records[0].resolved_category).toEqual(['Work', 'Programming'])
      expect(records[1].resolved_category).toEqual(['Media', 'Social Media'])
      expect(records[2].resolved_category).toBeUndefined()
    })

    test('handles resolved_category with special characters', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'test-app',
          resolved_category: ['Category "A"', 'Sub,category'],
        }),
      ])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records).toHaveLength(1)
      expect(records[0].resolved_category).toEqual(['Category "A"', 'Sub,category'])
    })

    test('does nothing for empty array', async () => {
      const user = getTestUser()
      await insertProductivity(user, [])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records).toHaveLength(0)
    })

    test('upserts on conflict', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'vscode', title: 'old title' })])
      await insertProductivity(user, [
        makeRecord({
          activity: 'vscode',
          resolved_category: ['Work'],
          title: 'new title',
        }),
      ])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records).toHaveLength(1)
      expect(records[0].title).toBe('new title')
      expect(records[0].resolved_category).toEqual(['Work'])
    })
  })

  describe('batchUpdateResolvedCategory', () => {
    test('updates resolved_category for existing records', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'vscode' })])

      const all = await getAllProductivityForCategorization(user)
      expect(all).toHaveLength(1)

      await batchUpdateResolvedCategory(user, [{ id: all[0].id, resolved_category: ['Work', 'Programming'] }])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records[0].resolved_category).toEqual(['Work', 'Programming'])
    })

    test('updates single-element category (the original bug case)', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'netflix' })])

      const all = await getAllProductivityForCategorization(user)
      await batchUpdateResolvedCategory(user, [{ id: all[0].id, resolved_category: ['TV'] }])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records[0].resolved_category).toEqual(['TV'])
    })

    test('updates deeply nested category path', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'aw-watcher' })])

      const all = await getAllProductivityForCategorization(user)
      await batchUpdateResolvedCategory(user, [
        { id: all[0].id, resolved_category: ['Work', 'Programming', 'ActivityWatch'] },
      ])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records[0].resolved_category).toEqual(['Work', 'Programming', 'ActivityWatch'])
    })

    test('sets resolved_category to null', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'vscode', resolved_category: ['Work'] })])

      const all = await getAllProductivityForCategorization(user)
      await batchUpdateResolvedCategory(user, [{ id: all[0].id, resolved_category: null }])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records[0].resolved_category).toBeUndefined()
    })

    test('updates multiple records in a batch', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'vscode',
          end_time: new Date('2024-01-15T10:05:00Z'),
          start_time: new Date('2024-01-15T10:00:00Z'),
        }),
        makeRecord({
          activity: 'netflix',
          end_time: new Date('2024-01-15T10:10:00Z'),
          start_time: new Date('2024-01-15T10:05:00Z'),
        }),
        makeRecord({
          activity: 'slack',
          end_time: new Date('2024-01-15T10:15:00Z'),
          start_time: new Date('2024-01-15T10:10:00Z'),
        }),
      ])

      const all = await getAllProductivityForCategorization(user)
      expect(all).toHaveLength(3)

      await batchUpdateResolvedCategory(user, [
        { id: all.find((r) => r.activity === 'vscode')!.id, resolved_category: ['Work', 'Programming'] },
        { id: all.find((r) => r.activity === 'netflix')!.id, resolved_category: ['TV'] },
        { id: all.find((r) => r.activity === 'slack')!.id, resolved_category: null },
      ])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      const byActivity = Object.fromEntries(records.map((r) => [r.activity, r]))
      expect(byActivity['vscode'].resolved_category).toEqual(['Work', 'Programming'])
      expect(byActivity['netflix'].resolved_category).toEqual(['TV'])
      expect(byActivity['slack'].resolved_category).toBeUndefined()
    })

    test('handles category with spaces in name', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'reddit' })])

      const all = await getAllProductivityForCategorization(user)
      await batchUpdateResolvedCategory(user, [
        { id: all[0].id, resolved_category: ['Media', 'Social Media'] },
      ])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(records[0].resolved_category).toEqual(['Media', 'Social Media'])
    })

    test('does nothing for empty updates array', async () => {
      const user = getTestUser()
      await batchUpdateResolvedCategory(user, [])
      // Should not throw
    })
  })

  describe('getAllProductivityForCategorization', () => {
    test('returns id, activity, title and resolved_category', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({ activity: 'vscode', resolved_category: ['Work', 'Programming'], title: 'main.ts' }),
      ])

      const records = await getAllProductivityForCategorization(user)
      expect(records).toHaveLength(1)
      expect(records[0]).toHaveProperty('id')
      expect(records[0]).toHaveProperty('activity', 'vscode')
      expect(records[0]).toHaveProperty('title', 'main.ts')
      expect(records[0]).toHaveProperty('resolved_category', ['Work', 'Programming'])
      expect(records[0]).toHaveProperty('has_segments', false)
    })

    test('says which records have or had browser segments', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'Firefox',
          browser_segments: [{ duration_sec: 60, hostname: 'a.example', offset_sec: 0 }],
        }),
        makeRecord({ activity: 'Chromium', browser_segments: [] }),
        makeRecord({ activity: 'vscode' }),
      ])

      const records = await getAllProductivityForCategorization(user)
      expect(Object.fromEntries(records.map((r) => [r.activity, r.has_segments]))).toEqual({
        Chromium: true,
        Firefox: true,
        vscode: false,
      })
    })

    test('excludes soft-deleted records', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'vscode' })])

      const all = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      await deleteProductivityRecord(user, all[0].id!)

      const forCategorization = await getAllProductivityForCategorization(user)
      expect(forCategorization).toHaveLength(0)
    })
  })

  describe('getDistinctApps', () => {
    test('returns distinct apps with categories, titles, and stats', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'vscode',
          duration_sec: 300,
          end_time: new Date('2024-01-15T10:05:00Z'),
          resolved_category: ['Work', 'Programming'],
          start_time: new Date('2024-01-15T10:00:00Z'),
          title: 'main.ts — myproject',
        }),
        makeRecord({
          activity: 'vscode',
          duration_sec: 600,
          end_time: new Date('2024-01-15T10:15:00Z'),
          resolved_category: ['Work', 'Programming'],
          start_time: new Date('2024-01-15T10:05:00Z'),
          title: 'main.ts — myproject',
        }),
        makeRecord({
          activity: 'firefox',
          duration_sec: 120,
          end_time: new Date('2024-01-15T10:17:00Z'),
          start_time: new Date('2024-01-15T10:15:00Z'),
        }),
      ])

      const apps = await getDistinctApps(user)
      expect(apps).toHaveLength(2)

      // Sorted by last_seen desc, so firefox (10:15) first, vscode (10:05) second
      expect(apps[0].activity).toBe('firefox')
      expect(apps[0].title).toBeUndefined()
      expect(apps[0].resolved_category).toBeUndefined()
      expect(apps[0].total_duration_sec).toBe(120)
      expect(apps[0].record_count).toBe(1)
      expect(apps[0].last_seen).toBeDefined()

      expect(apps[1].activity).toBe('vscode')
      expect(apps[1].title).toBe('main.ts — myproject')
      expect(apps[1].resolved_category).toEqual(['Work', 'Programming'])
      expect(apps[1].total_duration_sec).toBe(900)
      expect(apps[1].record_count).toBe(2)
      expect(apps[1].last_seen).toBeDefined()
    })

    test('groups separately by title (e.g. browser with different window titles)', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'firefox',
          duration_sec: 300,
          end_time: new Date('2024-01-15T10:05:00Z'),
          resolved_category: ['Media', 'TV'],
          start_time: new Date('2024-01-15T10:00:00Z'),
          title: 'Netflix - Mozilla Firefox',
        }),
        makeRecord({
          activity: 'firefox',
          duration_sec: 200,
          end_time: new Date('2024-01-15T10:08:20Z'),
          resolved_category: ['Work'],
          start_time: new Date('2024-01-15T10:05:00Z'),
          title: 'GitHub - Mozilla Firefox',
        }),
      ])

      const apps = await getDistinctApps(user)
      // Same app with different titles and categories = two entries
      expect(apps).toHaveLength(2)
      const activities = apps.map((a) => a.activity)
      expect(activities).toEqual(['firefox', 'firefox'])
      const titles = apps.map((a) => a.title)
      expect(titles).toContain('Netflix - Mozilla Firefox')
      expect(titles).toContain('GitHub - Mozilla Firefox')
    })

    test('groups separately by resolved_category', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'firefox',
          duration_sec: 300,
          end_time: new Date('2024-01-15T10:05:00Z'),
          resolved_category: ['Work'],
          start_time: new Date('2024-01-15T10:00:00Z'),
          title: 'GitHub',
        }),
        makeRecord({
          activity: 'firefox',
          duration_sec: 200,
          end_time: new Date('2024-01-15T10:08:20Z'),
          resolved_category: ['Media', 'Social Media'],
          start_time: new Date('2024-01-15T10:05:00Z'),
          title: 'Twitter',
        }),
      ])

      const apps = await getDistinctApps(user)
      // Same app with different titles/categories = two entries
      expect(apps).toHaveLength(2)
    })

    test('excludes soft-deleted records', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'vscode', duration_sec: 300 })])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      await deleteProductivityRecord(user, records[0].id!)

      const apps = await getDistinctApps(user)
      expect(apps).toHaveLength(0)
    })

    test('returns empty array when no records exist', async () => {
      const user = getTestUser()
      const apps = await getDistinctApps(user)
      expect(apps).toHaveLength(0)
    })

    test('keeps only a category and its subcategories when given its path', async () => {
      const user = getTestUser()
      const at = (minute: number) => ({
        end_time: new Date(Date.UTC(2024, 0, 15, 10, minute, 30)),
        start_time: new Date(Date.UTC(2024, 0, 15, 10, minute)),
      })
      await insertProductivity(user, [
        makeRecord({ activity: 'docs', resolved_category: ['Work'], ...at(0) }),
        makeRecord({ activity: 'vscode', resolved_category: ['Work', 'Programming'], ...at(1) }),
        makeRecord({ activity: 'emacs', resolved_category: ['Work', 'Programming', 'Editors'], ...at(2) }),
        makeRecord({ activity: 'workbench', resolved_category: ['Workshop'], ...at(3) }),
        makeRecord({ activity: 'steam', resolved_category: ['Media', 'Work'], ...at(4) }),
        makeRecord({ activity: 'unknown', ...at(5) }),
      ])

      const work = await getDistinctApps(user, ['Work'])
      const programming = await getDistinctApps(user, ['Work', 'Programming'])

      expect(work.map((a) => a.activity).sort()).toEqual(['docs', 'emacs', 'vscode'])
      expect(programming.map((a) => a.activity).sort()).toEqual(['emacs', 'vscode'])
      expect(await getDistinctApps(user, ['Nothing'])).toEqual([])
    })
  })

  describe('getUncategorizedAppTitles', () => {
    const start = new Date('2024-01-15T00:00:00Z')
    const end = new Date('2024-01-15T23:59:59Z')

    test('groups uncategorized records per app and title', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'firefox',
          duration_sec: 300,
          end_time: new Date('2024-01-15T10:05:00Z'),
          start_time: new Date('2024-01-15T10:00:00Z'),
          title: 'Inbox',
        }),
        makeRecord({
          activity: 'firefox',
          duration_sec: 200,
          end_time: new Date('2024-01-15T11:05:00Z'),
          start_time: new Date('2024-01-15T11:00:00Z'),
          title: 'Inbox',
        }),
        makeRecord({
          activity: 'firefox',
          duration_sec: 100,
          end_time: new Date('2024-01-15T12:05:00Z'),
          start_time: new Date('2024-01-15T12:00:00Z'),
          title: 'News',
        }),
      ])

      const rows = await getUncategorizedAppTitles(user, start, end)
      const sorted = [...rows].sort((a, b) => (a.title ?? '').localeCompare(b.title ?? ''))
      expect(sorted).toEqual([
        {
          activity: 'firefox',
          last_seen: new Date('2024-01-15T11:00:00Z'),
          record_count: 2,
          title: 'Inbox',
          total_duration_sec: 500,
        },
        {
          activity: 'firefox',
          last_seen: new Date('2024-01-15T12:00:00Z'),
          record_count: 1,
          title: 'News',
          total_duration_sec: 100,
        },
      ])
    })

    test('leaves out categorized, soft-deleted and out-of-window records', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({ activity: 'vscode', resolved_category: ['Work'], title: 'main.ts' }),
        makeRecord({ activity: 'deleted-app', title: 'gone' }),
        makeRecord({
          activity: 'old-app',
          end_time: new Date('2024-01-10T10:05:00Z'),
          start_time: new Date('2024-01-10T10:00:00Z'),
          title: 'old',
        }),
        makeRecord({ activity: 'kept-app', title: 'kept' }),
      ])
      const all = await getProductivity(user, start, end)
      await deleteProductivityRecord(user, all.find((r) => r.activity === 'deleted-app')!.id!)

      const rows = await getUncategorizedAppTitles(user, start, end)
      expect(rows.map((r) => r.activity)).toEqual(['kept-app'])
    })

    test('lists the sites of browser time by their parts', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'firefox',
          browser_segments: [{ duration_sec: 100, hostname: 'news.example', offset_sec: 0 }],
          title: 'Window',
        }),
      ])
      await withUserTransaction(user, async (tx) =>
        syncProductivitySegments(
          tx,
          (await getAllProductivityForCategorization(user)).map((r) => r.id),
          categoryResolver(user, []),
        ),
      )

      const rows = await getUncategorizedAppTitles(user, start, end)
      expect(rows.map((r) => [r.activity, r.title, r.total_duration_sec, r.is_site]).sort()).toEqual([
        ['firefox', 'Window', 200, undefined],
        ['firefox', 'news.example', 100, true],
      ])
      expect(rows.find((r) => r.title === 'Window')).not.toHaveProperty('is_site')
      const apps = await getDistinctApps(user)
      expect(apps.map((r) => [r.title, r.total_duration_sec, r.is_site]).sort()).toEqual([
        ['Window', 200, undefined],
        ['news.example', 100, true],
      ])
      expect(apps.find((r) => r.title === 'Window')).not.toHaveProperty('is_site')
    })

    test('returns a record without a title with title undefined', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'terminal' })])

      const rows = await getUncategorizedAppTitles(user, start, end)
      expect(rows).toHaveLength(1)
      expect(rows[0].activity).toBe('terminal')
      expect(rows[0].title).toBeUndefined()
    })
  })

  describe('getProductivityBucketed', () => {
    test('buckets records by hour with category breakdown', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'vscode',
          duration_sec: 1800,
          end_time: new Date('2024-01-15T10:30:00Z'),
          resolved_category: ['Work', 'Programming'],
          start_time: new Date('2024-01-15T10:00:00Z'),
        }),
        makeRecord({
          activity: 'slack',
          duration_sec: 600,
          end_time: new Date('2024-01-15T10:40:00Z'),
          resolved_category: ['Work', 'Communication'],
          start_time: new Date('2024-01-15T10:30:00Z'),
        }),
        makeRecord({
          activity: 'netflix',
          duration_sec: 3600,
          end_time: new Date('2024-01-15T12:00:00Z'),
          resolved_category: ['Media', 'TV'],
          start_time: new Date('2024-01-15T11:00:00Z'),
        }),
      ])

      const rows = await getProductivityBucketed(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-16T00:00:00Z'),
        '1 hours',
        'UTC',
      )

      // Should have rows for 10:00 bucket (2 categories) and 11:00 bucket (1 category)
      expect(rows.length).toBeGreaterThanOrEqual(3)

      const hour10 = rows.filter((r) => r.bucket_start.getUTCHours() === 10)
      expect(hour10).toHaveLength(2)
      const totalSec10 = hour10.reduce((s, r) => s + r.total_sec, 0)
      expect(totalSec10).toBe(2400) // 1800 + 600

      const hour11 = rows.filter((r) => r.bucket_start.getUTCHours() === 11)
      expect(hour11).toHaveLength(1)
      expect(hour11[0].total_sec).toBe(3600)
      expect(hour11[0].resolved_category).toEqual(['Media', 'TV'])
    })

    test('returns empty array when no records', async () => {
      const user = getTestUser()
      const rows = await getProductivityBucketed(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-16T00:00:00Z'),
        '1 hours',
        'UTC',
      )
      expect(rows).toHaveLength(0)
    })

    test('handles uncategorized records (null resolved_category)', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'plasmashell',
          duration_sec: 600,
          end_time: new Date('2024-01-15T10:10:00Z'),
          start_time: new Date('2024-01-15T10:00:00Z'),
        }),
      ])

      const rows = await getProductivityBucketed(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-16T00:00:00Z'),
        '1 hours',
        'UTC',
      )

      expect(rows).toHaveLength(1)
      expect(rows[0].resolved_category).toBeNull()
      expect(rows[0].total_sec).toBe(600)
    })

    test('excludes soft-deleted records', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        makeRecord({
          activity: 'vscode',
          duration_sec: 300,
          end_time: new Date('2024-01-15T10:05:00Z'),
          start_time: new Date('2024-01-15T10:00:00Z'),
        }),
      ])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      await deleteProductivityRecord(user, records[0].id!)

      const rows = await getProductivityBucketed(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-16T00:00:00Z'),
        '1 hours',
        'UTC',
      )
      expect(rows).toHaveLength(0)
    })
  })

  describe('supersedeClippedProductivity', () => {
    const t = (second: number) => new Date(Date.UTC(2024, 0, 15, 10, 0, second))
    const piece = (start: number, end: number, partial: Partial<ProductivityRecord> = {}) =>
      makeRecord({
        activity: 'vscode',
        device_name: 'laptop',
        duration_sec: end - start,
        end_time: t(end),
        start_time: t(start),
        title: 'main.ts',
        ...partial,
      })
    const upload = { activity: 'vscode', end: t(100), start: t(0), title: 'main.ts' }
    const live = () => getProductivity(getTestUser(), t(-3600), t(3600))

    test('soft-deletes a later piece inside the event and keeps every other row', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        piece(0, 30),
        piece(30, 60),
        piece(60, 101),
        piece(40, 50, { title: 'other.ts' }),
        piece(41, 50, { activity: 'firefox' }),
        piece(42, 50, { device_name: 'desktop' }),
        piece(43, 50, { source: 'rescuetime' }),
        piece(70, 102),
        piece(100, 101),
      ])
      expect(await supersedeClippedProductivity(user, 'laptop', [upload])).toBe(2)
      expect((await live()).map((r) => r.start_time.toISOString())).toEqual(
        [0, 40, 41, 42, 43, 70, 100].map((second) => t(second).toISOString()),
      )
    })

    test('matches a missing title against a stored null', async () => {
      const user = getTestUser()
      await insertProductivity(user, [piece(30, 60, { title: undefined }), piece(31, 60)])
      expect(await supersedeClippedProductivity(user, 'laptop', [{ ...upload, title: undefined }])).toBe(1)
      expect((await live()).map((r) => r.title)).toEqual(['main.ts'])
    })

    test('ignores the title for an event with tab details, never the app', async () => {
      const user = getTestUser()
      await insertProductivity(user, [
        piece(30, 60, { title: 'https://example.com/raw' }),
        piece(31, 60, { activity: 'firefox' }),
      ])
      expect(
        await supersedeClippedProductivity(user, 'laptop', [
          { ...upload, has_tab_details: false, title: undefined },
        ]),
      ).toBe(0)
      expect(
        await supersedeClippedProductivity(user, 'laptop', [
          { ...upload, has_tab_details: true, title: undefined },
        ]),
      ).toBe(1)
      expect((await live()).map((r) => r.activity)).toEqual(['firefox'])
    })

    test('does not count an already deleted row, and does nothing for no events', async () => {
      const user = getTestUser()
      await insertProductivity(user, [piece(30, 60)])
      const [row] = await live()
      await deleteProductivityRecord(user, row.id!)
      expect(await supersedeClippedProductivity(user, 'laptop', [upload])).toBe(0)
      expect(await supersedeClippedProductivity(user, 'laptop', [])).toBe(0)
    })
  })

  describe('deleteProductivityRecord', () => {
    test('soft-deletes a record', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'vscode' })])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      const deleted = await deleteProductivityRecord(user, records[0].id!)
      expect(deleted).toBe(true)

      const after = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(after).toHaveLength(0)
    })

    test('returns false for non-existent id', async () => {
      const user = getTestUser()
      const result = await deleteProductivityRecord(user, '00000000-0000-0000-0000-000000000000')
      expect(result).toBe(false)
    })
  })

  describe('restoreProductivityRecord', () => {
    test('restores a soft-deleted record', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'vscode' })])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      await deleteProductivityRecord(user, records[0].id!)
      const restored = await restoreProductivityRecord(user, records[0].id!)
      expect(restored).toBe(true)

      const after = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      expect(after).toHaveLength(1)
    })

    test('returns false for non-deleted record', async () => {
      const user = getTestUser()
      await insertProductivity(user, [makeRecord({ activity: 'vscode' })])

      const records = await getProductivity(
        user,
        new Date('2024-01-15T00:00:00Z'),
        new Date('2024-01-15T23:59:59Z'),
      )
      const result = await restoreProductivityRecord(user, records[0].id!)
      expect(result).toBe(false)
    })
  })
})
