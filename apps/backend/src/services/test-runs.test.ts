import type { AddReactionRunBody, AddSpanRunBody, ReactionTrial, SpanTrial } from '@aurboda/api-spec'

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
  spanRunProblem,
  summarizeReactionTrials,
  summarizeSpanTrials,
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

const SPAN_FINISHED = '2026-12-15T10:01:00.000Z'

const spanTry = (sequence: number[], right: boolean, at_ms: number): SpanTrial => ({
  at_ms,
  length: sequence.length,
  response: right ? sequence : [...sequence].reverse(),
  response_ms: 1500.5,
  sequence,
})

const spanTrials = (): SpanTrial[] => [
  spanTry([0, 1], true, 1500),
  spanTry([2, 3], false, 6000),
  spanTry([4, 5, 6], true, 11000),
  spanTry([7, 8, 0], true, 17000),
  spanTry([1, 2, 3, 4], false, 23000),
  spanTry([5, 6, 7, 8], false, 30000),
]

const spanBody = (overrides: Partial<AddSpanRunBody> = {}): AddSpanRunBody => ({
  device: { refresh_hz: 60, user_agent: ANDROID_CHROME },
  finished_at: SPAN_FINISHED,
  id: ID,
  input: 'mouse',
  protocol: 'span-v1',
  started_at: STARTED,
  trials: spanTrials(),
  ...overrides,
})

