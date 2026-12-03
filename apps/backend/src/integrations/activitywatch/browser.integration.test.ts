import { afterAll, beforeAll, expect, test } from 'vitest'

import { query } from '../../db/connection.ts'
import { getProductivity, getProductivityBucketed, insertScreentimeCategory } from '../../db/index.ts'
import { getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { processActivityWatchEvents } from './sync.ts'

beforeAll(startTestDb, 120_000)
afterAll(stopTestDb)

test('enriches a legacy event in place, preserves context on replay, and accounts for foreground time once', async () => {
  const user = getTestUser()
  for (const [name, host] of [
    ['Code', 'git.example'],
    ['Video', 'tv.example'],
  ]) {
    await insertScreentimeCategory(user, { name: [name], rule_regex: host, rule_type: 'regex' })
  }
  const start = new Date('2026-01-02T12:00:00Z')
  const end = new Date('2026-01-02T13:00:00Z')
  const plain = { app: 'Browser', duration: 600, timestamp: start.toISOString(), title: 'Browser' }
  const enriched = {
    ...plain,
    browser_segments: [
      { offset_sec: 0, duration_sec: 180, hostname: 'git.example', path: '/repo' },
      { offset_sec: 180, duration_sec: 90, hostname: 'tv.example', title: 'Video' },
      { offset_sec: 270, duration_sec: 330, hostname: 'git.example' },
    ],
  }
  const push = (events: (typeof plain | typeof enriched)[]) =>
    processActivityWatchEvents(user, events, 'desktop')
  await push([plain])
  const [original] = await getProductivity(user, start, end)
  expect((await push([plain, enriched])).records_stored).toBe(1)
  expect((await push([enriched])).records_stored).toBe(0)
  expect((await push([plain])).records_stored).toBe(0)
  expect(await getProductivity(user, start, end)).toMatchObject([
    { id: original.id, duration_sec: 600, browser_segments: enriched.browser_segments },
  ])
  expect(
    (await getProductivityBucketed(user, start, end, '1 hour'))
      .map((r) => [r.resolved_category, r.total_sec])
      .sort(),
  ).toEqual([
    [['Code'], 510],
    [['Video'], 90],
  ])
  const spans = await query(
    user,
    "SELECT extract(epoch FROM (end_time-start_time))::int AS duration FROM activities WHERE source='activitywatch' AND deleted_at IS NULL ORDER BY start_time",
  )
  expect(spans.rows.map((r) => r.duration)).toEqual([180, 90, 330])
  await push([{ ...plain, duration: 660 }])
  expect(await getProductivity(user, start, end)).toMatchObject([
    { id: original.id, duration_sec: 660, browser_segments: enriched.browser_segments },
  ])
  const privateOnly = { ...plain, duration: 660, title: '', browser_segments: [] }
  expect((await push([privateOnly])).records_stored).toBe(1)
  expect((await push([{ ...plain, duration: 660 }])).records_stored).toBe(0)
  expect(await getProductivity(user, start, end)).toMatchObject([
    { id: original.id, title: undefined, browser_segments: [] },
  ])
})
