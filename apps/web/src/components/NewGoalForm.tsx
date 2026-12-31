import type { Goal } from '@aurboda/api-spec'

import { useState } from 'preact/hooks'

import type { ActivityTypeDefinition } from '../state/api'

import { newId } from '../utils/uuid'
import { GoalCurrentValue } from './GoalCurrentValue'
import { newMetricGoal, newTrendGoal } from './goalEditing'
import { DurationHelp, GoalFields, GoalFormErrors, SavedFields } from './GoalFields'
import { newMeasureGoal } from './measureGoalEdits'
import { useGoalDraft } from './useGoalDraft'
import { useMeasurableTypes } from './useMeasurableTypes'
import './NewGoalForm.css'

type GoalKind = Goal['goal_type']

const KINDS: { hint: string; kind: GoalKind; label: string }[] = [
  {
    hint: 'A total over a rolling window, such as steps in 7 days',
    kind: 'metric',
    label: 'Metric',
  },
  {
    hint: 'The best or the total of a measure, such as your heaviest bench press in 30 days',
    kind: 'measure',
    label: 'Activity measure',
  },
  { hint: 'A moving average, such as runs per month', kind: 'trend', label: 'Trend' },
]

const newGoalOf = (kind: GoalKind, measurable: ActivityTypeDefinition[], id: string): Goal | undefined => {
  switch (kind) {
    case 'metric':
      return newMetricGoal(id)
    case 'measure':
      return newMeasureGoal(measurable, id)
    case 'trend':
      return newTrendGoal(id)
  }
}

function GoalKindField({ goal, onChange }: { goal: Goal; onChange: (goal: Goal) => void }) {
  const measurable = useMeasurableTypes()
  const [left, setLeft] = useState<Partial<Record<GoalKind, Goal>>>({})
  const choose = (kind: GoalKind) => {
    const next = left[kind] ?? newGoalOf(kind, measurable, goal.id)
    if (!next) return
    setLeft({ ...left, [goal.goal_type]: goal })
    onChange(next)
  }
  const nothingToMeasure = measurable.length === 0 && goal.goal_type !== 'measure' && !left.measure
  return (
    <div>
      <fieldset class="new-goal-kind">
        <legend>Set a target for</legend>
        {KINDS.map(({ kind, label }) => {
          const disabled = kind === 'measure' && nothingToMeasure
          return (
            <label key={kind} title={disabled ? 'No activity type has list items to measure' : undefined}>
              <input
                type="radio"
                name="goal-kind"
                checked={goal.goal_type === kind}
                disabled={disabled}
                onChange={() => choose(kind)}
              />
              {label}
            </label>
          )
        })}
      </fieldset>
      <p class="new-goal-kind-hint">{KINDS.find(({ kind }) => kind === goal.goal_type)?.hint}</p>
    </div>
  )
}

interface NewGoalFormProps {
  initialGoal?: Goal
  isSaving: boolean
  saveError?: string
  onCreate: (goal: Goal) => void
  onCancel: () => void
}

export function NewGoalForm({ initialGoal, isSaving, saveError, onCreate, onCancel }: NewGoalFormProps) {
  const draft = useGoalDraft(() => initialGoal ?? newMetricGoal(newId()))
  const { error, goal } = draft

  return (
    <form
      class="new-goal"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (!error && !isSaving) onCreate(goal)
      }}
      onKeyDown={draft.onKeyDown}
    >
      <SavedFields saving={isSaving}>
        <GoalKindField goal={goal} onChange={draft.setGoal} />
        <div class="goal-fields">
          <GoalFields {...draft.fields} />
        </div>
      </SavedFields>
      {draft.showWindowHelp && <DurationHelp />}
      <GoalCurrentValue goal={goal} />
      <div class="create-panel-actions">
        <button type="submit" class="btn-primary" disabled={error !== null || isSaving}>
          {isSaving ? 'Creating…' : 'Create goal'}
        </button>
        <button type="button" class="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
      <GoalFormErrors errors={[draft.shownError, saveError]} />
    </form>
  )
}
