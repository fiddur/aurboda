import {
  activityMeasureUnits,
  type Goal,
  type GoalPreviewResponse,
  type GoalProgress,
  metricUnits,
  toDisplayName,
  type TrendGoal,
  trendGoalTitle,
} from '@aurboda/api-spec'

import { formatMeasure, measureGoalLabel } from '../utils/measures'
import { metricLabels } from '../utils/metricLabels'
import { getDisplayUnit } from './goalEditing'
import { trendAggregationOf } from './trendGoalEdits'

export const formatValue = (metric: string, value: number): string => {
  const unit = metricUnits[metric as keyof typeof metricUnits]
  if (unit === 'sec') {
    const hours = Math.floor(value / 3600)
    const minutes = Math.floor((value % 3600) / 60)
    if (hours > 0) {
      return `${hours}h ${minutes}m`
    }
    return `${minutes}m`
  }
  if (unit === 'm') {
    return `${(value / 1000).toFixed(1)} km`
  }
  if (unit === 'count') {
    return value.toLocaleString()
  }
  return `${value.toLocaleString()} ${unit}`
}

export const formatLosingTomorrow = (metric: string, value: number): string => {
  if (value === 0) return ''
  const unit = metricUnits[metric as keyof typeof metricUnits]
  if (unit === 'sec') {
    const hours = Math.floor(value / 3600)
    const minutes = Math.floor((value % 3600) / 60)
    if (hours > 0) {
      return `-${hours}h ${minutes}m`
    }
    return `-${minutes}m`
  }
  if (unit === 'count') {
    return `-${value.toLocaleString()}`
  }
  return `-${value.toLocaleString()} ${unit}`
}

export interface GoalFormat {
  label: string
  windowLabel: string
  format: (value: number) => string
  /** What drops off the window tomorrow, '' for nothing (always for trends). */
  losingTomorrow: string
}

export const goalFormat = (progress: GoalProgress): GoalFormat => {
  switch (progress.goal_type) {
    case 'trend':
      return {
        format: (v) =>
          progress.measure ? formatMeasure(progress.measure, v) : `${v.toFixed(2)} ${progress.display_unit}`,
        label: trendGoalTitle(progress),
        losingTomorrow: '',
        windowLabel: progress.display_period,
      }
    case 'metric':
      return {
        format: (v) => formatValue(progress.metric, v),
        label: metricLabels[progress.metric] ?? progress.metric,
        losingTomorrow: formatLosingTomorrow(progress.metric, progress.losing_tomorrow),
        windowLabel: progress.window,
      }
    case 'measure':
      return {
        format: (v) => formatMeasure(progress.measure, v),
        label: measureGoalLabel(progress),
        losingTomorrow:
          progress.losing_tomorrow === 0
            ? ''
            : `-${formatMeasure(progress.measure, progress.losing_tomorrow)}`,
        windowLabel: progress.window,
      }
  }
}

/** The goal's name; its progress knows the names given to activity types and metrics. */
export const goalLabel = (goal: Goal, progress?: GoalProgress): string => {
  if (progress) return goalFormat(progress).label
  switch (goal.goal_type) {
    case 'trend':
      return trendGoalTitle(goal)
    case 'metric':
      return metricLabels[goal.metric] ?? goal.metric
    case 'measure':
      return measureGoalLabel(goal, toDisplayName(goal.activity_type))
  }
}

const TREND_PERIODS: Record<TrendGoal['display_period'], string> = {
  daily: 'per day',
  monthly: 'per month',
  weekly: 'per week',
}

const trendDetail = (goal: TrendGoal): string => {
  if (goal.measure) return 'Decaying best'
  const aggregation = trendAggregationOf(goal)
  if (aggregation === 'mean') return 'Average'
  const total = goal.source_type === 'metric' ? 'Total' : 'Hours'
  return `${aggregation === 'count' ? 'Count' : total} ${TREND_PERIODS[goal.display_period]}`
}

/** What the goal's value is, in one line. */
export const goalDetail = (goal: Goal): string => {
  switch (goal.goal_type) {
    case 'metric':
      return 'Total over the window'
    case 'measure':
      return goal.aggregation === 'max' ? 'Best in the window' : 'Total in the window'
    case 'trend':
      return `${trendDetail(goal)}, ${goal.half_life_days}-day half-life`
  }
}

const twoDecimals = (value: number): string => value.toLocaleString(undefined, { maximumFractionDigits: 2 })

/** The current value in the unit the goal's Min and Max are typed in. */
export const goalCurrentText = (
  goal: Goal,
  { current, unit }: Pick<GoalPreviewResponse, 'current' | 'unit'>,
): string => {
  if (goal.goal_type === 'trend') return `${twoDecimals(current)} ${unit}`.trim()
  if (goal.goal_type === 'measure') {
    return `${twoDecimals(current)} ${activityMeasureUnits[goal.measure]}`.trim()
  }
  const inSeconds = metricUnits[goal.metric] === 'sec'
  return `${twoDecimals(inSeconds ? Math.floor(current / 60) : current)} ${getDisplayUnit(goal.metric)}`.trim()
}

/** Formats a goal's history values; `unit` is the history's, which trends display with. */
export const goalValueFormat = (goal: Goal, unit?: string): ((value: number) => string) => {
  switch (goal.goal_type) {
    case 'trend':
      return goal.measure
        ? (v) => formatMeasure(goal.measure!, v)
        : (v) => `${v.toFixed(2)} ${unit ?? ''}`.trim()
    case 'metric':
      return (v) => formatValue(goal.metric, v)
    case 'measure':
      return (v) => formatMeasure(goal.measure, v)
  }
}

/** A max goal (no minimum above 0) whose value is still 0: kept, though its bar is empty. */
export const isGoalKeptAtZero = ({
  min,
  max,
  current,
}: Pick<GoalProgress, 'min' | 'max' | 'current'>): boolean =>
  max != null && (min == null || min === 0) && current === 0

/**
 * How close a goal below its minimum is to it, from 0 (nothing done) towards 1; undefined when not
 * below. A minimum of 0 or less has no distance to measure, so it sits in the middle.
 */
export const goalCloseness = ({
  min,
  max,
  current,
}: Pick<GoalProgress, 'min' | 'max' | 'current'>): number | undefined => {
  if (min == null || current >= min) return undefined
  if (max != null && current > max) return undefined
  return min > 0 ? Math.max(current / min, 0) : 0.5
}

export type GoalBarColor = 'below-min' | 'in-range' | 'met' | 'over-max' | 'neutral'

/** The bar's state class: below the minimum exactly when `goalCloseness` gives a shade for it. */
export const goalBarColor = (goal: Pick<GoalProgress, 'min' | 'max' | 'current'>): GoalBarColor => {
  if (goalCloseness(goal) !== undefined) return 'below-min'
  if (goal.max != null) return goal.current > goal.max ? 'over-max' : 'in-range'
  return goal.min != null ? 'met' : 'neutral'
}
