import type { AddReactionRunBody, ReactionTrial } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import type { TestRunRecord } from '../db/index.ts'
import type { BulkMetricItem } from './mutations.ts'

import {
  addTestRun,
  deleteTestRunById,
  queryTestRuns,
  reactionRunProblem,
  restoreTestRunById,
  serializeTestRun,
  summarizeReactionTrials,
  type TestRunDeps,
  testRunMetricPoints,
} from './test-runs.ts'

const ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date('2026-12-15T10:10:00Z')
const STARTED = '2026-12-15T10:00:00.000Z'
const FINISHED = '2026-12-15T10:03:01.000Z'
const ANDROID_CHROME =
  'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'

const response = (reaction_ms: number, at_ms = 2000, wait_ms = 1500): ReactionTrial => ({
  at_ms,
  kind: 'response',
  reaction_ms,
  wait_ms,
})
const miss = (at_ms = 2000): ReactionTrial => ({ at_ms, kind: 'miss', reaction_ms: null, wait_ms: 1500 })
const falseStart = (at_ms = 2000): ReactionTrial => ({
  at_ms,
  kind: 'false_start',
  reaction_ms: null,
  wait_ms: 600,
})

const body = (overrides: Partial<AddReactionRunBody> = {}): AddReactionRunBody => ({
  device: { refresh_hz: 60, user_agent: ANDROID_CHROME },
  finished_at: FINISHED,
  id: ID,
  input: 'touch',
  protocol: 'reaction-v1',
  started_at: STARTED,
  trials: [response(300, 2000), falseStart(4000), response(520, 7000), miss(11000)],
  ...overrides,
})

const record = (overrides: Partial<TestRunRecord> = {}): TestRunRecord => ({
  created_at: NOW,
  deleted_at: null,
  finished_at: new Date(FINISHED),
  id: ID,
  input: 'keyboard',
  protocol: 'reaction-v1',
  started_at: new Date(STARTED),
  summary: {
    device: { refresh_hz: 120, user_agent: ANDROID_CHROME },
    false_starts: 2,
    lapses: 1,
    median_ms: 287.5,
    misses: 0,
    responses: 40,
  },
  trials: [response(287.5)],
  ...overrides,
})

const fakeDeps = (rows: TestRunRecord[] = []) => {
  const store = new Map(rows.map((row) => [row.id, row]))
  const written: BulkMetricItem[][] = []
  const deleted: { metric: string; time: Date }[][] = []
  let inserts = 0
  const deps: TestRunDeps = {
    deletePoints: async (_user, points) => {
      deleted.push(points)
      return points.length
    },
    get: async (_user, id) => store.get(id) ?? null,
    insert: async (_user, input) => {
      const existing = input.id ? store.get(input.id) : undefined
      if (existing) return { created: false, record: existing }
      inserts++
      const row = record({ ...input, id: input.id ?? ID, trials: input.trials })
      store.set(row.id, row)
      return { created: true, record: row }
    },
    list: async () => [...store.values()],
    now: () => NOW,
    setDeleted: async (_user, id, isDeleted) => {
      const row = store.get(id)
      if (!row || (row.deleted_at !== null) === isDeleted) return false
      store.set(id, { ...row, deleted_at: isDeleted ? NOW : null })
      return true
    },
    writePoints: async (_user, items) => {
      written.push(items)
      return { errors: [], inserted: items.length, success: true }
    },
  }
  return { deleted, deps, inserts: () => inserts, store, written }
}

describe('summarizeReactionTrials', () => {
  test('the median of an odd number of responses is the middle one', () => {
    expect(summarizeReactionTrials([response(300), response(250), response(400)]).median_ms).toBe(300)
  })

  test('the median of an even number is the mean of the middle two', () => {
    expect(
      summarizeReactionTrials([response(300), response(250), response(401), response(280)]).median_ms,
    ).toBe(290)
  })

  test('misses are lapses and stay out of the median', () => {
    expect(summarizeReactionTrials([response(300), miss(), miss()])).toEqual({
      false_starts: 0,
      lapses: 2,
      median_ms: 300,
      misses: 2,
      responses: 1,
    })
  })

  test('500 ms is not a lapse, 500.1 is', () => {
    expect(summarizeReactionTrials([response(500), response(500.1)]).lapses).toBe(1)
  })

  test('counts false starts', () => {
    expect(summarizeReactionTrials([falseStart(), falseStart(), response(300)]).false_starts).toBe(2)
  })

  test('no responses gives a null median', () => {
    expect(summarizeReactionTrials([miss(), falseStart()]).median_ms).toBeNull()
  })

  test('rounds the median to 0.1 ms', () => {
    expect(summarizeReactionTrials([response(300.04), response(300.11)]).median_ms).toBe(300.1)
  })
})

