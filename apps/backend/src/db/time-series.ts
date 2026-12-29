import type { DataSource, HrZoneSecs, HrZoneThresholds } from '@aurboda/api-spec'

import format from 'pg-format'

import type { Queryable } from './pool.ts'
import type { BucketedMetricData, DailyMetricAggregate, MetricStats, TimeSeriesPoint } from './types.ts'

import { MAX_GAP_SECONDS, SINGLE_SAMPLE_SECONDS } from '../hr-zone-constants.ts'
import {
  aurbodaOnlyMetrics,
  aurbodaOnlySources,
  cumulativeMetrics,
  cumulativeSources,
  isTimeWeightedMetric,
  type MetricType,
  metricUnits,
} from '../schema.ts'
import { dayKey } from '../services/day-keys.ts'
import { buildBucketExpr } from './bucket-expr.ts'
import { query, withUserTransaction } from './connection.ts'
import { querySplitByCumulative } from './cumulative-query.ts'
import { energySourcesFor } from './energy-sources.ts'
import { inWindowsSql, type TimeWindow, windowParams } from './flagged-windows.ts'
import { parseMetricType } from './row-mappers.ts'
import { sampleAggregates, sampleRowsSql } from './time-weighted.ts'

/**
 * Get the source filter for a single metric: the energy sources for the
 * aurboda-only (calorie) metrics, cumulative sources, or all sources (null).
 * Reads of cumulative/derived metrics are restricted to these sources, so a
 * write from any other source would be unqueryable — write paths reuse this,
 * with the default energy sources, to reject such writes (see #802).
 */
export const getSourceFilter = (
  metric: string,
  energySources: DataSource[] = aurbodaOnlySources,
): string[] | null => {
  if (aurbodaOnlyMetrics.includes(metric as MetricType)) return energySources
  if (cumulativeMetrics.includes(metric as MetricType)) return cumulativeSources
  return null
}

/**
 * The source filter a read of `metric` uses for this user: `getSourceFilter` with the given energy sources,
 * or else those of the user's `energy_source` setting.
 */
export const sourceFilterFor = async (
  user: string,
  metric: string,
  energySources?: DataSource[],
): Promise<string[] | null> =>
  getSourceFilter(metric, energySources ?? (await energySourcesFor(user, [metric])))

/**
 * Writes over the live points of the same key. A deleted one stays deleted, so no sync or import brings back
 * what the user removed; `revive_deleted` is for a value the user gives by hand, which takes its place.
 */
export const insertTimeSeries = async (
  db: Queryable | string,
  points: TimeSeriesPoint[],
  { revive_deleted = false }: { revive_deleted?: boolean } = {},
) => {
  if (points.length === 0) return

  // Deduplicate points by (time, metric, source) to avoid PostgreSQL ON CONFLICT error
  // when the same key appears multiple times in a single INSERT
  const deduped = new Map<string, TimeSeriesPoint>()
  for (const p of points) {
    const key = `${p.time.toISOString()}|${p.metric}|${p.source}`
    deduped.set(key, p) // Last value wins
  }

  const values = Array.from(deduped.values()).map((p) => [
    p.time,
    p.metric,
    p.value,
    p.unit ?? metricUnits[p.metric as MetricType],
    p.source,
  ])

  // `updated_at` defaults to NOW() on insert and moves only when a re-sent
  // point actually changes the value, so it answers "when did this number last
  // change" rather than "when was it last written".
  await query(
    db,
    format(
      `INSERT INTO time_series (time, metric, value, unit, source)
       VALUES %L
       ON CONFLICT (time, metric, source) DO UPDATE SET
         value = EXCLUDED.value,
         updated_at = CASE
           WHEN time_series.value IS DISTINCT FROM EXCLUDED.value OR time_series.deleted_at IS NOT NULL THEN NOW()
           ELSE time_series.updated_at
         END
         ${revive_deleted ? ', unit = EXCLUDED.unit, deleted_at = NULL' : 'WHERE time_series.deleted_at IS NULL'}`,
      values,
    ),
  )
}

export const getTimeSeries = async (
  user: string,
  metric: string,
  start: Date,
  end: Date,
  energySources?: DataSource[],
): Promise<[Date, number][]> => {
  const sources = await sourceFilterFor(user, metric, energySources)

  const result = await query(
    user,
    sources
      ? `SELECT time, value FROM time_series
       WHERE metric = $1 AND time >= $2 AND time <= $3 AND deleted_at IS NULL
         AND source = ANY($4)
       ORDER BY time`
      : `SELECT time, value FROM time_series
       WHERE metric = $1 AND time >= $2 AND time <= $3 AND deleted_at IS NULL
       ORDER BY time`,
    sources ? [metric, start, end, sources] : [metric, start, end],
  )

  return result.rows.map((row) => [new Date(row.time), row.value])
}

/**
 * `getTimeSeries`'s points averaged per `binMinutes` bin, the SQL counterpart of `binSeries`: bins
 * aligned to the epoch, keyed by their start in epoch milliseconds, ascending. A whole-millisecond
 * bin puts a microsecond timestamp where `binSeries` puts the millisecond the driver truncates it to.
 * `date_bin` rather than `floor(extract(epoch …))`: numeric arithmetic per row is several times slower.
 */
export const getBinnedTimeSeries = async (
  user: string,
  metric: string,
  start: Date,
  end: Date,
  binMinutes: number,
  energySources?: DataSource[],
): Promise<{ times: number[]; values: number[] }> => {
  const sources = await sourceFilterFor(user, metric, energySources)
  const result = await query<{ bin: number; value: number }>(
    user,
    `SELECT (extract(epoch FROM bin) * 1000)::float8 AS bin, value
       FROM (
         SELECT date_bin($4::interval, time, 'epoch'::timestamptz) AS bin, avg(value) AS value
           FROM time_series
          WHERE metric = $1 AND time >= $2 AND time <= $3 AND deleted_at IS NULL
            ${sources ? 'AND source = ANY($5)' : ''}
          GROUP BY 1
       ) bins
      ORDER BY 1`,
    sources
      ? [metric, start, end, `${binMinutes} minutes`, sources]
      : [metric, start, end, `${binMinutes} minutes`],
  )
  return { times: result.rows.map((row) => row.bin), values: result.rows.map((row) => row.value) }
}

/** Whether `getTimeSeries` would return any point for the metric in the window. */
export const hasTimeSeries = async (
  user: string,
  metric: string,
  start: Date,
  end: Date,
  energySources?: DataSource[],
): Promise<boolean> => {
  const sources = await sourceFilterFor(user, metric, energySources)
  const result = await query<{ exists: boolean }>(
    user,
    `SELECT EXISTS (
       SELECT 1 FROM time_series
       WHERE metric = $1 AND time >= $2 AND time <= $3 AND deleted_at IS NULL
         ${sources ? 'AND source = ANY($4)' : ''}
     ) AS exists`,
    sources ? [metric, start, end, sources] : [metric, start, end],
  )
  return result.rows[0]?.exists === true
}

