import type { ChangeAggregate } from './strength-score-inputs.ts'

import { query } from './connection.ts'

export const ffmiInputMetrics = ['weight', 'body_fat', 'lean_body_mass', 'height'] as const

export type FfmiInputMetric = (typeof ffmiInputMetrics)[number]

export type FfmiInputAggregates = Record<FfmiInputMetric, ChangeAggregate & { deleted: number }>

interface Row {
  changed_at: string | null
  count: number
  deleted: number
  metric: FfmiInputMetric
}

/**
 * Live and soft-deleted counts and the latest change time of each series the fat-free mass index is calculated from.
 * Timestamps keep their microseconds as text, so any change to an input changes the result.
 */
export const getFfmiInputAggregates = async (user: string): Promise<FfmiInputAggregates> => {
  const result = await query<Row>(
    user,
    `SELECT m.metric,
            COUNT(t.metric) FILTER (WHERE t.deleted_at IS NULL)::int AS count,
            COUNT(t.metric) FILTER (WHERE t.deleted_at IS NOT NULL)::int AS deleted,
            MAX(t.updated_at)::text AS changed_at
       FROM unnest($1::text[]) AS m(metric)
       LEFT JOIN time_series t ON t.metric = m.metric
      GROUP BY m.metric`,
    [ffmiInputMetrics],
  )
  const byMetric = new Map(result.rows.map((row) => [row.metric, row]))
  const aggregateOf = (metric: FfmiInputMetric): ChangeAggregate & { deleted: number } => {
    const row = byMetric.get(metric)
    return { changed_at: row?.changed_at ?? null, count: row?.count ?? 0, deleted: row?.deleted ?? 0 }
  }
  return {
    body_fat: aggregateOf('body_fat'),
    height: aggregateOf('height'),
    lean_body_mass: aggregateOf('lean_body_mass'),
    weight: aggregateOf('weight'),
  }
}
