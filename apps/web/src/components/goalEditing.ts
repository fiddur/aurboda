import { type Goal, type MetricGoal, metricUnits } from '@aurboda/api-spec'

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

export const validateGoal = (goal: Goal): string | null => {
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
  if (goal.goal_type !== 'trend' && !/^\d+[smhdwM]$/.test(goal.window)) {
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

/** The goals in the order of `ids`; a goal the order does not know goes last. */
export const orderGoals = (goals: Goal[], ids: string[]): Goal[] => {
  const position = new Map(ids.map((id, index) => [id, index]))
  return goals.toSorted((a, b) => (position.get(a.id) ?? ids.length) - (position.get(b.id) ?? ids.length))
}

/**
 * The newly loaded goals, each with the edits made to it since `previous` was loaded. The goal being typed in is
 * kept even when it equals the previous one: it may have been typed back while the first change was being saved.
 */
export const keepEdits = (
  edited: Goal[],
  previous: Goal[],
  loaded: Goal[],
  typingIn: string | null,
): Goal[] =>
  loaded.map((goal) => {
    const local = edited.find((g) => g.id === goal.id)
    if (!local || goal.id === typingIn) return local ?? goal
    const before = previous.find((g) => g.id === goal.id)
    return before && !sameGoal(local, before) ? local : goal
  })