export const getTimeSeriesWithSource = async (
  user: string,
  metric: string,
  start: Date,
  end: Date,
  energySources?: DataSource[],
): Promise<{ time: Date; value: number; source: string }[]> => {
  const sources = await sourceFilterFor(user, metric, energySources)

  const result = await query(
    user,
    sources
      ? `SELECT time, value, source FROM time_series
       WHERE metric = $1 AND time >= $2 AND time <= $3 AND deleted_at IS NULL
         AND source = ANY($4)
       ORDER BY time`
      : `SELECT time, value, source FROM time_series
       WHERE metric = $1 AND time >= $2 AND time <= $3 AND deleted_at IS NULL
       ORDER BY time`,
    sources ? [metric, start, end, sources] : [metric, start, end],
  )

  return result.rows.map((row) => ({ source: row.source, time: new Date(row.time), value: row.value }))
}

/** Get time series data for a specific metric and source, bypassing the cumulative source filter. */
export const getTimeSeriesBySource = async (
  user: string,
  metric: string,
  source: string,
  start: Date,
  end: Date,
): Promise<[Date, number][]> => {
  const result = await query(
    user,
    `SELECT time, value FROM time_series
     WHERE metric = $1 AND source = $2 AND time >= $3 AND time <= $4 AND deleted_at IS NULL
     ORDER BY time`,
    [metric, source, start, end],
  )
  return result.rows.map((row) => [new Date(row.time), row.value])
}

/**
 * Get the sum of a metric across ALL sources for a date range.
 * This is a last-resort fallback for cumulative metrics when no aggregate data exists.
 * Note: may double-count if multiple apps contributed to Health Connect.
 */
export const getRawDailySum = async (
  user: string,
  metric: string,
  start: Date,
  end: Date,
): Promise<number> => {
  const result = await query(
    user,
    `SELECT COALESCE(SUM(value), 0) as total FROM time_series
     WHERE metric = $1 AND time >= $2 AND time <= $3 AND deleted_at IS NULL`,
    [metric, start, end],
  )
  return Number(result.rows[0].total)
}

export const getRawDailySums = async (
  user: string,
  metric: string,
  start: Date,
  end: Date,
  tz = 'UTC',
): Promise<{ date: string; sum: number }[]> => {
  const result = await query(
    user,
    `SELECT date_trunc('day', time, $4::text) AS day, SUM(value) AS sum FROM time_series
     WHERE metric = $1 AND time >= $2 AND time <= $3 AND deleted_at IS NULL
     GROUP BY 1 ORDER BY 1`,
    [metric, start, end, tz],
  )
  return result.rows.map((row) => ({
    date: dayKey(row.day as Date, tz),
    sum: Number(row.sum),
  }))
}

export interface TimeSeriesEntry {
  metric: string
  time: Date
  value: number
  unit: string
  source: string
}

/** Supports built-in and custom metric names. */
export const getTimeSeriesEntriesMultiMetric = async (
  user: string,
  metrics: string[],
  start: Date,
  end: Date,
): Promise<TimeSeriesEntry[]> => {
  if (metrics.length === 0) return []

  const result = await query(
    user,
    `SELECT time, metric, value, unit, source FROM time_series
     WHERE metric = ANY($1) AND time >= $2 AND time <= $3 AND deleted_at IS NULL
     ORDER BY metric, time`,
    [metrics, start, end],
  )

  return result.rows.map((row) => ({
    metric: row.metric as string,
    source: row.source as string,
    time: new Date(row.time),
    unit: row.unit as string,
    value: row.value as number,
  }))
}

/**
 * Get the latest (most recent, regardless of age) value for each metric.
 * Returns one entry per metric that has any data; metrics with no data are absent.
 */
export const getLatestMetricValuesMulti = async (
  user: string,
  metrics: string[],
): Promise<Map<string, { time: Date; value: number; unit: string; source: string }>> => {
  const map = new Map<string, { time: Date; value: number; unit: string; source: string }>()
  if (metrics.length === 0) return map

  const result = await query(
    user,
    `SELECT DISTINCT ON (metric) metric, time, value, unit, source
     FROM time_series
     WHERE metric = ANY($1) AND deleted_at IS NULL
     ORDER BY metric, time DESC`,
    [metrics],
  )

  for (const row of result.rows) {
    map.set(row.metric as string, {
      source: row.source as string,
      time: new Date(row.time),
      unit: row.unit as string,
      value: row.value as number,
    })
  }
  return map
}

export const getTimeSeriesMultiMetric = async (
  user: string,
  metrics: MetricType[],
  start: Date,
  end: Date,
  energySources?: DataSource[],
): Promise<Partial<Record<MetricType, [Date, number][]>>> => {
  if (metrics.length === 0) return {}

  const rows = await querySplitByCumulative<{ metric: string; time: Date; value: number }>({
    cumulativeExtraParams: [cumulativeSources],
    energySources: energySources ?? (await energySourcesFor(user, metrics)),
    mapRow: (row) => ({ metric: row.metric as string, time: new Date(row.time), value: row.value as number }),
    metrics,
    params: [start, end],
    queryFn: (sql, params) => query(user, sql, params),
    sqlCumulative: `SELECT time, metric, value FROM time_series
       WHERE metric = ANY($1) AND time >= $2 AND time <= $3 AND deleted_at IS NULL
         AND source = ANY($4)
       ORDER BY metric, time`,
    sqlNonCumulative: `SELECT time, metric, value FROM time_series
       WHERE metric = ANY($1) AND time >= $2 AND time <= $3 AND deleted_at IS NULL
       ORDER BY metric, time`,
  })

  const data: Partial<Record<MetricType, [Date, number][]>> = {}
  for (const row of rows) {
    const metric = row.metric as MetricType
    const list = data[metric] ?? []
    list.push([row.time, row.value])
    data[metric] = list
  }
  return data
}

