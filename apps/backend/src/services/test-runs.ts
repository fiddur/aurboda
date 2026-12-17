import {
  type AddReactionRunBody,
  type AddSpanRunBody,
  type AddTestRunBody,
  REACTION_V1,
  reactionMetricBases,
  reactionMetricName,
  type ReactionInput,
  type ReactionRunSummary,
  type ReactionTrial,
  SPAN_METRIC,
  spanInputs,
  spanNextLength,
  type SpanInput,
  type SpanRunSummary,
  type SpanTrial,
  spanTryCorrect,
  type TestDevice,
  TEST_RUN_SOURCE,
  type TestRun,
  type TestRunMetric,
  type TestRunsQuery,
  UUID_RE,
} from '@aurboda/api-spec'

import type { BulkAddMetricsResult, BulkMetricItem } from './mutations.ts'

import {
  deleteTestRunPoints,
  findLiveTestRunAt,
  getTestRun,
  insertTestRun,
  listTestRuns,
  type ListTestRunsOptions,
  setTestRunDeleted,
  type TestRunInsert,
  type TestRunRecord,
} from '../db/index.ts'
import { browserLabel } from './browser-label.ts'
import { bulkAddMetrics } from './mutations.ts'

export interface TestRunDeps {
  insert: (user: string, input: TestRunInsert) => Promise<{ record: TestRunRecord; created: boolean }>
  findLiveAt: (user: string, protocol: string, inputs: string[], startedAt: Date) => Promise<string | null>
  get: (user: string, id: string) => Promise<TestRunRecord | null>
  list: (user: string, options: ListTestRunsOptions) => Promise<TestRunRecord[]>
  setDeleted: (user: string, id: string, deleted: boolean) => Promise<boolean>
  writePoints: (user: string, items: BulkMetricItem[]) => Promise<BulkAddMetricsResult>
  deletePoints: (user: string, points: { metric: string; time: Date }[]) => Promise<number>
  now: () => Date
}

/** Resolved at call time, so importing this module never touches the db module's bindings. */
export const testRunDeps: TestRunDeps = {
  deletePoints: (user, points) => deleteTestRunPoints(user, points),
  findLiveAt: (user, protocol, inputs, startedAt) => findLiveTestRunAt(user, protocol, inputs, startedAt),
  get: (user, id) => getTestRun(user, id),
  insert: (user, input) => insertTestRun(user, input),
  list: (user, options) => listTestRuns(user, options),
  now: () => new Date(),
  setDeleted: (user, id, deleted) => setTestRunDeleted(user, id, deleted),
  writePoints: (user, items) => bulkAddMetrics(user, items, TEST_RUN_SOURCE),
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; status: 400 | 404 | 409; error: string }

const ok = <T>(value: T): Outcome<T> => ({ ok: true, value })
const fail = <T>(status: 400 | 404 | 409, error: string): Outcome<T> => ({ error, ok: false, status })

const MIN_RUN_MS = 170_000
const MAX_RUN_MS = 10 * 60_000
const FUTURE_SLACK_MS = 5 * 60_000
const MAX_AT_MS = REACTION_V1.duration_ms + REACTION_V1.response_window_ms + 1_000
const SAME_START_ERROR = 'Another run of this test started at the same time'
const SPAN_AT_SLACK_MS = 1_000

const round1 = (value: number): number => Math.round(value * 10) / 10

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

/** A response sooner than this was started before the stimulus: counted as a false start, from any client. */
const isAnticipation = (reaction: number): boolean => reaction < REACTION_V1.anticipation_ms

export const summarizeReactionTrials = (
  trials: readonly ReactionTrial[],
): Omit<ReactionRunSummary, 'device'> => {
  const pressed = trials.flatMap((trial) =>
    trial.kind === 'response' && trial.reaction_ms !== null ? [trial.reaction_ms] : [],
  )
  const reactions = pressed.filter((reaction) => !isAnticipation(reaction))
  const misses = trials.filter((trial) => trial.kind === 'miss').length
  const middle = median(reactions)
  return {
    false_starts:
      trials.filter((trial) => trial.kind === 'false_start').length + (pressed.length - reactions.length),
    lapses: reactions.filter((reaction) => reaction > REACTION_V1.lapse_ms).length + misses,
    median_ms: middle === null ? null : round1(middle),
    misses,
    responses: reactions.length,
  }
}

