import type { ComponentChildren } from 'preact'

import {
  activityMeasureUnits,
  type Goal,
  type MetricGoal,
  type TrendGoal,
  validMetrics,
} from '@aurboda/api-spec'
import { useId, useLayoutEffect, useRef } from 'preact/hooks'

import { metricLabels } from '../utils/metricLabels'
import { getDisplayUnit, type GoalField, isMissingBounds, toDisplayValue } from './goalEditing'
import { MeasureGoalFields } from './MeasureGoalFields'
import { TrendGoalFields } from './TrendGoalFields'
import { useGoalPreview } from './useGoalPreview'
import { useMeasurableTypes } from './useMeasurableTypes'
import './GoalFields.css'

interface GoalFieldsProps {
  goal: Goal
  showErrors: boolean
  onInput: (field: GoalField, value: string) => void
  onBlur: () => void
  onEdit: (edit: (goal: Goal) => Goal) => void
  onToggleWindowHelp: () => void
}

function MetricField({ goal, onEdit }: { goal: MetricGoal; onEdit: GoalFieldsProps['onEdit'] }) {
  const id = useId()
  return (
    <div class="goal-field metric-field">
      <label for={id}>Metric</label>
      <select
        id={id}
        value={goal.metric}
        onChange={(e) => {
          const metric = (e.target as HTMLSelectElement).value as MetricGoal['metric']
          onEdit((g) => (g.goal_type === 'metric' ? { ...g, metric } : g))
        }}
      >
        {validMetrics.map((metric) => (
          <option key={metric} value={metric}>
            {metricLabels[metric] ?? metric}
          </option>
        ))}
      </select>
    </div>
  )
}

const boundOf = (goal: Goal, field: 'min' | 'max'): string =>
  goal.goal_type === 'metric' ? toDisplayValue(goal.metric, goal[field]) : String(goal[field] ?? '')

function TrendUnit({ goal }: { goal: TrendGoal }) {
  const preview = useGoalPreview(goal)
  return <span class="unit">{preview.status === 'ready' ? preview.unit : ''}</span>
}

function BoundUnit({ goal }: { goal: Goal }) {
  if (goal.goal_type === 'trend') return <TrendUnit goal={goal} />
  return (
    <span class="unit">
      {goal.goal_type === 'metric' ? getDisplayUnit(goal.metric) : activityMeasureUnits[goal.measure]}
    </span>
  )
}

const STEPS = { measure: 'any', metric: undefined, trend: '0.1' } as const

function BoundField({
  field,
  goal,
  label,
  onBlur,
  onInput,
  showErrors,
}: Pick<GoalFieldsProps, 'goal' | 'onBlur' | 'onInput' | 'showErrors'> & {
  field: 'min' | 'max'
  label: string
}) {
  const id = useId()
  return (
    <div class={`goal-field ${field}-field ${showErrors && isMissingBounds(goal) ? 'field-error' : ''}`}>
      <label for={id}>{label}</label>
      <div class="input-with-unit">
        <input
          id={id}
          type="number"
          step={STEPS[goal.goal_type]}
          value={boundOf(goal, field)}
          onInput={(e) => onInput(field, (e.target as HTMLInputElement).value)}
          onBlur={onBlur}
          placeholder="-"
        />
        <BoundUnit goal={goal} />
      </div>
    </div>
  )
}

function WindowField({
  goal,
  onBlur,
  onInput,
  onToggleWindowHelp,
}: Omit<GoalFieldsProps, 'goal' | 'onEdit' | 'showErrors'> & { goal: Exclude<Goal, TrendGoal> }) {
  const id = useId()
  return (
    <div class="goal-field window-field">
      <span class="goal-field-label">
        <label for={id}>Window</label>{' '}
        <button
          type="button"
          class="info-button"
          onClick={onToggleWindowHelp}
          aria-label="Duration format help"
        >
          i
        </button>
      </span>
      <input
        id={id}
        type="text"
        value={goal.window}
        onInput={(e) => onInput('window', (e.target as HTMLInputElement).value)}
        onBlur={onBlur}
        placeholder={goal.goal_type === 'measure' ? '30d' : '7d'}
      />
    </div>
  )
}

function GoalDefinitionFields({ goal, onEdit }: Pick<GoalFieldsProps, 'goal' | 'onEdit'>) {
  const measurable = useMeasurableTypes()
  switch (goal.goal_type) {
    case 'metric':
      return <MetricField goal={goal} onEdit={onEdit} />
    case 'trend':
      return (
        <TrendGoalFields
          goal={goal}
          types={measurable}
          onEdit={(edit) => onEdit((g) => (g.goal_type === 'trend' ? edit(g) : g))}
        />
      )
    case 'measure':
      return (
        <MeasureGoalFields
          goal={goal}
          types={measurable}
          onEdit={(edit) => onEdit((g) => (g.goal_type === 'measure' ? edit(g) : g))}
        />
      )
  }
}

/** The goal's target, and the window its value is taken over; a trend has none. */
export function GoalTargetFields({
  goal,
  showErrors,
  onInput,
  onBlur,
  onToggleWindowHelp,
}: Omit<GoalFieldsProps, 'onEdit'>) {
  const bound = { goal, onBlur, onInput, showErrors }
  return (
    <div class="goal-target-fields">
      <BoundField {...bound} field="min" label="Min" />
      <BoundField {...bound} field="max" label="Max" />
      {goal.goal_type !== 'trend' && (
        <WindowField goal={goal} onBlur={onBlur} onInput={onInput} onToggleWindowHelp={onToggleWindowHelp} />
      )}
    </div>
  )
}

/**
 * Around the fields of a goal's form, which cannot be changed while it is saved: the form closes after that, and
 * what was typed meanwhile would be lost. A save that fails leaves the focus in the field it was in.
 */
export function SavedFields({ saving, children }: { saving: boolean; children: ComponentChildren }) {
  const fieldset = useRef<HTMLFieldSetElement>(null)
  const focused = useRef<HTMLElement>()

  useLayoutEffect(() => {
    const active = document.activeElement
    if (saving) {
      focused.current = fieldset.current?.contains(active) ? (active as HTMLElement) : undefined
      return
    }
    if (!active || active === document.body) focused.current?.focus()
    focused.current = undefined
  }, [saving])

  return (
    <fieldset ref={fieldset} class="saved-fields" disabled={saving}>
      {children}
    </fieldset>
  )
}

export const GoalFields = ({ onEdit, ...target }: GoalFieldsProps) => (
  <>
    <GoalDefinitionFields goal={target.goal} onEdit={onEdit} />
    <GoalTargetFields {...target} />
  </>
)

/** Goes below the buttons: leaving a field shows an error, and it must not move the button being pressed. */
export const GoalFormErrors = ({ errors }: { errors: (string | null | undefined)[] }) => (
  <>
    {errors.filter(Boolean).map((error) => (
      <p key={error} class="validation-error" role="alert">
        {error}
      </p>
    ))}
  </>
)

const durationUnits = [
  { description: 'seconds', unit: 's' },
  { description: 'minutes', unit: 'm' },
  { description: 'hours', unit: 'h' },
  { description: 'days', unit: 'd' },
  { description: 'weeks', unit: 'w' },
  { description: 'months', unit: 'M' },
]

export const DurationHelp = () => (
  <div class="duration-help">
    <p>Duration format: number + unit</p>
    <ul>
      {durationUnits.map(({ unit, description }) => (
        <li key={unit}>
          <code>{unit}</code> - {description}
        </li>
      ))}
    </ul>
    <p>Examples: 7d (7 days), 2w (2 weeks), 1M (1 month)</p>
  </div>
)
