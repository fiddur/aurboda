import type { Goal } from '@aurboda/api-spec'

import { useState } from 'preact/hooks'

import { newId } from '../utils/uuid'
import { newMetricGoal, validateGoal, withFieldValue } from './goalEditing'
import { DurationHelp, GoalFields } from './GoalFields'
import { newMeasureGoal } from './measureGoalEdits'
import { useMeasurableTypes } from './useMeasurableTypes'
import './GoalsSettings.css'
import './NewGoalForm.css'

function GoalKind({ goal, onChange }: { goal: Goal; onChange: (goal: Goal) => void }) {
  const measurable = useMeasurableTypes()
  const isMeasure = goal.goal_type === 'measure'
  const nothingToMeasure = measurable.length === 0 && !isMeasure
  const chooseMeasure = () => {
    const measureGoal = newMeasureGoal(measurable, goal.id)
    if (measureGoal) onChange(measureGoal)
  }
  return (
    <fieldset class="new-goal-kind">
      <legend>Set a target for</legend>
      <label>
        <input
          type="radio"
          name="goal-kind"
          checked={!isMeasure}
          onChange={() => onChange(newMetricGoal(goal.id))}
        />
        Metric
      </label>
      <label title={nothingToMeasure ? 'No activity type has list items to measure' : undefined}>
        <input
          type="radio"
          name="goal-kind"
          checked={isMeasure}
          disabled={nothingToMeasure}
          onChange={chooseMeasure}
        />
        Activity measure
      </label>
    </fieldset>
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
  const [goal, setGoal] = useState<Goal>(() => initialGoal ?? newMetricGoal(newId()))
  const [showErrors, setShowErrors] = useState(false)
  const [showDurationHelp, setShowDurationHelp] = useState(false)
  const error = validateGoal(goal)

  return (
    <form
      class="new-goal"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (!error && !isSaving) onCreate(goal)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') setShowErrors(true)
      }}
    >
      {goal.goal_type !== 'trend' && <GoalKind goal={goal} onChange={setGoal} />}
      <div class="new-goal-fields">
        <GoalFields
          goal={goal}
          showErrors={showErrors}
          onInput={(field, value) => setGoal((g) => withFieldValue(g, field, value))}
          onBlur={() => setShowErrors(true)}
          onEdit={setGoal}
          onToggleWindowHelp={() => setShowDurationHelp((shown) => !shown)}
        />
      </div>
      {showDurationHelp && <DurationHelp />}
      <div class="create-panel-actions">
        <button type="submit" class="btn-primary" disabled={error !== null || isSaving}>
          {isSaving ? 'Creating…' : 'Create goal'}
        </button>
        <button type="button" class="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
      {/* Below the buttons: leaving a field shows it, and it must not move the button being pressed. */}
      {showErrors && error && (
        <p class="validation-error" role="alert">
          {error}
        </p>
      )}
      {saveError && (
        <p class="validation-error" role="alert">
          {saveError}
        </p>
      )}
    </form>
  )
}
