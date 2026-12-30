import {
  type ChartDataAggregation,
  cumulativeMetrics,
  isHrZoneMetric,
  type MetricType,
  type TrendDisplayPeriod,
  validMetrics,
} from '@aurboda/api-spec'

import { goalsHref } from '../../components/goalPrefill'
import { EMA_HALF_LIFE_DEFAULT } from '../../utils/half-life'
import {
  type BucketSize,
  measureParams,
  type MeasureState,
  muscleFilterOf,
  trendAggregation,
} from './chartMeasures'

export interface ChartGoalState extends MeasureState {
  aggregation: ChartDataAggregation
  bucket_size: BucketSize
  chart_type: 'trend' | 'bar' | 'scatter'
  display_period: TrendDisplayPeriod
  half_life_days: number
  pattern: string
  source_type: 'metric' | 'activity_type' | 'journal'
}

const bucketGoal = (bucket: BucketSize): { display_period: TrendDisplayPeriod; window: string } => {
  if (bucket === '1w') return { display_period: 'weekly', window: '7d' }
  if (bucket === '1M') return { display_period: 'monthly', window: '1M' }
  return { display_period: 'daily', window: '1d' }
}

const isBuiltIn = (metric: string): metric is MetricType =>
  (validMetrics as readonly string[]).includes(metric)

/** Whether a metric's bars are totals, which a metric goal measures too. */
const hasTotalBars = (metric: MetricType, { aggregation, bucket_size }: ChartGoalState): boolean =>
  aggregation === 'sum' ||
  // Zone buckets are computed from heart rate and always summed.
  isHrZoneMetric(metric) ||
  // An average of these within a day is not worth a goal, the day's total is.
  (cumulativeMetrics.includes(metric) &&
    aggregation !== 'count' &&
    bucket_size !== '1w' &&
    bucket_size !== '1M')

const metricBarsGoalHref = (state: ChartGoalState): string => {
  // An old name that a stored chart widget may still use.
  const metric = state.pattern === 'zone2_weekly' ? 'hr_zone_2_sec' : state.pattern
  const { display_period, window } = bucketGoal(state.bucket_size)
  if (isBuiltIn(metric) && hasTotalBars(metric, state)) return goalsHref({ metric, new: 'metric', window })
  return goalsHref({
    aggregation: trendAggregation(state.aggregation),
    display_period,
    half_life_days: EMA_HALF_LIFE_DEFAULT,
    new: 'trend',
    pattern: metric,
    source_type: 'metric',
  })
}

/** The Goals page prefilled with a goal that measures what this chart shows; none where no goal does. */
export const chartGoalHref = (state: ChartGoalState): string | undefined => {
  const { chart_type, pattern, source_type } = state
  if (source_type === 'journal' || !pattern) return undefined
  if (chart_type === 'trend') {
    if (muscleFilterOf(state)) return undefined
    return goalsHref({
      ...(state.measure
        ? measureParams(state)
        : { aggregation: trendAggregation(state.aggregation), display_period: state.display_period }),
      half_life_days: state.half_life_days,
      new: 'trend',
      pattern,
      source_type,
    })
  }
  if (chart_type === 'bar' && source_type === 'metric') return metricBarsGoalHref(state)
  return state.measure
    ? goalsHref({ activity_type: pattern, ...measureParams(state), measure: state.measure, new: 'measure' })
    : undefined
}
