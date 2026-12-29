/**
 * Single measurements of `time_series`, and the list of what it holds. The table can hold tens of millions of
 * rows, so nothing here counts or scans them: each read is a bounded number of steps in one of its indexes.
 */
import type { DataSource } from '@aurboda/api-spec'

import type { Queryable } from './pool.ts'

import { query } from './connection.ts'

export interface MeasurementCursor {
  /** Epoch microseconds, exact unlike a Date. */
  time_us: string
  source: string
}

export interface MeasurementRow extends MeasurementCursor {
  time: Date
  value: number
}

export interface MetricEnds {
  first_time: Date
  source: string
  time: Date
  unit: string
  value: number
}

/** Every metric name with a stored point, deleted ones included; one index step per name. */
export const getStoredMetricNames = async (user: string): Promise<string[]> => {
  const result = await query<{ metric: string }>(
    user,
    `WITH RECURSIVE names AS (
       (SELECT metric FROM time_series ORDER BY metric LIMIT 1)
       UNION ALL
       SELECT (SELECT t.metric FROM time_series t WHERE t.metric > names.metric ORDER BY t.metric LIMIT 1)
         FROM names
        WHERE names.metric IS NOT NULL
     )
     SELECT metric FROM names WHERE metric IS NOT NULL`,
  )
  return result.rows.map((row) => row.metric)
}

const endsPerKey = (keys: string, condition: string): string =>
  `SELECT k.metric, latest.time, latest.value, latest.unit, latest.source, earliest.time AS first_time
     FROM ${keys}
     CROSS JOIN LATERAL (
       SELECT t.time, t.value, t.unit, t.source FROM time_series t
        WHERE t.metric = k.metric AND t.deleted_at IS NULL ${condition}
        ORDER BY t.time DESC, t.source
        LIMIT 1
     ) latest
     CROSS JOIN LATERAL (
       SELECT t.time FROM time_series t
        WHERE t.metric = k.metric AND t.deleted_at IS NULL ${condition}
        ORDER BY t.time
        LIMIT 1
     ) earliest`

/**
 * The latest live point and the first live time of each metric, from its `sources` only when it has them (see
 * `sourceFilterFor`); a metric without a live point is absent. Each source of a filter is looked up on its own:
 * filtering the metric's points would read through another source's millions when the filter's have none.
 */
export const getMetricEnds = async (
  user: string,
  metrics: readonly { metric: string; sources: string[] | null }[],
): Promise<Map<string, MetricEnds>> => {
  if (metrics.length === 0) return new Map()
  const bySource = metrics.flatMap(({ metric, sources }) =>
    (sources ?? []).map((source) => ({ metric, source })),
  )
  const result = await query<MetricEnds & { metric: string }>(
    user,
    `SELECT DISTINCT ON (metric) metric, time, value, unit, source,
            MIN(first_time) OVER (PARTITION BY metric) AS first_time
       FROM (
         ${endsPerKey('unnest($1::text[]) AS k(metric)', '')}
         UNION ALL
         ${endsPerKey('unnest($2::text[], $3::text[]) AS k(metric, source)', 'AND t.source = k.source')}
       ) ends
      ORDER BY metric, time DESC, source`,
    [
      metrics.filter(({ sources }) => sources === null).map(({ metric }) => metric),
      bySource.map(({ metric }) => metric),
      bySource.map(({ source }) => source),
    ],
  )
  return new Map(result.rows.map(({ metric, ...ends }) => [metric, ends]))
}

/** Every source with a live point of the metric, by name; one index step per source. */
export const getMetricSources = async (user: string, metric: string): Promise<string[]> => {
  const result = await query<{ source: string }>(
    user,
    `WITH RECURSIVE sources AS (
       (SELECT source FROM time_series WHERE metric = $1 ORDER BY source LIMIT 1)
       UNION ALL
       SELECT (SELECT t.source FROM time_series t
                WHERE t.metric = $1 AND t.source > sources.source
                ORDER BY t.source
                LIMIT 1)
         FROM sources
        WHERE sources.source IS NOT NULL
     )
     SELECT source FROM sources
      WHERE EXISTS (
        SELECT 1 FROM time_series t
         WHERE t.metric = $1 AND t.source = sources.source AND t.deleted_at IS NULL
      )
      ORDER BY source`,
    [metric],
  )
  return result.rows.map((row) => row.source)
}

/**
 * A page of the metric's live points, newest first and by source within an instant, after `cursor` when given.
 * Each of `sources` is read on its own, as in `getMetricEnds`; null reads every source.
 */
export const getMeasurementsPage = async (
  user: string,
  metric: string,
  page: { cursor?: MeasurementCursor; limit: number; sources: string[] | null; until?: Date },
): Promise<MeasurementRow[]> => {
  const params: unknown[] = [metric, page.limit]
  const param = (value: unknown): string => {
    params.push(value)
    return `$${params.length}`
  }
  const conditions = ['t.metric = $1', 't.deleted_at IS NULL']
  if (page.until) conditions.push(`t.time <= ${param(page.until)}::timestamptz`)
  if (page.cursor) {
    const at = `('epoch'::timestamptz + ${param(page.cursor.time_us)}::bigint * interval '1 microsecond')`
    conditions.push(`t.time <= ${at}`, `(t.time < ${at} OR t.source > ${param(page.cursor.source)})`)
  }
  const pageSql = (where: string[]): string =>
    `SELECT t.time, t.value, t.source FROM time_series t
      WHERE ${where.join(' AND ')}
      ORDER BY t.time DESC, t.source
      LIMIT $2`
  const from = page.sources
    ? `unnest(${param(page.sources)}::text[]) AS s(source)
       CROSS JOIN LATERAL (${pageSql([...conditions, 't.source = s.source'])}) p`
    : `(${pageSql(conditions)}) p`
  const result = await query<MeasurementRow>(
    user,
    `SELECT p.time, p.value, p.source, (extract(epoch FROM p.time) * 1000000)::bigint::text AS time_us
       FROM ${from}
      ORDER BY p.time DESC, p.source
      LIMIT $2`,
    params,
  )
  return result.rows
}

/** Stores the point where there is none, or only a deleted one; false, and nothing written, where one is live. */
export const insertMeasurement = async (
  tx: Queryable,
  point: { metric: string; source: DataSource; time: Date; unit: string; value: number },
): Promise<boolean> => {
  const result = await query(
    tx,
    `INSERT INTO time_series (time, metric, value, unit, source) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (time, metric, source) DO UPDATE SET
       value = EXCLUDED.value, unit = EXCLUDED.unit, updated_at = NOW(), deleted_at = NULL
     WHERE time_series.deleted_at IS NOT NULL`,
    [point.time, point.metric, point.value, point.unit, point.source],
  )
  return (result.rowCount ?? 0) > 0
}

/** The live point of this key, locked until the transaction ends; undefined when there is none. */
export const lockMeasurement = async (
  tx: Queryable,
  metric: string,
  time: Date,
  source: string,
): Promise<{ unit: string; value: number } | undefined> => {
  const result = await query<{ unit: string; value: number }>(
    tx,
    `SELECT value, unit FROM time_series
      WHERE metric = $1 AND time = $2 AND source = $3 AND deleted_at IS NULL
        FOR UPDATE`,
    [metric, time, source],
  )
  return result.rows[0]
}
