import { TEST_RUN_SOURCE } from '@aurboda/api-spec'

import { query } from './connection.ts'

export interface TestRunRecord {
  id: string
  protocol: string
  input: string
  started_at: Date
  finished_at: Date
  summary: Record<string, unknown>
  /** Null when the trials were not selected. */
  trials: unknown[] | null
  deleted_at: Date | null
  created_at: Date
}

export interface TestRunInsert {
  id?: string
  protocol: string
  input: string
  started_at: Date
  finished_at: Date
  summary: Record<string, unknown>
  trials: unknown[]
}

export interface ListTestRunsOptions {
  protocol?: string
  from?: Date
  to?: Date
  limit: number
  includeTrials: boolean
  deleted: boolean
}

const BASE_COLUMNS = 'id, protocol, input, started_at, finished_at, summary, deleted_at, created_at'
const COLUMNS = `${BASE_COLUMNS}, trials`

const json = (value: unknown): string => JSON.stringify(value)

/** Deleted runs included. */
export const getTestRun = async (user: string, id: string): Promise<TestRunRecord | null> => {
  const result = await query<TestRunRecord>(user, `SELECT ${COLUMNS} FROM test_runs WHERE id = $1`, [id])
  return result.rows[0] ?? null
}

/** `created` is false when a run with that id was already stored, deleted or not; it is then answered as stored. */
export const insertTestRun = async (
  user: string,
  input: TestRunInsert,
): Promise<{ record: TestRunRecord; created: boolean }> => {
  const result = await query<TestRunRecord>(
    user,
    `INSERT INTO test_runs (id, protocol, input, started_at, finished_at, summary, trials)
     VALUES (COALESCE($1::uuid, gen_random_uuid()), $2, $3, $4, $5, $6::jsonb, $7::jsonb)
     ON CONFLICT (id) DO NOTHING
     RETURNING ${COLUMNS}`,
    [
      input.id ?? null,
      input.protocol,
      input.input,
      input.started_at,
      input.finished_at,
      json(input.summary),
      json(input.trials),
    ],
  )
  const inserted = result.rows[0]
  if (inserted) return { created: true, record: inserted }
  const existing = await getTestRun(user, input.id!)
  return { created: false, record: existing! }
}

/** The id of a live run of this protocol and one of these inputs that started at exactly this time, if any. */
export const findLiveTestRunAt = async (
  user: string,
  protocol: string,
  inputs: string[],
  startedAt: Date,
): Promise<string | null> => {
  const result = await query<{ id: string }>(
    user,
    `SELECT id FROM test_runs
     WHERE protocol = $1 AND input = ANY($2) AND started_at = $3 AND deleted_at IS NULL
     ORDER BY id LIMIT 1`,
    [protocol, inputs, startedAt],
  )
  return result.rows[0]?.id ?? null
}

export const listTestRuns = async (user: string, options: ListTestRunsOptions): Promise<TestRunRecord[]> => {
  const conditions = [options.deleted ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL']
  const params: unknown[] = []
  if (options.protocol !== undefined) {
    params.push(options.protocol)
    conditions.push(`protocol = $${params.length}`)
  }
  if (options.from !== undefined) {
    params.push(options.from)
    conditions.push(`started_at >= $${params.length}`)
  }
  if (options.to !== undefined) {
    params.push(options.to)
    conditions.push(`started_at < $${params.length}`)
  }
  params.push(options.limit)
  const result = await query<TestRunRecord>(
    user,
    `SELECT ${options.includeTrials ? COLUMNS : `${BASE_COLUMNS}, NULL AS trials`} FROM test_runs
     WHERE ${conditions.join(' AND ')}
     ORDER BY started_at DESC, id DESC
     LIMIT $${params.length}`,
    params,
  )
  return result.rows
}

export const setTestRunDeleted = async (user: string, id: string, deleted: boolean): Promise<boolean> => {
  const result = await query(
    user,
    deleted
      ? 'UPDATE test_runs SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL'
      : 'UPDATE test_runs SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL',
    [id],
  )
  return (result.rowCount ?? 0) > 0
}

/**
 * Hard-deletes, so a restore can write the same points again: `insertTimeSeries` leaves a
 * soft-deleted row of the same key alone.
 */
export const deleteTestRunPoints = async (
  user: string,
  points: readonly { metric: string; time: Date }[],
): Promise<number> => {
  if (points.length === 0) return 0
  const result = await query(
    user,
    `DELETE FROM time_series t
     USING unnest($1::text[], $2::timestamptz[]) AS p(metric, time)
     WHERE t.metric = p.metric AND t.time = p.time AND t.source = $3`,
    [points.map((point) => point.metric), points.map((point) => point.time), TEST_RUN_SOURCE],
  )
  return result.rowCount ?? 0
}

export const purgeDeletedTestRuns = async (user: string, before: Date): Promise<number> => {
  const result = await query(user, 'DELETE FROM test_runs WHERE deleted_at < $1', [before])
  return result.rowCount ?? 0
}