describe('reactionRunProblem', () => {
  test('a valid run has none', () => {
    expect(reactionRunProblem(body(), NOW)).toBeNull()
  })

  test.each<[string, Partial<AddReactionRunBody>, RegExp]>([
    ['finished before started', { finished_at: '2026-12-15T09:59:00.000Z' }, /after started_at/],
    ['too short', { finished_at: '2026-12-15T10:02:49.000Z' }, /between 170 seconds and 10 minutes/],
    ['too long', { finished_at: '2026-12-15T10:10:01.000Z' }, /between 170 seconds and 10 minutes/],
    [
      'in the future',
      { finished_at: '2026-12-15T10:18:00.000Z', started_at: '2026-12-15T10:15:00.000Z' },
      /in the future/,
    ],
    ['only false starts', { trials: [falseStart()] }, /at least one response or miss/],
    ['too many trials', { trials: Array.from({ length: 1001 }, () => response(300)) }, /at most 1000/],
    [
      'out of order',
      { trials: [response(300, 5000), response(300, 4000)] },
      /Trial 2: at_ms must not be less/,
    ],
    ['after the run', { trials: [response(300, 183_001)] }, /Trial 1: at_ms must be at most 183000/],
    ['response without a time', { trials: [{ ...response(300), reaction_ms: null }] }, /between 0 and 2000/],
    ['response too slow', { trials: [response(2000.1)] }, /between 0 and 2000/],
    ['miss with a time', { trials: [{ ...miss(), reaction_ms: 2100 }] }, /a miss must have reaction_ms null/],
    [
      'false start with a time',
      { trials: [response(300), { ...falseStart(), reaction_ms: 10 }] },
      /Trial 2: a false start must have reaction_ms null/,
    ],
    [
      'response wait too short',
      { trials: [response(300, 2000, 999)] },
      /wait_ms must be between 1000 and 4500/,
    ],
    [
      'response wait too long',
      { trials: [response(300, 2000, 4501)] },
      /wait_ms must be between 1000 and 4500/,
    ],
    [
      'false start wait too long',
      { trials: [response(300), { ...falseStart(), wait_ms: 4501 }] },
      /wait_ms must be between 0 and 4500/,
    ],
  ])('%s', (_name, overrides, message) => {
    expect(reactionRunProblem(body(overrides), NOW)).toMatch(message)
  })

  test('a false start may come straight after the wait starts', () => {
    expect(
      reactionRunProblem(body({ trials: [response(300), { ...falseStart(), wait_ms: 0 }] }), NOW),
    ).toBeNull()
  })
})

describe('testRunMetricPoints', () => {
  test('suffixes each metric with the input', () => {
    expect(
      testRunMetricPoints({
        input: 'touch',
        protocol: 'reaction-v1',
        summary: { false_starts: 1, lapses: 2, median_ms: 301.5 },
      }),
    ).toEqual([
      { metric: 'reaction_time_median_ms_touch', value: 301.5 },
      { metric: 'reaction_time_lapses_touch', value: 2 },
      { metric: 'reaction_time_false_starts_touch', value: 1 },
    ])
  })

  test('leaves the median out when there is none', () => {
    expect(
      testRunMetricPoints({
        input: 'keyboard',
        protocol: 'reaction-v1',
        summary: { false_starts: 0, lapses: 3, median_ms: null },
      }).map((point) => point.metric),
    ).toEqual(['reaction_time_lapses_keyboard', 'reaction_time_false_starts_keyboard'])
  })
})

describe('serializeTestRun', () => {
  test('names the browser and lists the metrics, without trials', () => {
    const run = serializeTestRun(record(), false)
    expect(run).toMatchObject({
      created_at: NOW.toISOString(),
      deleted_at: null,
      id: ID,
      metrics: [
        { metric: 'reaction_time_median_ms_keyboard', value: 287.5 },
        { metric: 'reaction_time_lapses_keyboard', value: 1 },
        { metric: 'reaction_time_false_starts_keyboard', value: 2 },
      ],
      started_at: STARTED,
      summary: { device: { browser: 'Chrome on Android', refresh_hz: 120, user_agent: ANDROID_CHROME } },
    })
    expect(run).not.toHaveProperty('trials')
  })

  test('includes the trials when asked', () => {
    expect(serializeTestRun(record(), true).trials).toEqual([response(287.5)])
  })
})