const trialProblem = (trial: ReactionTrial, previousAt: number): string | null => {
  if (trial.at_ms < previousAt) return 'at_ms must not be less than the trial before it'
  if (trial.at_ms > MAX_AT_MS) return `at_ms must be at most ${MAX_AT_MS}`
  if (trial.kind === 'response') {
    if (trial.reaction_ms === null || trial.reaction_ms > REACTION_V1.response_window_ms) {
      return `a response must have reaction_ms between 0 and ${REACTION_V1.response_window_ms}`
    }
  } else if (trial.reaction_ms !== null) {
    return `a ${trial.kind === 'miss' ? 'miss' : 'false start'} must have reaction_ms null`
  }
  const minWait = trial.kind === 'false_start' ? 0 : REACTION_V1.min_wait_ms
  const maxWait =
    REACTION_V1.max_wait_ms +
    REACTION_V1.wait_slack_ms +
    (trial.kind === 'false_start' ? REACTION_V1.anticipation_ms : 0)
  if (trial.wait_ms < minWait || trial.wait_ms > maxWait) {
    return `wait_ms must be between ${minWait} and ${maxWait}`
  }
  return null
}

/** The first thing wrong with a reaction run, as a sentence; null when it is valid. */
export const reactionRunProblem = (body: AddReactionRunBody, now: Date): string | null => {
  const started = Date.parse(body.started_at)
  const finished = Date.parse(body.finished_at)
  if (!(finished > started)) return 'finished_at must be after started_at'
  const length = finished - started
  if (length < MIN_RUN_MS || length > MAX_RUN_MS) {
    return 'A run must last between 170 seconds and 10 minutes'
  }
  if (finished > now.getTime() + FUTURE_SLACK_MS) return 'finished_at is in the future'
  if (body.trials.length > REACTION_V1.max_trials) {
    return `A run has at most ${REACTION_V1.max_trials} trials`
  }
  if (!body.trials.some((trial) => trial.kind !== 'false_start')) {
    return 'A run needs at least one response or miss'
  }
  let previousAt = 0
  for (const [index, trial] of body.trials.entries()) {
    const problem = trialProblem(trial, previousAt)
    if (problem) return `Trial ${index + 1}: ${problem}`
    previousAt = trial.at_ms
  }
  return null
}

export const summarizeSpanTrials = (trials: readonly SpanTrial[]): Omit<SpanRunSummary, 'device'> => {
  const correct = trials.filter(spanTryCorrect)
  return {
    correct_tries: correct.length,
    span: Math.max(0, ...correct.map((trial) => trial.length)),
    tries: trials.length,
  }
}

const spanTrialProblem = (
  trial: SpanTrial,
  before: readonly SpanTrial[],
  previousAt: number,
  maxAt: number,
): string | null => {
  const expected = spanNextLength(before)
  if (expected === null) return 'the run should have ended before this try'
  if (trial.length !== expected) return `length must be ${expected}`
  if (trial.sequence.length !== trial.length) return `the sequence must have ${trial.length} blocks`
  if (new Set(trial.sequence).size !== trial.sequence.length) return 'the sequence must not repeat a block'
  if (trial.response.length !== trial.length) return `the response must have ${trial.length} taps`
  if (trial.at_ms < previousAt) return 'at_ms must not be less than the trial before it'
  if (trial.at_ms > maxAt) return `at_ms must be at most ${maxAt}`
  return null
}

