import type { QueryResultRow } from 'pg'

/**
 * Cumulative metrics (steps, distance, etc.) use only trusted sources
 * to avoid mixing raw readings with deduplicated daily totals.
 *
 * Some cumulative metrics (like calories_active) are "aurboda-only": they are
 * read from one set of sources only, Aurboda's per-minute values or the one
 * provider's daily totals the user chose, never mixed.
 */
import {
  aurbodaOnlyMetrics,
  aurbodaOnlySources,
  cumulativeMetrics,
  type DataSource,
  isTimeWeightedMetric,
  type MetricType,
} from '@aurboda/api-spec'

/**
 * Split a list of metric names into three groups:
 * - aurbodaOnly: cumulative metrics read from the energy sources only (see `energySources`)
 * - cumulative: other cumulative metrics that use standard cumulativeSources
 * - nonCumulative: metrics that use all sources
 */
export const splitMetricsByCumulative = (
  metrics: string[],
): { aurbodaOnly: string[]; cumulative: string[]; nonCumulative: string[] } => ({
  aurbodaOnly: metrics.filter(
    (m) => cumulativeMetrics.includes(m as MetricType) && aurbodaOnlyMetrics.includes(m as MetricType),
  ),
  cumulative: metrics.filter(
    (m) => cumulativeMetrics.includes(m as MetricType) && !aurbodaOnlyMetrics.includes(m as MetricType),
  ),
  nonCumulative: metrics.filter((m) => !cumulativeMetrics.includes(m as MetricType)),
})

interface SplitQueryOptions<T> {
  metrics: string[]
  /** Shared query parameters after the metrics array (e.g. start, end dates) */
  params: unknown[]
  /** Extra parameters appended only to the cumulative query (e.g. source filter values) */
  cumulativeExtraParams?: unknown[]
  /** SQL for cumulative metrics (with source filter). $1 = metrics array, remaining = params + cumulativeExtraParams */
  sqlCumulative: string
  /** SQL for non-cumulative metrics (all sources). $1 = metrics array, remaining = params */
  sqlNonCumulative: string
  /** SQL for the time-weighted metrics among the non-cumulative ones; they go to `sqlNonCumulative` when omitted. */
  sqlTimeWeighted?: string
  /** The sources the aurboda-only metrics are read from; `aurbodaOnlySources` when omitted. */
  energySources?: DataSource[]
  mapRow: (row: QueryResultRow) => T
  queryFn: (sql: string, params: unknown[]) => Promise<{ rows: QueryResultRow[] }>
}

/**
 * Run split queries for cumulative and non-cumulative metrics, combining results.
 *
 * The SQL templates should use $1 for the metrics array, with remaining placeholders
 * for the additional params (e.g. $2 for start, $3 for end). The cumulative SQL can
 * reference additional placeholders for cumulativeExtraParams.
 *
 * Aurboda-only metrics reuse the cumulative SQL template but with `energySources`
 * (by default aurbodaOnlySources, HR-computed + gap-fill) as the source filter instead of
 * the standard cumulativeSources.
 */
export const querySplitByCumulative = async <T>(options: SplitQueryOptions<T>): Promise<T[]> => {
  const { aurbodaOnly, cumulative, nonCumulative } = splitMetricsByCumulative(options.metrics)
  const results: T[] = []

  // Map each row and append it individually. Do NOT use `results.push(...rows.map(...))`:
  // spreading a large array into a function call passes each element as an argument, which
  // overflows the call stack (RangeError) once a query returns ~100k+ rows (e.g. per-second
  // heart_rate over a multi-day span).
  const appendMapped = (rows: QueryResultRow[]): void => {
    for (const row of rows) results.push(options.mapRow(row))
  }

  if (cumulative.length > 0) {
    const extraParams = options.cumulativeExtraParams ?? []
    const result = await options.queryFn(options.sqlCumulative, [
      cumulative,
      ...options.params,
      ...extraParams,
    ])
    appendMapped(result.rows)
  }

  if (aurbodaOnly.length > 0) {
    const extraParams = options.cumulativeExtraParams ?? []
    const sources = options.energySources ?? aurbodaOnlySources
    // The cumulativeExtraParams[0] is the sources array, so we override it
    const aurbodaExtraParams = extraParams.length > 0 ? [sources, ...extraParams.slice(1)] : [sources]
    const result = await options.queryFn(options.sqlCumulative, [
      aurbodaOnly,
      ...options.params,
      ...aurbodaExtraParams,
    ])
    appendMapped(result.rows)
  }

  const timeWeighted = options.sqlTimeWeighted === undefined ? [] : nonCumulative.filter(isTimeWeightedMetric)
  const plain = nonCumulative.filter((m) => !timeWeighted.includes(m))

  if (timeWeighted.length > 0 && options.sqlTimeWeighted !== undefined) {
    const result = await options.queryFn(options.sqlTimeWeighted, [timeWeighted, ...options.params])
    appendMapped(result.rows)
  }

  if (plain.length > 0) {
    const result = await options.queryFn(options.sqlNonCumulative, [plain, ...options.params])
    appendMapped(result.rows)
  }

  return results
}
