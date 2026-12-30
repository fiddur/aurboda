import type { TrendGoal } from '@aurboda/api-spec'

import { buildChartUrl } from '../utils/chart-url'
import { trendAggregationOf } from './trendGoalEdits'

export const trendGoalExploreHref = (goal: TrendGoal): string =>
  buildChartUrl({
    ...(goal.measure
      ? { filter_field: goal.filter_field, filter_value: goal.filter_value, measure: goal.measure }
      : { aggregation: trendAggregationOf(goal), display_period: goal.display_period }),
    chart_type: 'trend',
    half_life_days: goal.half_life_days,
    pattern: goal.pattern,
    source_type: goal.source_type === 'tag' ? 'activity_type' : goal.source_type,
  })
