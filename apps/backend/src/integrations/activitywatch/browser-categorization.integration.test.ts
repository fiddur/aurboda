import { afterAll, beforeAll, expect, test } from 'vitest'

import { query } from '../../db/connection.ts'
import { getProductivityBucketed, insertScreentimeCategory } from '../../db/index.ts'
import { queryProductivity } from '../../services/queries/productivity.ts'
import { getTopApps } from '../../services/queries/top-apps.ts'
import { getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { processActivityWatchEvents } from './sync.ts'

beforeAll(startTestDb, 120_000)
afterAll(stopTestDb)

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
