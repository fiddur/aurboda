import type { AddReactionRunBody } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { query } from '../db/connection.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { addTestRun, deleteTestRunById, restoreTestRunById, testRunDeps } from './test-runs.ts'

const CONTAINER_TIMEOUT = 120_000
const ID = '11111111-1111-4111-8111-111111111111'
const STARTED = '2026-12-15T10:00:00.000Z'

const body: AddReactionRunBody = {
  device: { refresh_hz: 60, user_agent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0' },
  finished_at: '2026-12-15T10:03:01.000Z',
  id: ID,
  input: 'keyboard',
  protocol: 'reaction-v1',
  started_at: STARTED,
  trials: [
    { at_ms: 2000, kind: 'response', reaction_ms: 280, wait_ms: 2000 },
    { at_ms: 4000, kind: 'false_start', reaction_ms: null, wait_ms: 800 },
    { at_ms: 8000, kind: 'response', reaction_ms: 620, wait_ms: 3000 },
  ],
}

const deps = { ...testRunDeps, now: () => new Date('2026-12-15T10:05:00Z') }

const points = async (user: string) =>
  (
    await query<{ metric: string; source: string; time: Date; value: number }>(
      user,
      'SELECT metric, source, time, value FROM time_series WHERE deleted_at IS NULL ORDER BY metric',
    )
  ).rows

describe('test runs against the database (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('a run writes its points, which delete takes away and restore writes again', async () => {
    const user = getTestUser()
    const added = await addTestRun(deps, user, body)
    expect(added).toMatchObject({ ok: true, value: { metric_errors: [] } })

    const time = new Date(STARTED)
    const expected = [
      { metric: 'reaction_time_false_starts_keyboard', source: 'aurboda_tests', time, value: 1 },
      { metric: 'reaction_time_lapses_keyboard', source: 'aurboda_tests', time, value: 1 },
      { metric: 'reaction_time_median_ms_keyboard', source: 'aurboda_tests', time, value: 450 },
    ]
    expect(await points(user)).toEqual(expected)
    const adopted = await query<{ name: string; unit: string }>(
      user,
      `SELECT name, unit FROM custom_metrics WHERE name LIKE 'reaction_time_%' ORDER BY name`,
    )
    expect(adopted.rows).toEqual([
      { name: 'reaction_time_false_starts_keyboard', unit: 'count' },
      { name: 'reaction_time_lapses_keyboard', unit: 'count' },
      { name: 'reaction_time_median_ms_keyboard', unit: 'ms' },
    ])

    expect(await addTestRun(deps, user, body)).toMatchObject({ ok: true })
    expect(await points(user)).toEqual(expected)

    expect((await deleteTestRunById(deps, user, ID))?.deleted_at).not.toBeNull()
    expect(await points(user)).toEqual([])

    expect(await restoreTestRunById(deps, user, ID)).toMatchObject({ ok: true, value: { deleted_at: null } })
    expect(await points(user)).toEqual(expected)
  })
})
