import type { MetricChangeAggregate, StrengthScoreInputAggregates } from '../../db/index.ts'

/** Bump whenever the rule for the stored values changes, so every user is recalculated once. */
export const FITNESS_SCORE_METRIC_VERSION = 1

export interface FitnessScoreStampInputs {
  metrics: Record<string, MetricChangeAggregate>
  /** Only when a row reads a strength record */
  records?: {
    activity_types: readonly string[]
    aggregates: StrengthScoreInputAggregates
    catalog_version: string
  }
  scorecard: { id: string; updated_at: Date } | null
  sex: string | null
  timezone: string
  today: string
}

/** The part of a stamp that follows the data: the metrics read, and the strength records when any are. */
export const dataStamp = ({
  metrics,
  records,
}: Pick<FitnessScoreStampInputs, 'metrics' | 'records'>): unknown[] => [
  Object.keys(metrics)
    .toSorted()
    .map((metric) => [metric, metrics[metric]]),
  records
    ? [
        records.activity_types.toSorted(),
        records.catalog_version,
        records.aggregates.activities,
        records.aggregates.item_value_identities,
        records.aggregates.item_value_aliases,
        records.aggregates.shared_exercises,
      ]
    : null,
]

/** A stable string that changes whenever anything the stored fitness score follows from changes. */
export const fitnessScoreStamp = (inputs: FitnessScoreStampInputs): string => {
  if (!inputs.scorecard) return JSON.stringify([FITNESS_SCORE_METRIC_VERSION, null])
  return JSON.stringify([
    FITNESS_SCORE_METRIC_VERSION,
    inputs.scorecard.id,
    inputs.scorecard.updated_at.toISOString(),
    inputs.timezone,
    inputs.sex,
    inputs.today,
    ...dataStamp(inputs),
  ])
}
