import {
  activityMeasureUnits,
  type Goal,
  measureGoalTitle,
  type MetricGoal,
  type TrendGoal,
  validMetrics,
} from '@aurboda/api-spec'
import { useId } from 'preact/hooks'

import { metricLabels } from '../utils/metricLabels'
import { getDisplayUnit, type GoalField, isMissingBounds, toDisplayValue } from './goalEditing'
import { MeasureGoalFields } from './MeasureGoalFields'
import { useMeasurableTypes } from './useMeasurableTypes'

interface GoalFieldsProps {
  goal: Goal
  showErrors: boolean
  /** Typing in Min, Max or Window. */
  onInput: (field: GoalField, value: string) => void
  /** Leaving Min, Max or Window. */
  onBlur: () => void
  /** A choice in one of the selects. */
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

const TrendField = ({ goal }: { goal: TrendGoal }) => (
  <div class="goal-field metric-field">
    <span class="goal-field-label">Trend</span>
    <span class="trend-label">
      {goal.measure
        ? `${measureGoalTitle(goal.measure, goal.filter_value, goal.pattern)} (${goal.half_life_days}-day half-life)`
        : `${goal.pattern} (${goal.display_period})`}
    </span>
  </div>
)

const boundOf = (goal: Goal, field: 'min' | 'max'): string =>
  goal.goal_type === 'metric' ? toDisplayValue(goal.metric, goal[field]) : String(goal[field] ?? '')

const unitOf = (goal: Goal): string | undefined => {
  if (goal.goal_type === 'metric') return getDisplayUnit(goal.metric)
  return goal.goal_type === 'measure' ? activityMeasureUnits[goal.measure] : undefined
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
  const unit = unitOf(goal)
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
        {unit !== undefined && <span class="unit">{unit}</span>}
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

/** A goal's fields, the same in a row under Edit goals and in the New goal panel. */
export function GoalFields({
  goal,
  showErrors,
  onInput,
  onBlur,
  onEdit,
  onToggleWindowHelp,
}: GoalFieldsProps) {
  const measurable = useMeasurableTypes()
  const bound = { goal, onBlur, onInput, showErrors }

  return (
    <>
      {goal.goal_type === 'metric' && <MetricField goal={goal} onEdit={onEdit} />}
      {goal.goal_type === 'trend' && <TrendField goal={goal} />}
      {goal.goal_type === 'measure' && (
        <MeasureGoalFields
          goal={goal}
          types={measurable}
          onEdit={(edit) => onEdit((g) => (g.goal_type === 'measure' ? edit(g) : g))}
        />
      )}
      <BoundField {...bound} field="min" label="Min" />
      <BoundField {...bound} field="max" label="Max" />
      {goal.goal_type !== 'trend' && (
        <WindowField goal={goal} onBlur={onBlur} onInput={onInput} onToggleWindowHelp={onToggleWindowHelp} />
      )}
    </>
  )
}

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