/** With `outside`, the samples inside those windows are left out. */
export const getTimeSeriesStats = async (
  user: string,
  metrics: string[],
  start: Date,
  end: Date,
  outside: TimeWindow[] = [],
  energySources?: DataSource[],
): Promise<MetricStats[]> => {
  if (metrics.length === 0) return []
  const params: unknown[] = outside.length > 0 ? [start, end, ...windowParams(outside)] : [start, end]
  const outsideSql = outside.length > 0 ? ` AND NOT ${inWindowsSql('$4', '$5')}` : ''

  const statsSql = (sourceFilter: string, timeWeighted = false) => {
    const agg = sampleAggregates(timeWeighted)
    return `SELECT
         metric,
         ${agg.count} as count,
         ${agg.min} as min,
         ${agg.max} as max,
         ${agg.avg} as avg,
         ${agg.stddev} as stddev,
         ${agg.unit} as unit
       FROM ${sampleRowsSql({
         keys: [{ as: 'metric', expr: 'metric' }],
         timeWeighted,
         where: `metric = ANY($1) AND time >= $2 AND time <= $3 AND deleted_at IS NULL${outsideSql}${sourceFilter}`,
       })} s
       GROUP BY metric
       ORDER BY metric`
  }

  const mapRow = (row: { [key: string]: unknown }): MetricStats => ({
    avg: row.avg !== null ? Number(row.avg) : 0,
    count: row.count as number,
    max: row.max !== null ? Number(row.max) : 0,
    metric: row.metric as string,
    min: row.min !== null ? Number(row.min) : 0,
    stddev: row.stddev !== null ? Number(row.stddev) : 0,
    unit: row.unit as string,
  })

  const results = await querySplitByCumulative<MetricStats>({
    cumulativeExtraParams: [cumulativeSources],
    energySources: energySources ?? (await energySourcesFor(user, metrics)),
    mapRow,
    metrics,
    params,
    queryFn: (sql, queryParams) => query(user, sql, queryParams),
    sqlCumulative: statsSql(`\n         AND source = ANY($${params.length + 2})`),
    sqlNonCumulative: statsSql(''),
    sqlTimeWeighted: statsSql('', true),
  })

  return results.sort((a, b) => a.metric.localeCompare(b.metric))
}

/** One source's samples only, so the trusted-source restriction of cumulative metrics does not apply. */
const dailyAggregatesFromSource = async (
  user: string,
  metrics: string[],
  params: unknown[],
  dailySql: (sourceFilter: string, timeWeighted?: boolean) => string,
  mapRow: (row: { [key: string]: unknown }) => DailyMetricAggregate,
): Promise<DailyMetricAggregate[]> => {
  const timeWeighted = metrics.filter(isTimeWeightedMetric)
  const plain = metrics.filter((m) => !timeWeighted.includes(m))
  const sourceFilter = '\n         AND source = $5'
  const groups = [
    { list: timeWeighted, sql: dailySql(sourceFilter, true) },
    { list: plain, sql: dailySql(sourceFilter) },
  ].filter((g) => g.list.length > 0)
  const results = await Promise.all(groups.map((g) => query(user, g.sql, [g.list, ...params])))
  return results.flatMap((r) => r.rows.map(mapRow))
}

export const getDailyAggregates = async (
  user: string,
  metrics: string[],
  start: Date,
  end: Date,
  tz = 'UTC',
  source?: string,
  energySources?: DataSource[],
): Promise<DailyMetricAggregate[]> => {
  if (metrics.length === 0) return []

  const dailySql = (sourceFilter: string, timeWeighted = false) => {
    const agg = sampleAggregates(timeWeighted)
    return `SELECT date, metric, ${agg.avg} as avg, ${agg.sum} as sum
       FROM ${sampleRowsSql({
         keys: [
           {
             as: 'date',
             expr: "to_char(date_trunc('day', time, $4::text) AT TIME ZONE $4::text, 'YYYY-MM-DD')",
           },
           { as: 'metric', expr: 'metric' },
         ],
         timeWeighted,
         where: `metric = ANY($1) AND time >= $2 AND time <= $3 AND deleted_at IS NULL${sourceFilter}`,
       })} s
       GROUP BY date, metric
       ORDER BY metric, date`
  }

  const mapRow = (row: { [key: string]: unknown }): DailyMetricAggregate => ({
    avg: Number(row.avg),
    date: row.date as string,
    metric: row.metric as string,
    sum: Number(row.sum),
  })

  const results =
    source === undefined
      ? await querySplitByCumulative<DailyMetricAggregate>({
          cumulativeExtraParams: [cumulativeSources],
          energySources: energySources ?? (await energySourcesFor(user, metrics)),
          mapRow,
          metrics,
          params: [start, end, tz],
          queryFn: (sql, params) => query(user, sql, params),
          sqlCumulative: dailySql(`\n         AND source = ANY($5)`),
          sqlNonCumulative: dailySql(''),
          sqlTimeWeighted: dailySql('', true),
        })
      : await dailyAggregatesFromSource(user, metrics, [start, end, tz, source], dailySql, mapRow)

  return results.sort((a, b) => {
    const metricCmp = a.metric.localeCompare(b.metric)
    if (metricCmp !== 0) return metricCmp
    return a.date.localeCompare(b.date)
  })
}

/**
 * The time of the latest sample of `metric` before `before`: from `source` when given, else from the sources its
 * daily figures are read from. Undefined when there is none.
 */
export const getLatestMetricSampleTimeBefore = async (
  user: string,
  metric: string,
  before: Date,
  source?: string,
): Promise<Date | undefined> => {
  const sources = source === undefined ? await sourceFilterFor(user, metric) : [source]
  const result = await query<{ latest: Date | null }>(
    user,
    `SELECT MAX(time) AS latest
       FROM time_series
      WHERE metric = $1 AND time < $2 AND deleted_at IS NULL${sources ? ' AND source = ANY($3)' : ''}`,
    sources ? [metric, before, sources] : [metric, before],
  )
  return result.rows[0]?.latest ?? undefined
}

/** Get the min and max time for a metric (across all sources). Returns null if no data exists. */
export const getMetricTimeRange = async (
  user: string,
  metric: string,
): Promise<{ min: Date; max: Date } | null> => {
  const result = await query(
    user,
    `SELECT MIN(time) as min_time, MAX(time) as max_time FROM time_series WHERE metric = $1 AND deleted_at IS NULL`,
    [metric],
  )
  if (result.rows.length === 0 || result.rows[0].min_time === null) return null
  return { max: new Date(result.rows[0].max_time), min: new Date(result.rows[0].min_time) }
}

export const deleteTimeSeriesPoint = async (
  db: Queryable | string,
  metric: string,
  time: Date,
  source: string,
): Promise<boolean> => {
  const result = await query(
    db,
    `UPDATE time_series SET deleted_at = NOW() WHERE metric = $1 AND time = $2 AND source = $3 AND deleted_at IS NULL`,
    [metric, time, source],
  )
  return (result.rowCount ?? 0) > 0
}

/** Soft-deletes the points of `source` at each metric and time of `points`; answers how many. */
export const deleteTimeSeriesPoints = async (
  user: string,
  source: string,
  points: { metric: string; time: Date }[],
): Promise<number> => {
  if (points.length === 0) return 0
  const result = await query(
    user,
    `UPDATE time_series t SET deleted_at = NOW()
       FROM unnest($2::text[], $3::timestamptz[]) AS p(metric, time)
      WHERE t.source = $1 AND t.metric = p.metric AND t.time = p.time AND t.deleted_at IS NULL`,
    [source, points.map((p) => p.metric), points.map((p) => p.time)],
  )
  return result.rowCount ?? 0
}

