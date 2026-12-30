import type { Goal } from '@aurboda/api-spec'

import { goalCurrentText } from './goalFormat'
import { type GoalPreview, useGoalPreview } from './useGoalPreview'
import './GoalFields.css'

const textOf = (goal: Goal, preview: Exclude<GoalPreview, { status: 'incomplete' }>): string => {
  if (preview.status === 'ready') return goalCurrentText(goal, preview)
  return preview.status === 'error' ? 'not available' : '…'
}

/** The goal's value now, to compare with the target being typed. */
export function GoalCurrentValue({ goal }: { goal: Goal }) {
  const preview = useGoalPreview(goal)
  if (preview.status === 'incomplete') return null
  return <p class="goal-current">Current: {textOf(goal, preview)}</p>
}
