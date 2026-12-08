import type { ChangeAggregate } from './strength-score-inputs.ts'

import { query } from './connection.ts'

export type MetricChangeAggregate = ChangeAggregate & { deleted: number }

interface Row {
  changed_at: string | null
  count: number
  deleted: number
  metric: string
}

/**
 * Live and soft-deleted counts and the latest change time of each named metric's series, every name answered even
 * without rows. Timestamps keep their microseconds as text, so any change to a series changes the result.
 */
export const getMetricChangeAggregates = async (
  user: string,
  metrics: readonly string[],
): Promise<Record<string, MetricChangeAggregate>> => {
  if (metrics.length === 0) return {}
  const result = await query<Row>(
    user,
    `SELECT m.metric,
            COUNT(t.metric) FILTER (WHERE t.deleted_at IS NULL)::int AS count,
            COUNT(t.metric) FILTER (WHERE t.deleted_at IS NOT NULL)::int AS deleted,
            MAX(t.updated_at)::text AS changed_at
       FROM unnest($1::text[]) AS m(metric)
       LEFT JOIN time_series t ON t.metric = m.metric
      GROUP BY m.metric`,
    [metrics],
  )
  const byMetric = new Map(result.rows.map((row) => [row.metric, row]))
  return Object.fromEntries(
    metrics.map((metric) => {
      const row = byMetric.get(metric)
      return [
        metric,
        { changed_at: row?.changed_at ?? null, count: row?.count ?? 0, deleted: row?.deleted ?? 0 },
      ]
    }),
  )
}