/** Soft-deletes the metric's user-created points; resolves to those it deleted. */
export const deleteTimeSeriesMetric = async (
  user: string,
  metric: string,
): Promise<Array<{ source: string; time: Date }>> => {
  const result = await query<{ source: string; time: Date }>(
    user,
    `UPDATE time_series SET deleted_at = NOW()
     WHERE metric = $1 AND source IN ('manual', 'aurboda', 'aurboda_gap_fill') AND deleted_at IS NULL
     RETURNING source, time`,
    [metric],
  )
  return result.rows.map((row) => ({ source: row.source, time: new Date(row.time) }))
}

/**
 * Hard-delete time_series rows in [start, end) for a given (metric, source).
 *
 * Used by "wipe and rewrite" rebuild paths (e.g. calorie recompute, training-
 * load rebuild) where the caller will immediately re-insert fresh rows. We
 * cannot soft-delete here: `insertTimeSeries`' ON CONFLICT clause has a
 * `WHERE deleted_at IS NULL` filter (to preserve user-initiated tombstones
 * against background re-syncs), which means a soft-deleted row would block
 * the re-insert from writing the new value — the row stays invisible.
 * A real DELETE removes the row so the subsequent INSERT lands cleanly.
 *
 * For single-row user-initiated deletes (e.g. `deleteMetric`), keep using
 * soft-delete: that path's intent is to preserve the tombstone.
 */
export const deleteTimeSeriesBySource = async (
  user: string,
  metric: string,
  source: string,
  start: Date,
  end: Date,
): Promise<number> => {
  const result = await query(
    user,
    `DELETE FROM time_series WHERE metric = $1 AND source = $2 AND time >= $3 AND time < $4`,
    [metric, source, start, end],
  )
  return result.rowCount ?? 0
}

/**
 * Writes the points over the samples an earlier sync of the same recording left: the source's
 * live samples of the points' metrics in [start, end] are hard-deleted (a tombstone stays) and
 * the points inserted, in one transaction.
 */
export const replaceTimeSeriesInWindow = async (
  user: string,
  source: string,
  points: TimeSeriesPoint[],
  start: Date,
  end: Date,
): Promise<number> =>
  withUserTransaction(user, async (tx) => {
    const metrics = [...new Set(points.map((p) => p.metric))]
    const deleted = await query(
      tx,
      `DELETE FROM time_series
       WHERE source = $1 AND metric = ANY($2::text[]) AND time >= $3 AND time <= $4 AND deleted_at IS NULL`,
      [source, metrics, start, end],
    )
    await insertTimeSeries(tx, points)
    return deleted.rowCount ?? 0
  })

export interface ReconcileOptions {
  range?: { start: Date; end: Date }
  keep_deleted?: boolean
}

/**
 * Makes the stored rows of `source` and `metrics` exactly `points`, in one transaction: rows not among the points,
 * and soft-deleted ones, are hard-deleted; new points and points whose value differs are written. Unchanged rows are
 * left alone, so their `updated_at` still says when the number last changed. With `range`, only the stored rows with
 * `start <= time < end` are considered, so the points should lie in it too. With `keep_deleted`, a soft-deleted row
 * that is among the points stays as it is, so a value the user deleted is not written again.
 */
export const reconcileTimeSeries = async (
  user: string,
  source: string,
  metrics: readonly string[],
  points: TimeSeriesPoint[],
  { keep_deleted = false, range }: ReconcileOptions = {},
): Promise<{ removed: number; written: number }> =>
  withUserTransaction(user, async (tx) => {
    const keyOf = (time: Date, metric: string) => `${time.getTime()}|${metric}`
    const wanted = new Map(points.map((p) => [keyOf(p.time, p.metric), p]))
    const existing = await query<{ deleted: boolean; metric: string; time: Date; value: number }>(
      tx,
      `SELECT time, metric, value, deleted_at IS NOT NULL AS deleted FROM time_series
        WHERE source = $1 AND metric = ANY($2::text[])${range ? ' AND time >= $3 AND time < $4' : ''}`,
      range ? [source, metrics, range.start, range.end] : [source, metrics],
    )
    const live = new Map<string, number>()
    const keptDeleted = new Set<string>()
    const stale: { metric: string; time: Date }[] = []
    for (const row of existing.rows) {
      const time = new Date(row.time)
      const key = keyOf(time, row.metric)
      if (row.deleted && keep_deleted && wanted.has(key)) keptDeleted.add(key)
      else if (row.deleted || !wanted.has(key)) stale.push({ metric: row.metric, time })
      else live.set(key, row.value)
    }
    if (stale.length > 0) {
      await query(
        tx,
        `DELETE FROM time_series
          WHERE source = $1
            AND (time, metric) IN (SELECT * FROM unnest($2::timestamptz[], $3::text[]))`,
        [source, stale.map((s) => s.time), stale.map((s) => s.metric)],
      )
    }
    const changed = [...wanted].flatMap(([key, p]) =>
      keptDeleted.has(key) || live.get(key) === p.value ? [] : [p],
    )
    await insertTimeSeries(tx, changed)
    return { removed: stale.length, written: changed.length }
  })

export interface ImportWriteCounts {
  written: number
  /** Points not written because Aurboda has them already (or deleted them here). */
  already: number
}

const IMPORT_BATCH_SIZE = 5000

const keyOf = (p: TimeSeriesPoint): string => `${p.time.getTime()}|${p.metric}|${p.source}`

const lastPerKey = (points: TimeSeriesPoint[]): TimeSeriesPoint[] => [
  ...new Map(points.map((p) => [keyOf(p), p])).values(),
]

const firstPerKey = (points: TimeSeriesPoint[]): TimeSeriesPoint[] => [
  ...new Map(points.toReversed().map((p) => [keyOf(p), p])).values(),
]

const greatestPerKey = (points: TimeSeriesPoint[]): TimeSeriesPoint[] => {
  const greatest = new Map<string, TimeSeriesPoint>()
  for (const p of points) {
    const existing = greatest.get(keyOf(p))
    if (!existing || existing.value < p.value) greatest.set(keyOf(p), p)
  }
  return [...greatest.values()]
}

type CountedWriteMode = 'first' | 'upsert' | 'greater'

const uniqueFor: Record<CountedWriteMode, (points: TimeSeriesPoint[]) => TimeSeriesPoint[]> = {
  first: firstPerKey,
  greater: greatestPerKey,
  upsert: lastPerKey,
}

