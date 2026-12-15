import {
  type AddReactionRunBody,
  type AddTestRunBody,
  REACTION_V1,
  reactionMetricBases,
  reactionMetricName,
  type ReactionInput,
  type ReactionRunSummary,
  type ReactionTrial,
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
/** A timer or frame firing late can stretch a wait past its planned maximum. */
const WAIT_SLACK_MS = 500
const MAX_AT_MS = REACTION_V1.duration_ms + REACTION_V1.response_window_ms + 1_000

const round1 = (value: number): number => Math.round(value * 10) / 10

const median = (values: readonly number[]): number | null => {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2
}

export const summarizeReactionTrials = (
  trials: readonly ReactionTrial[],
): Omit<ReactionRunSummary, 'device'> => {
  const reactions = trials.flatMap((trial) =>
    trial.kind === 'response' && trial.reaction_ms !== null ? [trial.reaction_ms] : [],
  )
  const misses = trials.filter((trial) => trial.kind === 'miss').length
  const middle = median(reactions)
  return {
    false_starts: trials.filter((trial) => trial.kind === 'false_start').length,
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
  const maxWait = REACTION_V1.max_wait_ms + WAIT_SLACK_MS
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

type MetricSummary = Pick<ReactionRunSummary, 'false_starts' | 'lapses' | 'median_ms'>

const summaryValue = {
  reaction_time_false_starts: (summary: MetricSummary) => summary.false_starts,
  reaction_time_lapses: (summary: MetricSummary) => summary.lapses,
  reaction_time_median_ms: (summary: MetricSummary) => summary.median_ms,
} as const

export const testRunMetricPoints = (run: {
  protocol: string
  input: string
  summary: MetricSummary
}): TestRunMetric[] =>
  reactionMetricBases.flatMap((base) => {
    const value = summaryValue[base](run.summary)
    return value === null ? [] : [{ metric: reactionMetricName(base, run.input as ReactionInput), value }]
  })

type StoredReactionSummary = Omit<ReactionRunSummary, 'device'> & { device: TestDevice }

const storedSummary = (record: TestRunRecord): StoredReactionSummary =>
  record.summary as unknown as StoredReactionSummary

export const serializeTestRun = (record: TestRunRecord, includeTrials: boolean): TestRun => {
  const summary = storedSummary(record)
  return {
    created_at: record.created_at.toISOString(),
    deleted_at: record.deleted_at?.toISOString() ?? null,
    finished_at: record.finished_at.toISOString(),
    id: record.id,
    input: record.input as ReactionInput,
    metrics: testRunMetricPoints({ input: record.input, protocol: record.protocol, summary }),
    protocol: 'reaction-v1',
    started_at: record.started_at.toISOString(),
    summary: { ...summary, device: { ...summary.device, browser: browserLabel(summary.device.user_agent) } },
    ...(includeTrials && record.trials ? { trials: record.trials as ReactionTrial[] } : {}),
  }
}

const runPoints = (record: TestRunRecord): { metric: string; time: Date; value: number }[] =>
  testRunMetricPoints({ input: record.input, protocol: record.protocol, summary: storedSummary(record) }).map(
    (point) => ({ ...point, time: record.started_at }),
  )

const writeRunPoints = async (deps: TestRunDeps, user: string, record: TestRunRecord): Promise<string[]> => {
  const points = runPoints(record)
  const result = await deps.writePoints(user, points)
  return result.errors.map((error) => `${points[error.index]?.metric ?? 'metric'}: ${error.error}`)
}

export const addTestRun = async (
  deps: TestRunDeps,
  user: string,
  body: AddTestRunBody,
): Promise<Outcome<{ test_run: TestRun; metric_errors: string[] }>> => {
  const problem = reactionRunProblem(body, deps.now())
  if (problem) return fail(400, problem)
  const summary: StoredReactionSummary = {
    ...summarizeReactionTrials(body.trials),
    device: { refresh_hz: body.device.refresh_hz, user_agent: body.device.user_agent },
  }
  const { record } = await deps.insert(user, {
    ...(body.id ? { id: body.id } : {}),
    finished_at: new Date(body.finished_at),
    input: body.input,
    protocol: body.protocol,
    started_at: new Date(body.started_at),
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
  if (!(await deps.setDeleted(user, id, false))) return notFound
  await writeRunPoints(deps, user, record)
  const restored = await deps.get(user, id)
  return restored ? ok(serializeTestRun(restored, false)) : notFound
}
