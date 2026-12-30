import type { ActivityMeasure, TrendGoal } from '@aurboda/api-spec'

import { EMA_HALF_LIFE_DEFAULT, MEASURE_HALF_LIFE_DEFAULT } from '../utils/half-life'

export type TrendAggregation = NonNullable<TrendGoal['aggregation']>

/** The aggregation the server computes the goal with, whatever is stored in it. */
export const trendAggregationOf = ({
  aggregation,
  source_type,
}: Pick<TrendGoal, 'aggregation' | 'source_type'>): TrendAggregation => {
  switch (source_type) {
    case 'metric':
      return aggregation ?? 'mean'
    case 'tag':
      return 'count'
    case 'productivity_category':
      return 'sum'
    case 'activity_type':
      return aggregation === 'mean' ? 'sum' : (aggregation ?? 'count')
  }
}

const withoutFilter = ({ filter_field: _field, filter_value: _value, ...goal }: TrendGoal): TrendGoal => goal

const withoutMeasure = (goal: TrendGoal): TrendGoal => {
  if (!goal.measure) return withoutFilter(goal)
  const { measure: _measure, ...rest } = withoutFilter(goal)
  return { ...rest, half_life_days: EMA_HALF_LIFE_DEFAULT }
}

/** `tag` is the old name of a counted activity type. */
const withoutTag = (goal: TrendGoal): TrendGoal =>
  goal.source_type === 'tag'
    ? { ...withoutMeasure(goal), aggregation: 'count', source_type: 'activity_type' }
    : goal

export const setTrendSource = (goal: TrendGoal, source_type: TrendGoal['source_type']): TrendGoal => ({
  ...withoutMeasure(goal),
  aggregation: source_type === 'metric' ? 'mean' : 'count',
  pattern: '',
  source_type,
})

export const setTrendActivityType = (goal: TrendGoal, pattern: string): TrendGoal => {
  if (goal.pattern === pattern) return goal
  const current = withoutTag(goal)
  return current.measure
    ? { ...withoutMeasure(current), aggregation: 'count', pattern }
    : { ...current, pattern }
}

export const setTrendMetric = (goal: TrendGoal, pattern: string): TrendGoal => ({ ...goal, pattern })

/** An empty measure is the choice of none. */
export const setTrendMeasure = (goal: TrendGoal, measure: ActivityMeasure | ''): TrendGoal => {
  const current = withoutTag(goal)
  if (!measure) return { ...withoutMeasure(current), aggregation: 'count' }
  const { aggregation: _aggregation, ...rest } = current
  return {
    ...rest,
    half_life_days: current.measure ? current.half_life_days : MEASURE_HALF_LIFE_DEFAULT,
    measure,
  }
}

/** An empty value is the "All" choice. */
export const setTrendFilter = (goal: TrendGoal, path: string, value: string): TrendGoal =>
  value ? { ...goal, filter_field: path, filter_value: value } : withoutFilter(goal)

export const setTrendAggregation = (goal: TrendGoal, aggregation: TrendAggregation): TrendGoal => ({
  ...withoutTag(goal),
  aggregation,
})

export const setTrendPeriod = (goal: TrendGoal, display_period: TrendGoal['display_period']): TrendGoal => ({
  ...withoutTag(goal),
  display_period,
})

export const setTrendHalfLife = (goal: TrendGoal, half_life_days: number): TrendGoal => ({
  ...withoutTag(goal),
  half_life_days,
})