const spanRecord = (overrides: Partial<TestRunRecord> = {}): TestRunRecord =>
  record({
    finished_at: new Date(SPAN_FINISHED),
    input: 'touch',
    protocol: 'span-v1',
    summary: {
      correct_tries: 3,
      device: { refresh_hz: 60, user_agent: ANDROID_CHROME },
      span: 3,
      tries: 6,
    },
    trials: spanTrials(),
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
    findLiveAt: async (_user, protocol, inputs, startedAt) =>
      [...store.values()].find(
        (row) =>
          row.deleted_at === null &&
          row.protocol === protocol &&
          inputs.includes(row.input) &&
          row.started_at.getTime() === startedAt.getTime(),
      )?.id ?? null,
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

  test('counts a response under 100 ms as a false start, not a reaction (#2386)', () => {
    expect(
      summarizeReactionTrials([response(5), response(11), response(12), response(100), response(300)]),
    ).toEqual({
      false_starts: 3,
      lapses: 0,
      median_ms: 200,
      misses: 0,
      responses: 2,
    })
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
      { trials: [response(300), { ...falseStart(), wait_ms: 4601 }] },
      /wait_ms must be between 0 and 4600/,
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

  test('answers 409 when another live run of the same test and input started then', async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222'
    const { deps, store, written } = fakeDeps([record({ deleted_at: NOW }), record({ id: OTHER })])
    expect(await restoreTestRunById(deps, 'alice', ID)).toEqual({
      error: 'Another run of this test started at the same time',
      ok: false,
      status: 409,
    })
    expect(store.get(ID)?.deleted_at).toEqual(NOW)
    expect(written).toEqual([])
  })

  test('restores beside a live run of another input at the same start', async () => {
    const OTHER = '22222222-2222-4222-8222-222222222222'
    const { deps } = fakeDeps([record({ deleted_at: NOW }), record({ id: OTHER, input: 'touch' })])
    expect(await restoreTestRunById(deps, 'alice', ID)).toMatchObject({ ok: true })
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

describe('summarizeSpanTrials', () => {
  test('the span is the longest length with a right try', () => {
    expect(summarizeSpanTrials(spanTrials())).toEqual({ correct_tries: 3, span: 3, tries: 6 })
  })

  test('two misses at length 2 give a span of 0', () => {
    expect(summarizeSpanTrials([spanTry([0, 1], false, 1500), spanTry([2, 3], false, 6000)])).toEqual({
      correct_tries: 0,
      span: 0,
      tries: 2,
    })
  })
})

describe('spanRunProblem', () => {
  test('a valid run has none', () => {
    expect(spanRunProblem(spanBody(), NOW)).toBeNull()
  })

  test('a run of any length has none', () => {
    expect(spanRunProblem(spanBody({ started_at: '2026-12-15T08:00:00.000Z' }), NOW)).toBeNull()
  })

  const replace = (index: number, trial: SpanTrial): SpanTrial[] =>
    spanTrials().map((t, i) => (i === index ? trial : t))

  test.each<[string, Partial<AddSpanRunBody>, RegExp]>([
    ['finished before started', { finished_at: '2026-12-15T09:59:00.000Z' }, /^finished_at must be after/],
    [
      'in the future',
      { finished_at: '2026-12-15T10:16:00.000Z', started_at: '2026-12-15T10:15:00.000Z' },
      /in the future/,
    ],
    ['a wrong length', { trials: replace(2, spanTry([4, 5], true, 11000)) }, /^Trial 3: length must be 3$/],
    [
      'a try after the stop',
      { trials: [...spanTrials(), spanTry([0, 1, 2, 3, 4], true, 40000)] },
      /^Trial 7: the run should have ended before this try$/,
    ],
    ['ended early', { trials: spanTrials().slice(0, 4) }, /^The run ended before the protocol says it does$/],
    [
      'a repeated block',
      { trials: replace(2, spanTry([4, 5, 4], true, 11000)) },
      /^Trial 3: the sequence must not repeat a block$/,
    ],
    [
      'a sequence of the wrong length',
      { trials: replace(2, { ...spanTry([4, 5, 6], true, 11000), sequence: [4, 5] }) },
      /^Trial 3: the sequence must have 3 blocks$/,
    ],
    [
      'a response of the wrong length',
      { trials: replace(2, { ...spanTry([4, 5, 6], true, 11000), response: [4, 5] }) },
      /^Trial 3: the response must have 3 taps$/,
    ],
    [
      'at_ms out of order',
      { trials: replace(2, spanTry([4, 5, 6], true, 5000)) },
      /^Trial 3: at_ms must not be less than the trial before it$/,
    ],
    [
      'at_ms past the run',
      { trials: replace(5, spanTry([5, 6, 7, 8], false, 61001)) },
      /^Trial 6: at_ms must be at most 61000$/,
    ],
  ])('%s', (_name, overrides, message) => {
    expect(spanRunProblem(spanBody(overrides), NOW)).toMatch(message)
  })

  test('a run ends after the two tries at length 9', () => {
    const blocks = [0, 1, 2, 3, 4, 5, 6, 7, 8]
    const trials = [2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9].map((length, i) =>
      spanTry(blocks.slice(0, length), i % 2 === 0, i * 3000),
    )
    expect(spanRunProblem(spanBody({ finished_at: '2026-12-15T10:02:00.000Z', trials }), NOW)).toBeNull()
  })
})

describe('span runs', () => {
  test('a span run writes memory_span, even when it is 0', () => {
    expect(testRunMetricPoints({ input: 'touch', protocol: 'span-v1', summary: { span: 3 } })).toEqual([
      { metric: 'memory_span', value: 3 },
    ])
    expect(testRunMetricPoints({ input: 'mouse', protocol: 'span-v1', summary: { span: 0 } })).toEqual([
      { metric: 'memory_span', value: 0 },
    ])
  })

  test('serializeTestRun answers a span run with its browser and metric, trials only when asked', () => {
    const run = serializeTestRun(spanRecord(), false)
    expect(run).toMatchObject({
      input: 'touch',
      metrics: [{ metric: 'memory_span', value: 3 }],
      protocol: 'span-v1',
      summary: {
        correct_tries: 3,
        device: { browser: 'Chrome on Android', refresh_hz: 60, user_agent: ANDROID_CHROME },
        span: 3,
        tries: 6,
      },
    })
    expect(run).not.toHaveProperty('trials')
    expect(serializeTestRun(spanRecord(), true).trials).toEqual(spanTrials())
  })

  test('addTestRun stores the server summary and writes memory_span at started_at', async () => {
    const { deps, store, written } = fakeDeps()
    const outcome = await addTestRun(deps, 'alice', {
      ...spanBody(),
      summary: { span: 9 },
    } as AddSpanRunBody)
    expect(outcome).toMatchObject({ ok: true, value: { test_run: { protocol: 'span-v1' } } })
    expect(store.get(ID)?.summary).toEqual({
      correct_tries: 3,
      device: { refresh_hz: 60, user_agent: ANDROID_CHROME },
      span: 3,
      tries: 6,
    })
    expect(written).toEqual([[{ metric: 'memory_span', time: new Date(STARTED), value: 3 }]])
  })

  test('addTestRun answers 400 for a run off the ladder', async () => {
    const { deps, written } = fakeDeps()
    expect(await addTestRun(deps, 'alice', spanBody({ trials: spanTrials().slice(0, 4) }))).toMatchObject({
      error: 'The run ended before the protocol says it does',
      ok: false,
      status: 400,
    })
    expect(written).toEqual([])
  })

  test('delete takes memory_span away and restore writes it back', async () => {
    const { deleted, deps, written } = fakeDeps([spanRecord()])
    await deleteTestRunById(deps, 'alice', ID)
    expect(deleted).toEqual([[{ metric: 'memory_span', time: new Date(STARTED) }]])
    await restoreTestRunById(deps, 'alice', ID)
    expect(written).toEqual([[{ metric: 'memory_span', time: new Date(STARTED), value: 3 }]])
  })
})

describe('addTestRun with another run at the same start', () => {
  const OTHER = '22222222-2222-4222-8222-222222222222'

  test('answers 409 when another live run of the same test and input started then', async () => {
    const { deps, inserts, written } = fakeDeps([record({ id: OTHER, input: 'touch' })])
    expect(await addTestRun(deps, 'alice', body())).toEqual({
      error: 'Another run of this test started at the same time',
      ok: false,
      status: 409,
    })
    expect(await addTestRun(deps, 'alice', body({ id: undefined }))).toMatchObject({ status: 409 })
    expect(inserts()).toBe(0)
    expect(written).toEqual([])
  })

  test('answers 409 for a memory span run beside a live one of the other input, which writes the same metric', async () => {
    const { deps, inserts } = fakeDeps([spanRecord({ id: OTHER, input: 'touch' })])
    expect(await addTestRun(deps, 'alice', spanBody({ input: 'mouse' }))).toMatchObject({
      ok: false,
      status: 409,
    })
    expect(inserts()).toBe(0)
  })

  test('saves it when that run is deleted, or of another input or protocol', async () => {
    for (const other of [
      record({ deleted_at: NOW, id: OTHER, input: 'touch' }),
      record({ id: OTHER, input: 'keyboard' }),
      spanRecord({ id: OTHER }),
    ]) {
      const { deps } = fakeDeps([other])
      expect(await addTestRun(deps, 'alice', body())).toMatchObject({ ok: true })
    }
  })

  test('a retry with the same id is still answered as stored', async () => {
    const { deps, inserts } = fakeDeps()
    await addTestRun(deps, 'alice', body())
    expect(await addTestRun(deps, 'alice', body())).toMatchObject({ ok: true })
    expect(inserts()).toBe(1)
  })
})