/** The first thing wrong with a memory span run, as a sentence; null when it is valid. */
export const spanRunProblem = (body: AddSpanRunBody, now: Date): string | null => {
  const started = Date.parse(body.started_at)
  const finished = Date.parse(body.finished_at)
  if (!(finished > started)) return 'finished_at must be after started_at'
  const length = finished - started
  if (finished > now.getTime() + FUTURE_SLACK_MS) return 'finished_at is in the future'
  const maxAt = length + SPAN_AT_SLACK_MS
  let previousAt = 0
  for (const [index, trial] of body.trials.entries()) {
    const problem = spanTrialProblem(trial, body.trials.slice(0, index), previousAt, maxAt)
    if (problem) return `Trial ${index + 1}: ${problem}`
    previousAt = trial.at_ms
  }
  if (spanNextLength(body.trials) !== null) return 'The run ended before the protocol says it does'
  return null
}

type ReactionMetricSummary = Pick<ReactionRunSummary, 'false_starts' | 'lapses' | 'median_ms'>

type MetricRun =
  | { protocol: 'reaction-v1'; input: string; summary: ReactionMetricSummary }
  | { protocol: 'span-v1'; input: string; summary: Pick<SpanRunSummary, 'span'> }

const summaryValue = {
  reaction_time_false_starts: (summary: ReactionMetricSummary) => summary.false_starts,
  reaction_time_lapses: (summary: ReactionMetricSummary) => summary.lapses,
  reaction_time_median_ms: (summary: ReactionMetricSummary) => summary.median_ms,
} as const

export const testRunMetricPoints = (run: MetricRun): TestRunMetric[] => {
  if (run.protocol === 'span-v1') return [{ metric: SPAN_METRIC, value: run.summary.span }]
  const { summary } = run
  return reactionMetricBases.flatMap((base) => {
    const value = summaryValue[base](summary)
    return value === null ? [] : [{ metric: reactionMetricName(base, run.input as ReactionInput), value }]
  })
}

type StoredReactionSummary = Omit<ReactionRunSummary, 'device'> & { device: TestDevice }
type StoredSpanSummary = Omit<SpanRunSummary, 'device'> & { device: TestDevice }

type StoredRun =
  | { protocol: 'reaction-v1'; input: string; summary: StoredReactionSummary }
  | { protocol: 'span-v1'; input: string; summary: StoredSpanSummary }

const storedRun = (record: TestRunRecord): StoredRun =>
  record.protocol === 'span-v1'
    ? { input: record.input, protocol: 'span-v1', summary: record.summary as unknown as StoredSpanSummary }
    : {
        input: record.input,
        protocol: 'reaction-v1',
        summary: record.summary as unknown as StoredReactionSummary,
      }

const withBrowser = (device: TestDevice) => ({ ...device, browser: browserLabel(device.user_agent) })

export const serializeTestRun = (record: TestRunRecord, includeTrials: boolean): TestRun => {
  const run = storedRun(record)
  const common = {
    created_at: record.created_at.toISOString(),
    deleted_at: record.deleted_at?.toISOString() ?? null,
    finished_at: record.finished_at.toISOString(),
    id: record.id,
    metrics: testRunMetricPoints(run),
    started_at: record.started_at.toISOString(),
  }
  const trials = includeTrials && record.trials ? record.trials : null
  if (run.protocol === 'span-v1') {
    return {
      ...common,
      input: record.input as SpanInput,
      protocol: 'span-v1',
      summary: { ...run.summary, device: withBrowser(run.summary.device) },
      ...(trials ? { trials: trials as SpanTrial[] } : {}),
    }
  }
  return {
    ...common,
    input: record.input as ReactionInput,
    protocol: 'reaction-v1',
    summary: { ...run.summary, device: withBrowser(run.summary.device) },
    ...(trials ? { trials: trials as ReactionTrial[] } : {}),
  }
}

const runPoints = (record: TestRunRecord): { metric: string; time: Date; value: number }[] =>
  testRunMetricPoints(storedRun(record)).map((point) => ({ ...point, time: record.started_at }))

const writeRunPoints = async (deps: TestRunDeps, user: string, record: TestRunRecord): Promise<string[]> => {
  const points = runPoints(record)
  const result = await deps.writePoints(user, points)
  return result.errors.map((error) => `${points[error.index]?.metric ?? 'metric'}: ${error.error}`)
}

