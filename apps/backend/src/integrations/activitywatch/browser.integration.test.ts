import type { ActivityWatchEvent } from '@aurboda/api-spec'

import { afterAll, beforeAll, expect, test } from 'vitest'

import { getProductivity, getProductivityById } from '../../db/index.ts'
import { getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { processActivityWatchEvents } from './sync.ts'

beforeAll(startTestDb, 120_000)
afterAll(stopTestDb)

const browserSegments = [{ offset_sec: 180, duration_sec: 420, hostname: 'git.example', path: '/repo' }]

test('enriches a legacy foreground event in place and preserves context on a plain heartbeat', async () => {
  const user = getTestUser()
  const start = new Date('2026-01-02T12:00:00Z')
  const end = new Date('2026-01-02T13:00:00Z')
  const plain = { app: 'Browser', duration: 600, timestamp: start.toISOString(), title: 'Browser' }
  const enriched = { ...plain, browser_segments: browserSegments, title: 'Repository' }
  const push = (events: ActivityWatchEvent[]) => processActivityWatchEvents(user, events, 'desktop')

  await push([plain])
  const [original] = await getProductivity(user, start, end)
  expect((await push([plain, enriched])).records_stored).toBe(1)
  expect((await push([enriched])).records_stored).toBe(0)
  expect((await push([plain])).records_stored).toBe(0)
  expect(await getProductivityById(user, original.id!)).toMatchObject({
    browser_segments: browserSegments,
    duration_sec: 600,
    title: 'Repository',
  })

  expect((await push([{ ...plain, duration: 660 }])).records_stored).toBe(1)
  expect(await getProductivity(user, start, end)).toMatchObject([
    { id: original.id, duration_sec: 660, title: 'Repository', browser_segments: browserSegments },
  ])
})

test('an explicit redaction clears stored details and survives stale or longer browser replays', async () => {
  const user = getTestUser()
  const start = new Date('2026-01-03T12:00:00Z')
  const end = new Date('2026-01-03T13:00:00Z')
  const plain = { app: 'Browser', duration: 600, timestamp: start.toISOString(), title: 'Repository' }
  const enriched = { ...plain, browser_segments: browserSegments }
  const redacted = { ...plain, duration: 540, browser_segments: [] }
  const push = (events: ActivityWatchEvent[]) => processActivityWatchEvents(user, events, 'desktop')

  await push([enriched])
  const [original] = await getProductivity(user, start, end)
  expect((await push([redacted])).records_stored).toBe(1)
  expect((await push([plain])).records_stored).toBe(0)
  expect((await push([enriched])).records_stored).toBe(0)
  expect((await push([redacted])).records_stored).toBe(0)
  expect(await getProductivity(user, start, end)).toMatchObject([
    { id: original.id, browser_segments: [], duration_sec: 600, title: undefined },
  ])

  expect((await push([{ ...enriched, duration: 660 }])).records_stored).toBe(1)
  expect(await getProductivity(user, start, end)).toMatchObject([
    { id: original.id, browser_segments: [], duration_sec: 660, title: undefined },
  ])
})

test('redaction wins over enrichment in either order within the same batch', async () => {
  const user = getTestUser()
  const start = new Date('2026-01-04T12:00:00Z')
  const end = new Date('2026-01-04T13:00:00Z')
  const window = { duration: 600, timestamp: start.toISOString(), title: 'Repository' }
  const older = { ...window, duration: 540, browser_segments: [] }
  const newer = { ...window, browser_segments: browserSegments }

  const events = [
    { ...older, app: 'First' },
    { ...newer, app: 'First' },
    { ...newer, app: 'Last' },
    { ...older, app: 'Last' },
  ]
  expect((await processActivityWatchEvents(user, events, 'desktop')).records_stored).toBe(2)
  expect(await getProductivity(user, start, end)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        activity: 'First',
        browser_segments: [],
        duration_sec: 600,
        title: undefined,
      }),
      expect.objectContaining({
        activity: 'Last',
        browser_segments: [],
        duration_sec: 600,
        title: undefined,
      }),
    ]),
  )
})

test('an event with tab details supersedes clipped pieces stored with the raw title', async () => {
  const user = getTestUser()
  const start = new Date('2026-01-05T12:00:00Z')
  const end = new Date('2026-01-05T13:00:00Z')
  const at = (minute: number) => new Date(+start + minute * 60_000).toISOString()
  const raw = 'https://git.example/repo?token=secret'
  const pieces = [
    { app: 'Browser', duration: 120, timestamp: at(2), title: raw },
    { app: 'Browser', duration: 180, timestamp: at(5), title: raw },
  ]
  await processActivityWatchEvents(user, pieces, 'desktop')
  expect(await getProductivity(user, start, end)).toHaveLength(2)

  const whole = {
    app: 'Browser',
    browser_segments: browserSegments,
    duration: 600,
    timestamp: at(0),
    title: '',
  }
  await processActivityWatchEvents(user, [whole], 'desktop')
  expect(await getProductivity(user, start, end)).toMatchObject([
    { browser_segments: browserSegments, duration_sec: 600, start_time: new Date(at(0)) },
  ])
})
