import type { BrowserSegment } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'

import { query } from '../../db/connection.ts'
import {
  deleteProductivityRecord,
  getProductivityBucketed,
  getUncategorizedAppTitles,
  insertProductivity,
  insertScreentimeCategory,
  updateScreentimeCategory,
} from '../../db/index.ts'
import { queryProductivity } from '../../services/queries/productivity.ts'
import { getTopApps } from '../../services/queries/top-apps.ts'
import { recategorizeAll } from '../../services/screentime-categories.ts'
import { userRegex } from '../../services/user-regex.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { failingUserRegex } from '../../test/in-process-user-regex.ts'
import { processActivityWatchEvents } from './sync.ts'

beforeAll(startTestDb, 120_000)
afterAll(stopTestDb)
beforeEach(cleanTestDb)

const from = new Date('2026-01-05T12:00:00Z')
const to = new Date('2026-01-05T14:00:00Z')

const upload = (user: string, duration: number, browser_segments?: BrowserSegment[]) =>
  processActivityWatchEvents(
    user,
    [{ app: 'Browser', browser_segments, duration, timestamp: from.toISOString(), title: 'Window' }],
    'desktop',
  )

const buckets = async (user: string) =>
  (await getProductivityBucketed(user, from, to, '1 day'))
    .map((record) => [record.resolved_category, record.total_sec])
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))

const parts = async (user: string) =>
  (
    await query(
      user,
      'SELECT duration_sec, context, resolved_category FROM productivity_segments ORDER BY start_time',
    )
  ).rows.map((row) => [row.duration_sec, row.context, row.resolved_category])

const segments: BrowserSegment[] = [
  { duration_sec: 600, hostname: 'git.example', offset_sec: 0, path: '/repo' },
  { duration_sec: 600, hostname: 'news.example', offset_sec: 600 },
]

test('category views and Top Apps use the site intervals from one foreground event', async () => {
  const user = getTestUser()
  await insertScreentimeCategory(user, {
    name: ['Code'],
    rule_regex: 'git\\.example/repo',
    rule_type: 'regex',
  })
  await insertScreentimeCategory(user, {
    exclude_from_screentime: true,
    name: ['Video'],
    rule_regex: 'tv\\.example',
    rule_type: 'regex',
  })
  const start = new Date('2026-01-05T12:00:00Z')
  const end = new Date('2026-01-05T13:00:00Z')
  await processActivityWatchEvents(
    user,
    [
      {
        app: 'Browser',
        browser_segments: [
          { duration_sec: 900, hostname: 'git.example', offset_sec: 0, path: '/repo' },
          { duration_sec: 900, hostname: 'tv.example', offset_sec: 900 },
          { duration_sec: 1800, hostname: 'git.example', offset_sec: 1800, path: '/repo' },
        ],
        duration: 3600,
        timestamp: start.toISOString(),
      },
    ],
    'desktop',
  )

  expect(
    (await getProductivityBucketed(user, start, end, '1 hour'))
      .map((record) => [record.resolved_category, record.total_sec])
      .sort(),
  ).toEqual([
    [['Code'], 2700],
    [['Video'], 900],
  ])
  const productivity = await queryProductivity(user, start, end, undefined, 'category')
  expect(
    productivity.data.map(({ duration_sec, resolved_category }) => [resolved_category, duration_sec]),
  ).toEqual([
    [['Code'], 900],
    [['Code'], 1800],
  ])
  const spans = await query(
    user,
    "SELECT extract(epoch FROM (end_time-start_time))::int AS duration FROM activities WHERE source='activitywatch' AND deleted_at IS NULL ORDER BY start_time",
  )
  expect(spans.rows.map((record) => record.duration)).toEqual([900, 1800])
  expect(await getTopApps(user, { start, end }, 5)).toEqual({
    distinct_apps: 1,
    items: [{ hours: 0.8, name: 'Browser' }],
    total_hours: 0.8,
  })
})