// A scalar subquery rather than NOT EXISTS: the planner turns NOT EXISTS into an anti-join, which it may hash on the
// metric alone and so compare every point with every stored point of the metric; this stays one index probe per point.
const EQUAL_IN_OTHER_SOURCE = `(
         SELECT true FROM time_series t
          WHERE t.metric = i.m
            AND t.time BETWEEN i.t - interval '1 second' AND i.t + interval '1 second'
            AND t.source <> i.s
            AND t.deleted_at IS NULL
            AND abs(t.value - i.v) <= greatest(0.5, 0.005 * abs(i.v))
          LIMIT 1
       ) IS NULL`

const UPSERT_CHANGED = `DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
       WHERE time_series.deleted_at IS NULL AND time_series.value IS DISTINCT FROM EXCLUDED.value`

const UPSERT_GREATER = `DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()
       WHERE time_series.deleted_at IS NULL AND (time_series.value IS NULL OR time_series.value < EXCLUDED.value)`

const ON_CONFLICT: Record<CountedWriteMode, string> = {
  first: 'DO NOTHING',
  greater: UPSERT_GREATER,
  upsert: UPSERT_CHANGED,
}

/**
 * `first`: a point its source already has at that time (live or deleted) is left alone, as is one another source
 * has within a second with an equal value. `upsert`: as `insertTimeSeries`, except that a stored row with the same
 * value, or deleted here, is left alone. `greater`: as `upsert`, except that only a stored row of a lower value is
 * raised. Either way what is left alone counts as already there.
 */
const writeTimeSeriesCounted = async (
  db: Queryable | string,
  points: TimeSeriesPoint[],
  mode: CountedWriteMode,
): Promise<ImportWriteCounts> => {
  const unique = uniqueFor[mode](points)
  let written = 0
  for (let i = 0; i < unique.length; i += IMPORT_BATCH_SIZE) {
    const batch = unique.slice(i, i + IMPORT_BATCH_SIZE)
    const result = await query(
      db,
      `INSERT INTO time_series (time, metric, value, unit, source)
       SELECT i.t, i.m, i.v, i.u, i.s
         FROM unnest($1::timestamptz[], $2::text[], $3::float8[], $4::text[], $5::text[]) AS i(t, m, v, u, s)
        WHERE ${mode === 'first' ? EQUAL_IN_OTHER_SOURCE : 'true'}
       ON CONFLICT (time, metric, source) ${ON_CONFLICT[mode]}
       RETURNING 1`,
      [
        batch.map((p) => p.time),
        batch.map((p) => p.metric),
        batch.map((p) => p.value),
        batch.map((p) => p.unit ?? metricUnits[p.metric as MetricType]),
        batch.map((p) => p.source),
      ],
    )
    written += result.rowCount ?? 0
  }
  return { already: unique.length - written, written }
}

/**
 * Writes imported points that are not in Aurboda yet, the first to arrive winning. A point is left out when its
 * source already has a point of the metric at that time (live, or deleted here), whatever its value: several streams
 * of one source may disagree about a second, and keeping the first makes an import run again change nothing. It is
 * also left out when a live point of the metric from another source lies within a second of it with a value at
 * most 0.5 (or 0.5 %) away, so a copy of data synced directly is not stored twice. Both count as already there.
 */
export const insertTimeSeriesSkippingEqual = (
  db: Queryable | string,
  points: TimeSeriesPoint[],
): Promise<ImportWriteCounts> => writeTimeSeriesCounted(db, points, 'first')

/** `insertTimeSeries` that counts what it wrote: a point equal to its stored row, or deleted here, is left alone. */
export const insertTimeSeriesCounted = (
  db: Queryable | string,
  points: TimeSeriesPoint[],
): Promise<ImportWriteCounts> => writeTimeSeriesCounted(db, points, 'upsert')

/**
 * `insertTimeSeriesCounted` where a stored row of the same metric, source and time keeps the greater value, so
 * points written in any order end the same, and a lower or equal point counts as already there.
 */
export const insertTimeSeriesKeepingGreater = (
  db: Queryable | string,
  points: TimeSeriesPoint[],
): Promise<ImportWriteCounts> => writeTimeSeriesCounted(db, points, 'greater')

export interface MetricWindow {
  metric: string
  start: Date
  /** Inclusive. */
  end: Date
}

/** For each window, which of `sources` have a live point of its metric in it; one index probe per window and source. */
export const findSourcesInWindows = async (
  db: Queryable | string,
  windows: MetricWindow[],
  sources: string[],
): Promise<Set<string>[]> => {
  const found = windows.map(() => new Set<string>())
  if (windows.length === 0 || sources.length === 0) return found
  const result = await query<{ n: string; source: string }>(
    db,
    `SELECT w.n, s.source
       FROM unnest($1::text[], $2::timestamptz[], $3::timestamptz[]) WITH ORDINALITY AS w(metric, start_at, end_at, n)
      CROSS JOIN unnest($4::text[]) AS s(source)
      WHERE (
        SELECT true FROM time_series t
         WHERE t.metric = w.metric AND t.source = s.source
           AND t.time >= w.start_at AND t.time <= w.end_at AND t.deleted_at IS NULL
         LIMIT 1
      )`,
    [windows.map((w) => w.metric), windows.map((w) => w.start), windows.map((w) => w.end), sources],
  )
  for (const row of result.rows) found[Number(row.n) - 1].add(row.source)
  return found
}

/**
 * Soft-deletes the live points of `source` in each window (of the window's metric), except those at the time and
 * metric of a point in `keep`; answers how many.
 */
export const softDeleteTimeSeriesInWindows = async (
  db: Queryable | string,
  source: string,
  windows: MetricWindow[],
  keep: { time: Date; metric: string }[] = [],
): Promise<number> => {
  if (windows.length === 0) return 0
  const result = await query(
    db,
    `UPDATE time_series t SET deleted_at = NOW()
       FROM unnest($2::text[], $3::timestamptz[], $4::timestamptz[]) AS w(metric, start_at, end_at)
      WHERE t.source = $1 AND t.metric = w.metric
        AND t.time >= w.start_at AND t.time <= w.end_at AND t.deleted_at IS NULL
        AND (t.time, t.metric) NOT IN (SELECT * FROM unnest($5::timestamptz[], $6::text[]))`,
    [
      source,
      windows.map((w) => w.metric),
      windows.map((w) => w.start),
      windows.map((w) => w.end),
      keep.map((p) => p.time),
      keep.map((p) => p.metric),
    ],
  )
  return result.rowCount ?? 0
}

/**
 * Runs `fn` in a transaction holding the user's time series import lock, so imports that decide what to write from
 * what is stored (e.g. a day another import already covers) do not interleave.
 */
export const withTimeSeriesImportLock = <T>(user: string, fn: (tx: Queryable) => Promise<T>): Promise<T> =>
  withUserTransaction(user, async (tx) => {
    await query(tx, `SELECT pg_advisory_xact_lock(hashtext('time_series_import'))`)
    return fn(tx)
  })

