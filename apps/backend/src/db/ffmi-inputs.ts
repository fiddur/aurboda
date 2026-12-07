import { getMetricChangeAggregates, type MetricChangeAggregate } from './metric-change-aggregates.ts'

export const ffmiInputMetrics = ['weight', 'body_fat', 'lean_body_mass', 'height'] as const

export type FfmiInputMetric = (typeof ffmiInputMetrics)[number]

export type FfmiInputAggregates = Record<FfmiInputMetric, MetricChangeAggregate>

/** The change aggregates of each series the fat-free mass index is calculated from. */
export const getFfmiInputAggregates = async (user: string): Promise<FfmiInputAggregates> => {
  const aggregates = await getMetricChangeAggregates(user, ffmiInputMetrics)
  const of = (metric: FfmiInputMetric): MetricChangeAggregate =>
    aggregates[metric] ?? { changed_at: null, count: 0, deleted: 0 }
  return {
    body_fat: of('body_fat'),
    height: of('height'),
    lean_body_mass: of('lean_body_mass'),
    weight: of('weight'),
  }
}