describe('addTestRun', () => {
  test('stores the summary the server computed and writes the points at started_at', async () => {
    const { deps, store, written } = fakeDeps()
    const outcome = await addTestRun(deps, 'alice', body())
    expect(outcome.ok).toBe(true)
    expect(store.get(ID)?.summary).toEqual({
      device: { refresh_hz: 60, user_agent: ANDROID_CHROME },
      false_starts: 1,
      lapses: 2,
      median_ms: 410,
      misses: 1,
      responses: 2,
    })
    expect(written).toEqual([
      [
        { metric: 'reaction_time_median_ms_touch', time: new Date(STARTED), value: 410 },
        { metric: 'reaction_time_lapses_touch', time: new Date(STARTED), value: 2 },
        { metric: 'reaction_time_false_starts_touch', time: new Date(STARTED), value: 1 },
      ],
    ])
    if (outcome.ok) {
      expect(outcome.value.metric_errors).toEqual([])
      expect(outcome.value.test_run).not.toHaveProperty('trials')
    }
  })

  test('ignores a summary the client sent', async () => {
    const { deps, store } = fakeDeps()
    await addTestRun(deps, 'alice', { ...body(), summary: { median_ms: 1 } } as AddReactionRunBody)
    expect(store.get(ID)?.summary.median_ms).toBe(410)
  })

  test('a retry answers the stored run and writes its points again', async () => {
    const { deps, inserts, written } = fakeDeps()
    await addTestRun(deps, 'alice', body())
    const again = await addTestRun(deps, 'alice', body())
    expect(again.ok).toBe(true)
    expect(inserts()).toBe(1)
    expect(written).toHaveLength(2)
    expect(written[1]).toEqual(written[0])
  })

  test('answers 409 when a deleted run has the id', async () => {
    const { deps, written } = fakeDeps([record({ deleted_at: NOW })])
    expect(await addTestRun(deps, 'alice', body())).toMatchObject({ ok: false, status: 409 })
    expect(written).toEqual([])
  })

  test('answers 400 for an invalid run', async () => {
    const { deps } = fakeDeps()
    expect(await addTestRun(deps, 'alice', body({ trials: [falseStart()] }))).toMatchObject({
      ok: false,
      status: 400,
    })
  })

  test('maps the points that could not be written', async () => {
    const { deps } = fakeDeps()
    deps.writePoints = async () => ({
      errors: [{ error: 'Cannot convert ms to s', index: 0 }],
      inserted: 2,
      success: true,
    })
    const outcome = await addTestRun(deps, 'alice', body())
    expect(outcome.ok && outcome.value.metric_errors).toEqual([
      'reaction_time_median_ms_touch: Cannot convert ms to s',
    ])
  })
})

describe('queryTestRuns', () => {
  test('passes the filters on and leaves trials out by default', async () => {
    const { deps } = fakeDeps([record()])
    let seen: unknown
    deps.list = async (_user, options) => {
      seen = options
      return [record()]
    }
    const runs = await queryTestRuns(deps, 'alice', {
      from: '2026-12-01T00:00:00Z',
      limit: 10,
      protocol: 'reaction-v1',
    })
    expect(seen).toEqual({
      deleted: false,
      from: new Date('2026-12-01T00:00:00Z'),
      includeTrials: false,
      limit: 10,
      protocol: 'reaction-v1',
    })
    expect(runs[0]).not.toHaveProperty('trials')
  })
})

describe('deleteTestRunById', () => {
  test('deletes the points, then the run', async () => {
    const { deleted, deps, store } = fakeDeps([record()])
    const run = await deleteTestRunById(deps, 'alice', ID)
    expect(run?.deleted_at).toBe(NOW.toISOString())
    expect(store.get(ID)?.deleted_at).toEqual(NOW)
    expect(deleted).toEqual([
      [
        { metric: 'reaction_time_median_ms_keyboard', time: new Date(STARTED) },
        { metric: 'reaction_time_lapses_keyboard', time: new Date(STARTED) },
        { metric: 'reaction_time_false_starts_keyboard', time: new Date(STARTED) },
      ],
    ])
  })

  test.each([
    ['a missing id', '99999999-9999-4999-8999-999999999999'],
    ['a non-uuid id', 'nope'],
  ])('answers null for %s', async (_name, id) => {
    const { deleted, deps } = fakeDeps([record()])
    expect(await deleteTestRunById(deps, 'alice', id)).toBeNull()
    expect(deleted).toEqual([])
  })

  test('answers null for a run already deleted', async () => {
    const { deleted, deps } = fakeDeps([record({ deleted_at: NOW })])
    expect(await deleteTestRunById(deps, 'alice', ID)).toBeNull()
    expect(deleted).toEqual([])
  })
})

describe('restoreTestRunById', () => {
  test('answers 404 for a live run', async () => {
    const { deps, written } = fakeDeps([record()])
    expect(await restoreTestRunById(deps, 'alice', ID)).toMatchObject({ ok: false, status: 404 })
    expect(written).toEqual([])
  })

  test('answers 404 for a non-uuid id', async () => {
    const { deps } = fakeDeps([record()])
    expect(await restoreTestRunById(deps, 'alice', 'nope')).toMatchObject({ ok: false, status: 404 })
  })

  test('restores the run and writes its points again', async () => {
    const { deps, store, written } = fakeDeps([record({ deleted_at: NOW })])
    const outcome = await restoreTestRunById(deps, 'alice', ID)
    expect(outcome).toMatchObject({ ok: true, value: { deleted_at: null, id: ID } })
    expect(store.get(ID)?.deleted_at).toBeNull()
    expect(written[0]?.map((item) => item.metric)).toEqual([
      'reaction_time_median_ms_keyboard',
      'reaction_time_lapses_keyboard',
      'reaction_time_false_starts_keyboard',
    ])
  })
})
