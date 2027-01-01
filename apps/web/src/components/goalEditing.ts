import {
  type Goal,
  type GoalPreviewBody,
  type MetricGoal,
  metricUnits,
  type TrendGoal,
} from '@aurboda/api-spec'

import { NOT_SAVED } from '../state/page-renewal'
import { EMA_HALF_LIFE_DEFAULT } from '../utils/half-life'

export type GoalField = 'min' | 'max' | 'window'

export const getDisplayUnit = (metric: string): string => {
  const unit = metricUnits[metric as keyof typeof metricUnits]
  if (unit === 'sec') return 'min'
  if (unit === 'count') return ''
  return unit ?? ''
}

export const toDisplayValue = (metric: string, value: number | undefined): string => {
  if (value === undefined) return ''
  const unit = metricUnits[metric as keyof typeof metricUnits]
  if (unit === 'sec') return String(Math.round(value / 60))
  return String(value)
}

const parseBound = (value: string): number | undefined => {
  const num = parseFloat(value)
  return isNaN(num) ? undefined : num
}

export const fromDisplayValue = (metric: string, displayValue: string): number | undefined => {
  const num = parseBound(displayValue)
  if (num === undefined) return undefined
  const unit = metricUnits[metric as keyof typeof metricUnits]
  return unit === 'sec' ? num * 60 : num
}

export const isMissingBounds = (goal: Goal): boolean => goal.min === undefined && goal.max === undefined

export const isGoalWindow = (text: string): boolean => /^\d+[smhdwM]$/.test(text)

/** What the goal measures, without ID and target; undefined while something it needs is missing. */
export const goalDefinition = (goal: Goal): GoalPreviewBody | undefined => {
  if (goal.goal_type === 'trend' ? !goal.pattern : !isGoalWindow(goal.window)) return undefined
  const { id: _id, max: _max, min: _min, ...definition } = goal
  return definition
}

export const validateGoal = (goal: Goal): string | null => {
  if (goal.goal_type === 'trend' && !goal.pattern) return 'Choose what to follow'
  if (isMissingBounds(goal)) {
    return 'At least one of Min or Max is required'
  }
  if (goal.min !== undefined && goal.min <= 0) {
    return 'Min must be positive'
  }
  if (goal.max !== undefined && goal.max <= 0) {
    return 'Max must be positive'
  }
  if (goal.min !== undefined && goal.max !== undefined && goal.min > goal.max) {
    return 'Min cannot be greater than Max'
  }
  if (goal.goal_type !== 'trend' && !isGoalWindow(goal.window)) {
    return 'Invalid window format'
  }
  return null
}

export const newMetricGoal = (id: string): MetricGoal => ({
  goal_type: 'metric',
  id,
  metric: 'steps',
  window: '7d',
})

export const newTrendGoal = (id: string): TrendGoal => ({
  aggregation: 'count',
  display_period: 'monthly',
  goal_type: 'trend',
  half_life_days: EMA_HALF_LIFE_DEFAULT,
  id,
  pattern: '',
  source_type: 'activity_type',
})

/** The goal with what was typed in one of its fields; an empty bound is none. */
export const withFieldValue = (goal: Goal, field: GoalField, value: string): Goal => {
  if (field === 'window') return goal.goal_type === 'trend' ? goal : { ...goal, window: value }
  return {
    ...goal,
    [field]: goal.goal_type === 'metric' ? fromDisplayValue(goal.metric, value) : parseBound(value),
  }
}

export const sameGoal = (a: Goal, b: Goal): boolean => {
  const [left, right] = [a, b] as unknown as Record<string, unknown>[]
  return [...new Set([...Object.keys(left), ...Object.keys(right)])].every((key) => left[key] === right[key])
}

/** Appends a goal, once: a retry of a save that did get through does not add it again. */
export const withGoal = (goals: Goal[], goal: Goal): Goal[] => [
  ...goals.filter((g) => g.id !== goal.id),
  goal,
]

export const replaceGoal = (goals: Goal[], goal: Goal): Goal[] =>
  goals.map((g) => (g.id === goal.id ? goal : g))

/**
 * Puts an edited goal in the list as the server has it. The edit began from `original`; where the server has the goal
 * otherwise by now, `ask` tells whether to replace that.
 */
export const replaceSaved = (goals: Goal[], goal: Goal, original: Goal, ask: () => boolean): Goal[] => {
  const current = goals.find((g) => g.id === goal.id)
  if (!current) throw new Error('Not saved: this goal has been deleted in the meantime')
  if (!sameGoal(current, original) && !sameGoal(current, goal) && !ask()) throw new Error(NOT_SAVED)
  return replaceGoal(goals, goal)
}

export interface EditedGoal {
  goal: Goal
  /** Where it was in the list when its edit began. */
  index: number
}

/** The goals, with those being edited that are no longer among them back where they were. */
export const withEditedGoals = (goals: Goal[], edited: EditedGoal[]): Goal[] =>
  edited
    .filter(({ goal }) => !goals.some((g) => g.id === goal.id))
    .reduce((list, { goal, index }) => list.toSpliced(index, 0, goal), goals)

/** The goals in the order of `ids`; a goal the order does not know goes last. */
export const orderGoals = (goals: Goal[], ids: string[]): Goal[] => {
  const position = new Map(ids.map((id, index) => [id, index]))
  return goals.toSorted((a, b) => (position.get(a.id) ?? ids.length) - (position.get(b.id) ?? ids.length))
}