export const getTimeSeriesBucketed = async (
  user: string,
  metrics: MetricType[],
  start: Date,
  end: Date,
  interval: string,
  tz: string = 'UTC',
  outside: TimeWindow[] = [],
  energySources?: DataSource[],
): Promise<BucketedMetricData[]> => {
  if (metrics.length === 0) return []
  const params: unknown[] =
    outside.length > 0 ? [start, end, interval, tz, ...windowParams(outside)] : [start, end, interval, tz]
  const outsideSql = outside.length > 0 ? ` AND NOT ${inWindowsSql('$6', '$7')}` : ''

  // For timezone-aware bucketing, convert timestamps to local time before binning,
  // then convert back. This ensures daily buckets align to local midnight (and
  // handles DST correctly — spring-forward days are 23h, fall-back days are 25h).
  // Time-weighting bins share the buckets' origin so they nest inside them, and a bucket of
  // 5 minutes or less is its own single bin, which leaves its mean the plain one.
  const bucketedSql = (sourceFilter: string, timeWeighted = false) => {
    const agg = sampleAggregates(timeWeighted)
    return `SELECT
       bucket_local AT TIME ZONE $5 as bucket_start,
       metric,
       ${agg.avg} as avg,
       ${agg.min} as min,
       ${agg.max} as max,
       ${agg.sum} as sum,
       ${agg.count} as count,
       ${agg.first_time} as first_time,
       ${agg.last_time} as last_time
     FROM ${sampleRowsSql({
       bin: "date_bin(LEAST($4::interval, '5 minutes'), time AT TIME ZONE $5, ($2 AT TIME ZONE $5)::timestamp)",
       keys: [
         {
           as: 'bucket_local',
           expr: 'date_bin($4::interval, time AT TIME ZONE $5, ($2 AT TIME ZONE $5)::timestamp)',
         },
         { as: 'metric', expr: 'metric' },
       ],
       timeWeighted,
       where: `metric = ANY($1) AND time >= $2 AND time < $3 AND deleted_at IS NULL${outsideSql}${sourceFilter}`,
     })} s
     GROUP BY bucket_local, metric
     ORDER BY bucket_local, metric`
  }

  const mapRow = (row: { [key: string]: unknown }): BucketedMetricData => ({
    avg: row.avg !== null ? Number(row.avg) : 0,
    bucket_start: new Date(row.bucket_start as string),
    count: row.count as number,
    first_time: new Date(row.first_time as string),
    last_time: new Date(row.last_time as string),
    max: row.max !== null ? Number(row.max) : 0,
    metric: parseMetricType(row.metric as string),
    min: row.min !== null ? Number(row.min) : 0,
    sum: row.sum !== null ? Number(row.sum) : 0,
  })

  const results = await querySplitByCumulative<BucketedMetricData>({
    cumulativeExtraParams: [cumulativeSources],
    energySources: energySources ?? (await energySourcesFor(user, metrics)),
    mapRow,
    metrics,
    params,
    queryFn: (sql, queryParams) => query(user, sql, queryParams),
    sqlCumulative: bucketedSql(`\n     AND source = ANY($${params.length + 2})`),
    sqlNonCumulative: bucketedSql(''),
    sqlTimeWeighted: bucketedSql('', true),
  })

  return results.sort((a, b) => a.bucket_start.getTime() - b.bucket_start.getTime())
}

export const getDistinctMetrics = async (user: string, start: Date, end: Date): Promise<string[]> => {
  const result = await query(
    user,
    'SELECT DISTINCT metric FROM time_series WHERE time >= $1 AND time < $2 AND deleted_at IS NULL',
    [start, end],
  )
  return result.rows.map((row) => row.metric as string).sort()
}

/**
 * Live points per metric and UTC day in `[start, end]`, across all sources, with the number of
 * distinct 15-minute slots (epoch-aligned) that hold at least one of them.
 */
export const getDailySampleCounts = async (
  user: string,
  start: Date,
  end: Date,
): Promise<{ metric: string; day: string; count: number; quarter_hours: number }[]> => {
  const result = await query<{ metric: string; day: string; count: number; quarter_hours: number }>(
    user,
    `SELECT metric, to_char(date_trunc('day', time AT TIME ZONE 'UTC'), 'YYYY-MM-DD') AS day,
            COUNT(*)::integer AS count,
            COUNT(DISTINCT floor(extract(epoch from time) / 900))::integer AS quarter_hours
       FROM time_series
      WHERE time >= $1 AND time <= $2 AND deleted_at IS NULL
      GROUP BY metric, day`,
    [start, end],
  )
  return result.rows.map(({ count, day, metric, quarter_hours }) => ({ count, day, metric, quarter_hours }))
}

/** Most recent value of `metric` in `[since, now]`, or undefined when there is none. */
export const getLatestTimeSeriesValue = async (
  user: string,
  metric: string,
  since: Date,
  energySources?: DataSource[],
): Promise<number | undefined> => {
  const sources = await sourceFilterFor(user, metric, energySources)
  const params: unknown[] = [metric, since, new Date()]
  if (sources) params.push(sources)

  const result = await query(
    user,
    `SELECT value FROM time_series
     WHERE metric = $1 AND time >= $2 AND time <= $3 AND deleted_at IS NULL${sources ? ' AND source = ANY($4)' : ''}
     ORDER BY time DESC
     LIMIT 1`,
    params,
  )
  return result.rows.length > 0 ? (result.rows[0].value as number) : undefined
}

/**
 * The `time_series` rows inside each window of a preceding `unnest(…) AS w(…, s, e, …)`, as `ts`.
 * Written as a plain range join, the planner can't see how narrow the windows are: it estimates a
 * sizeable share of the table per window and picks one scan over every sample of the metric, each
 * checked against every window (seconds on a year of heart rate, even for two windows). The lateral
 * subquery makes it an index range scan per window; OFFSET 0 keeps it from being flattened back
 * into the join.
 */
const samplesPerWindow = (conditions: string): string =>
  `CROSS JOIN LATERAL (
         SELECT time, source, value
           FROM time_series
          WHERE ${conditions}
         OFFSET 0
       ) ts`

/**
 * Runs a `samplesPerWindow` query with JIT off. The planner still overestimates each window
 * (it assumes a fixed share of the table), and the inflated cost switches JIT compilation on, which
 * for these short index range scans takes longer than the query itself.
 */
const queryWindowSamples = (user: string, sql: string, params: unknown[]) =>
  withUserTransaction(user, async (tx) => {
    await query(tx, 'SET LOCAL jit = off')
    return query(tx, sql, params)
  })

