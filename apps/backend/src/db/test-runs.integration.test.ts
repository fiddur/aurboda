import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query } from './connection.ts'
import {
  deleteTestRunPoints,
  findLiveTestRunAt,
  getTestRun,
  insertTestRun,
  listTestRuns,
  purgeDeletedTestRuns,
  setTestRunDeleted,
  type TestRunInsert,
} from './test-runs.ts'
import { insertTimeSeries } from './time-series.ts'

const CONTAINER_TIMEOUT = 120_000
const ID = '11111111-1111-4111-8111-111111111111'
const MISSING = '99999999-9999-4999-8999-999999999999'

const run = (started: string, overrides: Partial<TestRunInsert> = {}): TestRunInsert => ({
  finished_at: new Date(new Date(started).getTime() + 181_000),
  input: 'keyboard',
  protocol: 'reaction-v1',
  started_at: new Date(started),
  summary: { false_starts: 0, lapses: 1, median_ms: 300 },
  trials: [{ at_ms: 2000, kind: 'response', reaction_ms: 300, wait_ms: 1500 }],
  ...overrides,
})

const listOptions = { deleted: false, includeTrials: false, limit: 50 }

describe('test runs (integration)', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('insertTestRun stores a run with the id given', async () => {
    const user = getTestUser()
    const { created, record } = await insertTestRun(user, run('2026-12-15T10:00:00Z', { id: ID }))
    expect(created).toBe(true)
    expect(record).toMatchObject({
      deleted_at: null,
      id: ID,
      input: 'keyboard',
      protocol: 'reaction-v1',
      started_at: new Date('2026-12-15T10:00:00Z'),
      summary: { false_starts: 0, lapses: 1, median_ms: 300 },
      trials: [{ at_ms: 2000, kind: 'response', reaction_ms: 300, wait_ms: 1500 }],
    })
    expect(record.created_at).toBeInstanceOf(Date)
    expect(await getTestRun(user, ID)).toEqual(record)
  })

  test('insertTestRun makes up an id when none is given', async () => {
    const { created, record } = await insertTestRun(getTestUser(), run('2026-12-15T10:00:00Z'))
    expect(created).toBe(true)
    expect(record.id).toMatch(/^[0-9a-f-]{36}$/)
  })

  test('insertTestRun with a stored id answers the stored run, deleted or not', async () => {
    const user = getTestUser()
    const first = (await insertTestRun(user, run('2026-12-15T10:00:00Z', { id: ID }))).record
    const again = await insertTestRun(user, run('2026-12-16T10:00:00Z', { id: ID, input: 'touch' }))
    expect(again).toEqual({ created: false, record: first })
    await setTestRunDeleted(user, ID, true)
    const deleted = await insertTestRun(user, run('2026-12-16T10:00:00Z', { id: ID }))
    expect(deleted.created).toBe(false)
    expect(deleted.record.deleted_at).toBeInstanceOf(Date)
  })

  test('getTestRun answers null for a missing id', async () => {
    expect(await getTestRun(getTestUser(), MISSING)).toBeNull()
  })

  test('findLiveTestRunAt finds a live run of that protocol and one of the inputs at exactly that start', async () => {
    const user = getTestUser()
    const time = new Date('2026-12-01T10:00:00Z')
    await insertTestRun(user, run('2026-12-01T10:00:00Z', { id: ID }))
    expect(await findLiveTestRunAt(user, 'reaction-v1', ['keyboard'], time)).toBe(ID)
    expect(await findLiveTestRunAt(user, 'reaction-v1', ['touch', 'keyboard'], time)).toBe(ID)
    expect(await findLiveTestRunAt(user, 'reaction-v1', ['touch'], time)).toBeNull()
    expect(await findLiveTestRunAt(user, 'reaction-v1', [], time)).toBeNull()
    expect(await findLiveTestRunAt(user, 'span-v1', ['keyboard'], time)).toBeNull()
    expect(
      await findLiveTestRunAt(user, 'reaction-v1', ['keyboard'], new Date('2026-12-01T10:00:00.001Z')),
    ).toBeNull()
    await setTestRunDeleted(user, ID, true)
    expect(await findLiveTestRunAt(user, 'reaction-v1', ['keyboard'], time)).toBeNull()
  })

  test('listTestRuns lists newest first, filtered, with trials only when asked', async () => {
    const user = getTestUser()
    await insertTestRun(user, run('2026-12-01T10:00:00Z'))
    await insertTestRun(user, run('2026-12-03T10:00:00Z'))
    await insertTestRun(user, run('2026-12-02T10:00:00Z', { protocol: 'other' }))

    const all = await listTestRuns(user, listOptions)
    expect(all.map((r) => r.started_at.toISOString())).toEqual([
      '2026-12-03T10:00:00.000Z',
      '2026-12-02T10:00:00.000Z',
      '2026-12-01T10:00:00.000Z',
    ])
    expect(all.every((r) => r.trials === null)).toBe(true)

    expect(
      (await listTestRuns(user, { ...listOptions, protocol: 'reaction-v1' })).map((r) => r.protocol),
    ).toEqual(['reaction-v1', 'reaction-v1'])
    expect(
      (
        await listTestRuns(user, {
          ...listOptions,
          from: new Date('2026-12-02T10:00:00Z'),
          to: new Date('2026-12-03T10:00:00Z'),
        })
      ).map((r) => r.protocol),
    ).toEqual(['other'])
    expect(await listTestRuns(user, { ...listOptions, limit: 1 })).toHaveLength(1)
    expect((await listTestRuns(user, { ...listOptions, includeTrials: true }))[0]!.trials).toHaveLength(1)
  })

  test('listTestRuns lists either live or deleted runs', async () => {
    const user = getTestUser()
    await insertTestRun(user, run('2026-12-01T10:00:00Z', { id: ID }))
    await insertTestRun(user, run('2026-12-02T10:00:00Z'))
    await setTestRunDeleted(user, ID, true)
    expect((await listTestRuns(user, listOptions)).map((r) => r.id)).not.toContain(ID)
    expect((await listTestRuns(user, { ...listOptions, deleted: true })).map((r) => r.id)).toEqual([ID])
  })

  test('setTestRunDeleted deletes a live run and restores a deleted one, once each', async () => {
    const user = getTestUser()
    await insertTestRun(user, run('2026-12-01T10:00:00Z', { id: ID }))
    expect(await setTestRunDeleted(user, ID, false)).toBe(false)
    expect(await setTestRunDeleted(user, ID, true)).toBe(true)
    expect(await setTestRunDeleted(user, ID, true)).toBe(false)
    expect((await getTestRun(user, ID))!.deleted_at).toBeInstanceOf(Date)
    expect(await setTestRunDeleted(user, ID, false)).toBe(true)
    expect((await getTestRun(user, ID))!.deleted_at).toBeNull()
    expect(await setTestRunDeleted(user, MISSING, true)).toBe(false)
  })

  test('deleteTestRunPoints removes only the test points at those metrics and times', async () => {
    const user = getTestUser()
    const time = new Date('2026-12-01T10:00:00Z')
    const later = new Date('2026-12-02T10:00:00Z')
    await insertTimeSeries(user, [
      { metric: 'reaction_time_lapses_keyboard', source: 'aurboda_tests', time, unit: 'count', value: 1 },
      { metric: 'reaction_time_median_ms_keyboard', source: 'aurboda_tests', time, unit: 'ms', value: 300 },
      { metric: 'reaction_time_lapses_keyboard', source: 'aurboda', time, unit: 'count', value: 5 },
      {
        metric: 'reaction_time_lapses_keyboard',
        source: 'aurboda_tests',
        time: later,
        unit: 'count',
        value: 2,
      },
    ])
    expect(await deleteTestRunPoints(user, [{ metric: 'reaction_time_lapses_keyboard', time }])).toBe(1)
    expect(await deleteTestRunPoints(user, [])).toBe(0)
    const left = await query<{ metric: string; source: string; value: number }>(
      user,
      'SELECT metric, source, value FROM time_series ORDER BY metric, source, time',
    )
    expect(left.rows).toEqual([
      { metric: 'reaction_time_lapses_keyboard', source: 'aurboda', value: 5 },
      { metric: 'reaction_time_lapses_keyboard', source: 'aurboda_tests', value: 2 },
      { metric: 'reaction_time_median_ms_keyboard', source: 'aurboda_tests', value: 300 },
    ])
  })

  test('purgeDeletedTestRuns removes only runs deleted before the cutoff', async () => {
    const user = getTestUser()
    await insertTestRun(user, run('2026-12-01T10:00:00Z', { id: ID }))
    const other = (await insertTestRun(user, run('2026-12-02T10:00:00Z'))).record
    const live = (await insertTestRun(user, run('2026-12-03T10:00:00Z'))).record
    await setTestRunDeleted(user, ID, true)
    await setTestRunDeleted(user, other.id, true)
    await query(user, `UPDATE test_runs SET deleted_at = NOW() - INTERVAL '31 days' WHERE id = $1`, [ID])
    expect(await purgeDeletedTestRuns(user, new Date(Date.now() - 30 * 86_400_000))).toBe(1)
    expect(await getTestRun(user, ID)).toBeNull()
    expect(await getTestRun(user, other.id)).not.toBeNull()
    expect(await getTestRun(user, live.id)).not.toBeNull()
  })
})
