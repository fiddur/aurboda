import {
  type ActivityMeasure,
  activityMeasures,
  type Goal,
  type GoalTrendSourceType,
  isSummedActivityMeasure,
  type MetricGoal,
  type MetricType,
  muscleGroupBreakdownPath,
  muscleGroupFilter,
  type TrendDisplayPeriod,
  type TrendGoal,
  validMetrics,
} from '@aurboda/api-spec'

import { EMA_HALF_LIFE_DEFAULT, MEASURE_HALF_LIFE_DEFAULT } from '../utils/half-life'
import { defaultAggregation } from '../utils/measures'
import { isGoalWindow } from './goalEditing'

type TrendAggregation = NonNullable<TrendGoal['aggregation']>

interface ItemFilter {
  filter_field?: string
  filter_value?: string
}

export type GoalPrefill =
  | ({
      new: 'trend'
      source_type: GoalTrendSourceType
      pattern: string
      half_life_days?: number
      display_period?: TrendDisplayPeriod
      aggregation?: TrendAggregation
      measure?: ActivityMeasure
    } & ItemFilter)
  | ({ new: 'measure'; activity_type: string; measure: ActivityMeasure } & ItemFilter)
  | { new: 'metric'; metric: MetricType; window: string }

const SOURCE_TYPES: readonly string[] = [
  'tag',
  'metric',
  'productivity_category',
  'activity_type',
] satisfies GoalTrendSourceType[]
const DISPLAY_PERIODS: readonly string[] = ['daily', 'weekly', 'monthly'] satisfies TrendDisplayPeriod[]
const TREND_AGGREGATIONS: readonly string[] = ['count', 'sum', 'mean'] satisfies TrendAggregation[]

const filterOf = ({ filter_field, filter_value }: ItemFilter): Required<ItemFilter> | undefined =>
  filter_field && filter_value ? { filter_field, filter_value } : undefined

/** The Goals page with a new goal prefilled from a chart; the user types the target there. */
export const goalsHref = (prefill: GoalPrefill): string => {
  if (prefill.new === 'metric') return `/goals?${new URLSearchParams(prefill).toString()}`
  const params = new URLSearchParams({ new: prefill.new })
  const set = (key: string, value: string | number | undefined) => {
    if (value !== undefined && value !== '') params.set(key, String(value))
  }
  if (prefill.new === 'trend') {
    set('source_type', prefill.source_type)
    set('pattern', prefill.pattern)
    set('half_life_days', prefill.half_life_days)
    set('display_period', prefill.display_period)
    set('aggregation', prefill.aggregation)
  } else {
    set('activity_type', prefill.activity_type)
  }
  set('measure', prefill.measure)
  const filter = prefill.measure ? filterOf(prefill) : undefined
  if (filter) {
    set('filter_field', filter.filter_field)
    set('filter_value', filter.filter_value)
  }
  return `/goals?${params.toString()}`
}

const parseMeasure = (raw: string | undefined): ActivityMeasure | undefined =>
  (activityMeasures as readonly string[]).includes(raw ?? '') ? (raw as ActivityMeasure) : undefined

const parseHalfLife = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

const trendGoalFromQuery = (query: Record<string, string>, id: string): TrendGoal | undefined => {
  const { aggregation, display_period, pattern, source_type } = query
  if (!pattern || !SOURCE_TYPES.includes(source_type ?? '')) return undefined
  const measure = parseMeasure(query.measure)
  const filter = measure ? filterOf(query) : undefined
  return {
    ...(aggregation && TREND_AGGREGATIONS.includes(aggregation)
      ? { aggregation: aggregation as TrendAggregation }
      : {}),
    display_period:
      display_period && DISPLAY_PERIODS.includes(display_period)
        ? (display_period as TrendDisplayPeriod)
        : 'monthly',
    ...filter,
    goal_type: 'trend',
    half_life_days: parseHalfLife(
      query.half_life_days,
      measure ? MEASURE_HALF_LIFE_DEFAULT : EMA_HALF_LIFE_DEFAULT,
    ),
    id,
    ...(measure ? { measure } : {}),
    pattern,
    source_type: source_type as GoalTrendSourceType,
  }
}

const metricGoalFromQuery = ({ metric, window }: Record<string, string>, id: string): Goal | undefined =>
  (validMetrics as readonly string[]).includes(metric ?? '')
    ? {
        goal_type: 'metric',
        id,
        metric: metric as MetricGoal['metric'],
        window: isGoalWindow(window ?? '') ? window! : '7d',
      }
    : undefined

/** The goal a Goals URL asks to prefill (`new=trend`, `new=measure` or `new=metric`), without a target. */
export const goalFromQuery = (query: Record<string, string>, id: string): Goal | undefined => {
  if (query.new === 'trend') return trendGoalFromQuery(query, id)
  if (query.new === 'metric') return metricGoalFromQuery(query, id)
  if (query.new !== 'measure') return undefined
  const measure = parseMeasure(query.measure)
  if (!measure || !query.activity_type) return undefined
  const filter = filterOf(query)
  const onMuscleGroup =
    isSummedActivityMeasure(measure) &&
    muscleGroupFilter(filter?.filter_field, filter?.filter_value) !== undefined
  const musclePath = filter !== undefined && muscleGroupBreakdownPath(filter.filter_field) !== undefined
  return {
    activity_type: query.activity_type,
    aggregation: defaultAggregation(measure),
    ...(musclePath && !onMuscleGroup ? {} : filter),
    goal_type: 'measure',
    id,
    measure,
    window: onMuscleGroup ? '7d' : '30d',
  }
}

/** The goal a `goalsHref` link prefills. */
export const goalFromHref = (href: string, id: string): Goal | undefined =>
  goalFromQuery(Object.fromEntries(new URLSearchParams(href.split('?')[1])), id)