/**
 * Per-window equivalent of `getTimeSeriesBucketed(user, [metric], w.start, w.end, interval)`'s
 * `[bucket_start, avg]` series (UTC bins anchored at each window's start), in one query.
 * The result is index-aligned with `windows`.
 */
export const getTimeSeriesBucketedAvgForWindows = async (
  user: string,
  metric: string,
  windows: { start: Date; end: Date }[],
  interval: string,
): Promise<[Date, number][][]> => {
  if (windows.length === 0) return []

  const sources = getSourceFilter(metric)
  const params: unknown[] = [windows.map((w) => w.start), windows.map((w) => w.end), metric, interval]
  if (sources) params.push(sources)

  const result = await queryWindowSamples(
    user,
    `SELECT w.i::int AS i,
            date_bin($4::interval, ts.time AT TIME ZONE 'UTC', (w.s AT TIME ZONE 'UTC')::timestamp)
              AT TIME ZONE 'UTC' AS bucket_start,
            AVG(ts.value) AS avg
       FROM unnest($1::timestamptz[], $2::timestamptz[]) WITH ORDINALITY AS w(s, e, i)
       ${samplesPerWindow(`metric = $3 AND time >= w.s AND time < w.e AND deleted_at IS NULL${sources ? ' AND source = ANY($5)' : ''}`)}
      GROUP BY w.i, bucket_start
      ORDER BY w.i, bucket_start`,
    params,
  )

  return bucketSeries(windows, result.rows)
}

const bucketSeries = (windows: unknown[], rows: Record<string, unknown>[]): [Date, number][][] => {
  const series: [Date, number][][] = windows.map(() => [])
  for (const row of rows) {
    series[(row.i as number) - 1].push([new Date(row.bucket_start as string), Number(row.avg)])
  }
  return series
}

/**
 * `getTimeSeriesBucketedAvgForWindows` from one source per window: the one with the most samples in it (ties to the
 * alphabetically first), so two devices recording together are not averaged into each other.
 */
export const getDensestSourceBucketedAvgForWindows = async (
  user: string,
  metric: string,
  windows: { start: Date; end: Date }[],
  interval: string,
): Promise<[Date, number][][]> => {
  if (windows.length === 0) return []

  const sources = getSourceFilter(metric)
  const params: unknown[] = [windows.map((w) => w.start), windows.map((w) => w.end), metric, interval]
  if (sources) params.push(sources)

  const result = await queryWindowSamples(
    user,
    `WITH samples AS (
       SELECT w.i, w.s, ts.time, ts.source, ts.value
         FROM unnest($1::timestamptz[], $2::timestamptz[]) WITH ORDINALITY AS w(s, e, i)
         ${samplesPerWindow(`metric = $3 AND time >= w.s AND time < w.e AND deleted_at IS NULL${sources ? ' AND source = ANY($5)' : ''}`)}
     ),
     densest AS (
       SELECT DISTINCT ON (i) i, source
         FROM samples
        GROUP BY i, source
        ORDER BY i, count(*) DESC, source
     )
     SELECT s.i::int AS i,
            date_bin($4::interval, s.time AT TIME ZONE 'UTC', (s.s AT TIME ZONE 'UTC')::timestamp)
              AT TIME ZONE 'UTC' AS bucket_start,
            AVG(s.value) AS avg
       FROM samples s
       JOIN densest d ON d.i = s.i AND d.source = s.source
      GROUP BY s.i, bucket_start
      ORDER BY s.i, bucket_start`,
    params,
  )

  return bucketSeries(windows, result.rows)
}

/** The start of each time's chart bucket, index-aligned with `times`. */
export const getTimeBucketStarts = async (
  user: string,
  times: Date[],
  bucketSize: string,
  tz = 'UTC',
): Promise<Date[]> => {
  if (times.length === 0) return []
  const bucket = buildBucketExpr(bucketSize, 't.time', 1, tz)
  const result = await query<{ bucket_start: Date }>(
    user,
    `SELECT ${bucket.expr} AS bucket_start
       FROM unnest($${bucket.params.length + 1}::timestamptz[]) WITH ORDINALITY AS t(time, i)
      ORDER BY t.i`,
    [...bucket.params, times],
  )
  return result.rows.map((row) => row.bucket_start)
}

export type HrZoneBucket = 'none' | '1m' | '5m' | '15m' | '1h' | '1d' | '1w' | '1M'

/**
 * Calendar units and hours truncate in the zone bound at `tz` (a placeholder such as `$11`),
 * whatever the session TimeZone. Sub-hour bins count from 2000-01-01Z: every current offset is a
 * whole number of quarter hours, so they already fall on local clock boundaries. Plain strings take
 * no zone, so no zone parameter is bound for them (an unused placeholder's type is undeterminable).
 */
const hrZoneBucketExprs: Record<HrZoneBucket, ((tz: string) => string) | string> = {
  '15m': "date_bin('15 minutes', time, '2000-01-01T00:00:00Z'::timestamptz)",
  '1M': (tz) => `date_trunc('month', time, ${tz}::text)`,
  '1d': (tz) => `date_trunc('day', time, ${tz}::text)`,
  '1h': (tz) => `date_trunc('hour', time, ${tz}::text)`,
  '1m': "date_bin('1 minute', time, '2000-01-01T00:00:00Z'::timestamptz)",
  '1w': (tz) => `date_trunc('week', time, ${tz}::text)`,
  '5m': "date_bin('5 minutes', time, '2000-01-01T00:00:00Z'::timestamptz)",
  none: 'NULL::timestamptz',
}

/**
 * Zone seconds per `b` over a preceding `hr(b, time, source, value)` CTE, the SQL counterpart of
 * `computeHrZoneSecs`: each sample counts the gap to the next one (capped at MAX_GAP_SECONDS, $3),
 * the last one the mean of those gaps, a lone sample SINGLE_SAMPLE_SECONDS ($4). $5–$9 are the
 * zone 1–5 thresholds. LEAST ignores NULLs, so the last sample's missing gap has to stay NULL
 * explicitly for AVG to skip it.
 */
const HR_ZONE_SECS_BY_B = `s AS (
       SELECT b, value,
              CASE WHEN lead(time) OVER w IS NULL THEN NULL
                   ELSE LEAST(EXTRACT(EPOCH FROM (lead(time) OVER w - time))::float8, $3::float8)
              END AS gap
         FROM hr
       WINDOW w AS (PARTITION BY b ORDER BY time, source)
     ), g AS (
       SELECT b, COALESCE(gap, AVG(gap) OVER (PARTITION BY b), $4::float8) AS secs,
              CASE WHEN value >= $9 THEN 5
                   WHEN value >= $8 THEN 4
                   WHEN value >= $7 THEN 3
                   WHEN value >= $6 THEN 2
                   WHEN value >= $5 THEN 1
                   ELSE 0
              END AS zone
         FROM s
     )
     SELECT b, COUNT(*)::int AS sample_count,
            COALESCE(SUM(secs) FILTER (WHERE zone = 0), 0) AS z0,
            COALESCE(SUM(secs) FILTER (WHERE zone = 1), 0) AS z1,
            COALESCE(SUM(secs) FILTER (WHERE zone = 2), 0) AS z2,
            COALESCE(SUM(secs) FILTER (WHERE zone = 3), 0) AS z3,
            COALESCE(SUM(secs) FILTER (WHERE zone = 4), 0) AS z4,
            COALESCE(SUM(secs) FILTER (WHERE zone = 5), 0) AS z5
       FROM g
      GROUP BY b
      ORDER BY b`