/** The inputs whose runs write the metrics a run of this input writes: every memory span input shares one metric. */
export const sameMetricInputs = (protocol: string, input: string): string[] =>
  protocol === 'span-v1' ? [...spanInputs] : [input]

export const addTestRun = async (
  deps: TestRunDeps,
  user: string,
  body: AddTestRunBody,
): Promise<Outcome<{ test_run: TestRun; metric_errors: string[] }>> => {
  const now = deps.now()
  const problem = body.protocol === 'span-v1' ? spanRunProblem(body, now) : reactionRunProblem(body, now)
  if (problem) return fail(400, problem)
  const device: TestDevice = { refresh_hz: body.device.refresh_hz, user_agent: body.device.user_agent }
  const summary: StoredReactionSummary | StoredSpanSummary =
    body.protocol === 'span-v1'
      ? { ...summarizeSpanTrials(body.trials), device }
      : { ...summarizeReactionTrials(body.trials), device }
  const startedAt = new Date(body.started_at)
  const sameStart = await deps.findLiveAt(
    user,
    body.protocol,
    sameMetricInputs(body.protocol, body.input),
    startedAt,
  )
  if (sameStart !== null && sameStart !== body.id) {
    return fail(409, SAME_START_ERROR)
  }
  const { record } = await deps.insert(user, {
    ...(body.id ? { id: body.id } : {}),
    finished_at: new Date(body.finished_at),
    input: body.input,
    protocol: body.protocol,
    started_at: startedAt,
    summary,
    trials: body.trials,
  })
  if (record.deleted_at) {
    return fail(409, 'A deleted run has this ID; restore it with POST /test-runs/{id}/restore')
  }
  const metricErrors = await writeRunPoints(deps, user, record)
  return ok({ metric_errors: metricErrors, test_run: serializeTestRun(record, false) })
}

export const queryTestRuns = async (
  deps: TestRunDeps,
  user: string,
  query: TestRunsQuery,
): Promise<TestRun[]> => {
  const includeTrials = query.include_trials ?? false
  const records = await deps.list(user, {
    deleted: query.deleted ?? false,
    includeTrials,
    limit: query.limit,
    ...(query.protocol ? { protocol: query.protocol } : {}),
    ...(query.from ? { from: new Date(query.from) } : {}),
    ...(query.to ? { to: new Date(query.to) } : {}),
  })
  return records.map((record) => serializeTestRun(record, includeTrials))
}

/** The run as it is now deleted; null when there was no live run with that id. */
export const deleteTestRunById = async (
  deps: TestRunDeps,
  user: string,
  id: string,
): Promise<TestRun | null> => {
  if (!UUID_RE.test(id)) return null
  const record = await deps.get(user, id)
  if (!record || record.deleted_at) return null
  await deps.deletePoints(
    user,
    runPoints(record).map(({ metric, time }) => ({ metric, time })),
  )
  if (!(await deps.setDeleted(user, id, true))) return null
  const deleted = await deps.get(user, id)
  return deleted && serializeTestRun(deleted, false)
}

export const restoreTestRunById = async (
  deps: TestRunDeps,
  user: string,
  id: string,
): Promise<Outcome<TestRun>> => {
  const notFound = fail<TestRun>(404, 'No deleted test run with that ID')
  if (!UUID_RE.test(id)) return notFound
  const record = await deps.get(user, id)
  if (!record?.deleted_at) return notFound
  const sameStart = await deps.findLiveAt(
    user,
    record.protocol,
    sameMetricInputs(record.protocol, record.input),
    record.started_at,
  )
  if (sameStart !== null && sameStart !== id) return fail(409, SAME_START_ERROR)
  if (!(await deps.setDeleted(user, id, false))) return notFound
  await writeRunPoints(deps, user, record)
  const restored = await deps.get(user, id)
  return restored ? ok(serializeTestRun(restored, false)) : notFound
}