test('a rule that times out does not take the category off stored browser time; an invalid one does', async () => {
  const user = getTestUser()
  await insertScreentimeCategory(user, { name: ['Code'], rule_regex: 'git\\.example', rule_type: 'regex' })
  await insertScreentimeCategory(user, { name: ['Web'], rule_regex: 'Browser', rule_type: 'regex' })
  await upload(user, 1200, segments)
  const categorized = [
    [600, 'git.example', ['Code']],
    [600, 'news.example', ['Web']],
  ]
  expect(await parts(user)).toEqual(categorized)

  const matchRecords = vi.spyOn(userRegex, 'matchRecords')
  const failWith = (failure: 'invalid' | 'timeout') =>
    matchRecords.mockImplementation(
      failingUserRegex({ Browser: failure, 'git\\.example': failure }).matchRecords,
    )
  try {
    failWith('timeout')
    await recategorizeAll(user)
    expect(await parts(user)).toEqual(categorized)
    await upload(user, 1800, segments)
    expect(await parts(user)).toEqual([...categorized, [600, null, null]])
    expect((await query(user, 'SELECT resolved_category FROM productivity')).rows).toEqual([
      { resolved_category: ['Web'] },
    ])

    failWith('invalid')
    await recategorizeAll(user)
    expect(await parts(user)).toEqual([
      [600, 'git.example', null],
      [600, 'news.example', null],
      [600, null, null],
    ])
  } finally {
    matchRecords.mockRestore()
  }
})

test('a plain heartbeat that lengthens a record with segments lengthens its uncovered part', async () => {
  const user = getTestUser()
  await insertScreentimeCategory(user, { name: ['Code'], rule_regex: 'git\\.example', rule_type: 'regex' })
  await upload(user, 1200, segments)
  expect(await parts(user)).toEqual([
    [600, 'git.example', ['Code']],
    [600, 'news.example', null],
  ])

  await upload(user, 1800)

  expect(await parts(user)).toEqual([
    [600, 'git.example', ['Code']],
    [600, 'news.example', null],
    [600, null, null],
  ])
  expect(await buckets(user)).toEqual([
    [['Code'], 600],
    [null, 1200],
  ])
})

test('an upload that clears the segments removes the parts, and the record counts as a whole', async () => {
  const user = getTestUser()
  await insertScreentimeCategory(user, { name: ['Code'], rule_regex: 'git\\.example', rule_type: 'regex' })
  await upload(user, 1200, segments)

  await upload(user, 1200, [])

  expect(await parts(user)).toEqual([])
  expect(await buckets(user)).toEqual([[null, 1200]])
})

test('recategorization updates the parts, and reports nothing when nothing changed', async () => {
  const user = getTestUser()
  const code = await insertScreentimeCategory(user, {
    name: ['Code'],
    rule_regex: 'git\\.example',
    rule_type: 'regex',
  })
  await upload(user, 1200, segments)

  await updateScreentimeCategory(user, code.id, { rule_regex: 'news\\.example' })
  expect((await recategorizeAll(user)).records_updated).toBe(1)
  expect(await buckets(user)).toEqual([
    [['Code'], 600],
    [null, 600],
  ])
  expect(await parts(user)).toEqual([
    [600, 'git.example', null],
    [600, 'news.example', ['Code']],
  ])

  expect((await recategorizeAll(user)).records_updated).toBe(0)
})

test('recategorization builds the parts of a record stored before they existed', async () => {
  const user = getTestUser()
  await insertScreentimeCategory(user, { name: ['Code'], rule_regex: 'git\\.example', rule_type: 'regex' })
  await insertProductivity(user, [
    {
      activity: 'Browser',
      browser_segments: segments,
      device_name: 'desktop',
      duration_sec: 1200,
      end_time: new Date(+from + 1_200_000),
      source: 'activitywatch',
      start_time: from,
      title: 'Window',
    },
  ])
  expect(await buckets(user)).toEqual([[null, 1200]])

  expect((await recategorizeAll(user)).records_updated).toBe(1)

  expect(await buckets(user)).toEqual([
    [['Code'], 600],
    [null, 600],
  ])
})

test('the uncategorized list shows a site under the browser until a rule matches it', async () => {
  const user = getTestUser()
  await upload(user, 1200, segments)
  const titles = async () =>
    (await getUncategorizedAppTitles(user, from, to)).map((row) => [row.activity, row.title]).sort()
  expect(await titles()).toEqual([
    ['Browser', 'git.example'],
    ['Browser', 'news.example'],
  ])

  await insertScreentimeCategory(user, { name: ['News'], rule_regex: 'news.example', rule_type: 'regex' })
  await recategorizeAll(user)

  expect(await titles()).toEqual([['Browser', 'git.example']])
})

test("a soft-deleted record's parts are not counted", async () => {
  const user = getTestUser()
  await upload(user, 1200, segments)
  const { id } = (await query(user, 'SELECT id FROM productivity')).rows[0]

  await deleteProductivityRecord(user, id)

  expect(await buckets(user)).toEqual([])
  expect((await getUncategorizedAppTitles(user, from, to)).length).toBe(0)
})