const hrZoneParams = (zones: HrZoneThresholds): unknown[] => [
  MAX_GAP_SECONDS,
  SINGLE_SAMPLE_SECONDS,
  zones[1],
  zones[2],
  zones[3],
  zones[4],
  zones[5],
]

const zoneSecsFromRow = (row: Record<string, unknown>): HrZoneSecs => ({
  0: Number(row.z0),
  1: Number(row.z1),
  2: Number(row.z2),
  3: Number(row.z3),
  4: Number(row.z4),
  5: Number(row.z5),
})

/**
 * `computeHrZoneSecs` over the heart_rate samples in `[start, end]`, per bucket. Buckets without
 * samples are absent, so an empty range returns `[]` for every bucket size including 'none'.
 */
export const getHrZoneSecs = async (
  user: string,
  start: Date,
  end: Date,
  zones: HrZoneThresholds,
  bucket: HrZoneBucket = 'none',
  tz = 'UTC',
): Promise<{ bucket_start: Date | null; sample_count: number; secs: HrZoneSecs }[]> => {
  const sources = getSourceFilter('heart_rate')
  const params: unknown[] = [start, end, ...hrZoneParams(zones)]
  if (sources) params.push(sources)
  const bucketExpr = hrZoneBucketExprs[bucket]
  let bucketSql: string
  if (typeof bucketExpr === 'string') {
    bucketSql = bucketExpr
  } else {
    params.push(tz)
    bucketSql = bucketExpr(`$${params.length}`)
  }

  const result = await query(
    user,
    `WITH hr AS (
       SELECT ${bucketSql} AS b, time, source, value
         FROM time_series
        WHERE metric = 'heart_rate' AND time >= $1 AND time <= $2 AND deleted_at IS NULL${sources ? ' AND source = ANY($10)' : ''}
     ), ${HR_ZONE_SECS_BY_B}`,
    params,
  )

  return result.rows.map((row) => ({
    bucket_start: row.b === null ? null : new Date(row.b as string),
    sample_count: row.sample_count as number,
    secs: zoneSecsFromRow(row),
  }))
}

/**
 * `getHrZoneSecs(user, w.start, w.end, zones)` for every window in one query, index-aligned with
 * `windows`; undefined where a window has no samples.
 */
export const getHrZoneSecsForWindows = async (
  user: string,
  windows: { start: Date; end: Date }[],
  zones: HrZoneThresholds,
): Promise<(HrZoneSecs | undefined)[]> => {
  if (windows.length === 0) return []

  const sources = getSourceFilter('heart_rate')
  const params: unknown[] = [windows.map((w) => w.start), windows.map((w) => w.end), ...hrZoneParams(zones)]
  if (sources) params.push(sources)

  const result = await queryWindowSamples(
    user,
    `WITH hr AS (
       SELECT w.i AS b, ts.time, ts.source, ts.value
         FROM unnest($1::timestamptz[], $2::timestamptz[]) WITH ORDINALITY AS w(s, e, i)
         ${samplesPerWindow(`metric = 'heart_rate' AND time >= w.s AND time <= w.e AND deleted_at IS NULL${sources ? ' AND source = ANY($10)' : ''}`)}
     ), ${HR_ZONE_SECS_BY_B}`,
    params,
  )

  const secs: (HrZoneSecs | undefined)[] = windows.map(() => undefined)
  for (const row of result.rows) secs[Number(row.b) - 1] = zoneSecsFromRow(row)
  return secs
}

/** Mean of the `metric` samples in each `[start, end]` window, index-aligned; undefined where a window has none. */
export const getMetricMeansForWindows = async (
  user: string,
  metric: string,
  windows: { start: Date; end: Date }[],
): Promise<(number | undefined)[]> => {
  if (windows.length === 0) return []

  const sources = getSourceFilter(metric)
  const params: unknown[] = [windows.map((w) => w.start), windows.map((w) => w.end), metric]
  if (sources) params.push(sources)

  const result = await queryWindowSamples(
    user,
    `SELECT w.i::int AS i, AVG(ts.value)::float8 AS mean
       FROM unnest($1::timestamptz[], $2::timestamptz[]) WITH ORDINALITY AS w(s, e, i)
       ${samplesPerWindow(`metric = $3 AND time >= w.s AND time <= w.e AND deleted_at IS NULL${sources ? ' AND source = ANY($4)' : ''}`)}
      GROUP BY 1`,
    params,
  )

  const means: (number | undefined)[] = windows.map(() => undefined)
  for (const row of result.rows) means[(row.i as number) - 1] = Number(row.mean)
  return means
}

/**
 * Histogram of the positive `metric` samples in each `[start, end]` window, rounded to whole units
 * (value → sample count), index-aligned with `windows` and empty where a window has none. It is
 * small to transfer, and windows pool by adding counts, so a group's distribution needs no second
 * pass over its samples.
 */
export const getValueHistogramsForWindows = async (
  user: string,
  metric: string,
  windows: { start: Date; end: Date }[],
): Promise<Map<number, number>[]> => {
  if (windows.length === 0) return []

  const sources = getSourceFilter(metric)
  const params: unknown[] = [windows.map((w) => w.start), windows.map((w) => w.end), metric]
  if (sources) params.push(sources)

  // Rounding heart rate to whole bpm is deliberate: fractional sources shift min, max and mean
  // by up to ±0.5 bpm.
  const result = await queryWindowSamples(
    user,
    `SELECT w.i::int AS i, round(ts.value)::int AS v, COUNT(*)::int AS n
       FROM unnest($1::timestamptz[], $2::timestamptz[]) WITH ORDINALITY AS w(s, e, i)
       ${samplesPerWindow(`metric = $3 AND time >= w.s AND time <= w.e AND deleted_at IS NULL AND value > 0${sources ? ' AND source = ANY($4)' : ''}`)}
      GROUP BY 1, 2`,
    params,
  )

  const histograms = windows.map(() => new Map<number, number>())
  for (const row of result.rows) histograms[(row.i as number) - 1]!.set(row.v as number, row.n as number)
  return histograms
}
