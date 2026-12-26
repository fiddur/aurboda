import { type Goal, type GoalProgress, measureGoalTitle, metricUnits } from '@aurboda/api-spec'

import { formatMeasure, measureGoalLabel } from '../utils/measures'
import { metricLabels } from '../utils/metricLabels'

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
        label: progress.measure
          ? measureGoalTitle(progress.measure, progress.filter_value, progress.pattern)
          : progress.pattern,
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

export const goalLabel = (goal: Goal): string => {
  switch (goal.goal_type) {
    case 'trend':
      return goal.measure ? measureGoalTitle(goal.measure, goal.filter_value, goal.pattern) : goal.pattern
    case 'metric':
      return metricLabels[goal.metric] ?? goal.metric
    case 'measure':
      return measureGoalLabel(goal)
  }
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
