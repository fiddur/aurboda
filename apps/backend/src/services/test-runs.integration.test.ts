import type { AddReactionRunBody, AddSpanRunBody } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { query } from '../db/connection.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { addTestRun, deleteTestRunById, restoreTestRunById, testRunDeps } from './test-runs.ts'

const CONTAINER_TIMEOUT = 120_000
const ID = '11111111-1111-4111-8111-111111111111'
const SPAN_ID = '22222222-2222-4222-8222-222222222222'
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

const spanBody: AddSpanRunBody = {
  device: { refresh_hz: 60, user_agent: 'Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0' },
  finished_at: '2026-12-15T10:01:00.000Z',
  id: SPAN_ID,
  input: 'mouse',
  protocol: 'span-v1',
  started_at: STARTED,
  trials: [
    { at_ms: 1500, length: 2, response: [0, 1], response_ms: 900, sequence: [0, 1] },
    { at_ms: 6000, length: 2, response: [3, 2], response_ms: 900, sequence: [2, 3] },
    { at_ms: 11000, length: 3, response: [4, 5, 6], response_ms: 900, sequence: [4, 5, 6] },
    { at_ms: 17000, length: 3, response: [8, 7, 0], response_ms: 900, sequence: [7, 8, 0] },
    { at_ms: 23000, length: 4, response: [1, 2, 4, 3], response_ms: 900, sequence: [1, 2, 3, 4] },
    { at_ms: 30000, length: 4, response: [5, 6, 8, 7], response_ms: 900, sequence: [5, 6, 7, 8] },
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

  test('a span run writes memory_span, which delete takes away and restore writes again', async () => {
    const user = getTestUser()
    expect(await addTestRun(deps, user, spanBody)).toMatchObject({
      ok: true,
      value: { metric_errors: [], test_run: { summary: { correct_tries: 2, span: 3, tries: 6 } } },
    })
    const expected = [{ metric: 'memory_span', source: 'aurboda_tests', time: new Date(STARTED), value: 3 }]
    expect(await points(user)).toEqual(expected)
    const adopted = await query<{ name: string; unit: string }>(
      user,
      `SELECT name, unit FROM custom_metrics WHERE name = 'memory_span'`,
    )
    expect(adopted.rows).toEqual([{ name: 'memory_span', unit: 'blocks' }])

    expect((await deleteTestRunById(deps, user, SPAN_ID))?.deleted_at).not.toBeNull()
    expect(await points(user)).toEqual([])

    expect(await restoreTestRunById(deps, user, SPAN_ID)).toMatchObject({ ok: true })
    expect(await points(user)).toEqual(expected)
  })

  test('a second run of the same test and input at the same start is refused', async () => {
    const user = getTestUser()
    expect(await addTestRun(deps, user, body)).toMatchObject({ ok: true })
    expect(await addTestRun(deps, user, { ...body, id: SPAN_ID })).toMatchObject({ ok: false, status: 409 })
    expect(await addTestRun(deps, user, body)).toMatchObject({ ok: true })
  })
})
