import type { ActivityMeasure, TrendGoal } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useId } from 'preact/hooks'

import type { ActivityTypeDefinition } from '../state/api'

import { aggregationOptions, halfLifeOptions } from '../pages/Chart/chartMeasures'
import { measureFilter, measureOptions } from '../utils/measures'
import { ActivityTypePicker } from './ActivityTypePicker'
import { ExerciseFilterField } from './MeasureGoalFields'
import { MetricPicker } from './MetricPicker'
import {
  setTrendActivityType,
  setTrendAggregation,
  setTrendFilter,
  setTrendHalfLife,
  setTrendMeasure,
  setTrendMetric,
  setTrendPeriod,
  setTrendSource,
  type TrendAggregation,
  trendAggregationOf,
} from './trendGoalEdits'

interface TrendGoalFieldsProps {
  goal: TrendGoal
  /** The activity types with list items to measure. */
  types: ActivityTypeDefinition[]
  onEdit: (edit: (goal: TrendGoal) => TrendGoal) => void
}

function SelectField({
  children,
  label,
  onChange,
  value,
}: {
  children: ComponentChildren
  label: string
  onChange: (value: string) => void
  value: string | number
}) {
  const id = useId()
  return (
    <div class="goal-field measure-field">
      <label for={id}>{label}</label>
      <select id={id} value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
        {children}
      </select>
    </div>
  )
}

function PatternField({ goal, onEdit }: Pick<TrendGoalFieldsProps, 'goal' | 'onEdit'>) {
  const id = useId()
  if (goal.source_type === 'productivity_category') {
    return (
      <div class="goal-field metric-field">
        <span class="goal-field-label">Category</span>
        <span class="goal-field-text">{goal.pattern}</span>
      </div>
    )
  }
  if (goal.source_type === 'metric') {
    return (
      <div class="goal-field metric-field">
        <label for={id}>Metric</label>
        <MetricPicker
          id={id}
          value={goal.pattern}
          onChange={(name) => onEdit((g) => setTrendMetric(g, name))}
        />
      </div>
    )
  }
  return (
    <div class="goal-field metric-field">
      <label for={id}>Activity type</label>
      <ActivityTypePicker
        id={id}
        value={goal.pattern}
        allowCreate={false}
        placeholder="Search activity types..."
        onChange={(name) => onEdit((g) => setTrendActivityType(g, name))}
      />
    </div>
  )
}

/** For a type with list items: the decaying best of a measure of them, optionally for one item value. */
function MeasureFields({ goal, onEdit, types }: TrendGoalFieldsProps) {
  const definition = types.find((t) => t.name === goal.pattern)
  if (!goal.measure && !definition) return null
  const filter = goal.measure ? measureFilter(definition) : undefined
  return (
    <>
      <SelectField
        label="Measure"
        value={goal.measure ?? ''}
        onChange={(measure) => onEdit((g) => setTrendMeasure(g, measure as ActivityMeasure | ''))}
      >
        <option value="">Duration / count</option>
        {measureOptions().map(({ label, value }) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </SelectField>
      {filter && (
        <ExerciseFilterField
          activityType={goal.pattern}
          filter={filter}
          value={goal.filter_value ?? ''}
          onChange={(value) => onEdit((g) => setTrendFilter(g, filter.path, value))}
        />
      )}
    </>
  )
}

function RateFields({ goal, onEdit }: Pick<TrendGoalFieldsProps, 'goal' | 'onEdit'>) {
  const isCategory = goal.source_type === 'productivity_category'
  return (
    <>
      {!isCategory && (
        <SelectField
          label="Aggregation"
          value={trendAggregationOf(goal)}
          onChange={(aggregation) => onEdit((g) => setTrendAggregation(g, aggregation as TrendAggregation))}
        >
          {aggregationOptions(goal.source_type === 'metric' ? 'metric' : 'activity_type', '').map(
            (option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ),
          )}
        </SelectField>
      )}
      <SelectField
        label="Per"
        value={goal.display_period}
        onChange={(period) => onEdit((g) => setTrendPeriod(g, period as TrendGoal['display_period']))}
      >
        <option value="daily">Day</option>
        <option value="weekly">Week</option>
        <option value="monthly">Month</option>
      </SelectField>
    </>
  )
}

const halfLives = ({ half_life_days, measure }: TrendGoal): { label: string; value: number }[] => {
  const options = halfLifeOptions(measure ?? '')
  return options.some((option) => option.value === half_life_days)
    ? options
    : [...options, { label: `${half_life_days} days`, value: half_life_days }].toSorted(
        (a, b) => a.value - b.value,
      )
}

export function TrendGoalFields({ goal, types, onEdit }: TrendGoalFieldsProps) {
  const isCategory = goal.source_type === 'productivity_category'
  return (
    <>
      <SelectField
        label="Source"
        value={goal.source_type === 'tag' ? 'activity_type' : goal.source_type}
        onChange={(source) => onEdit((g) => setTrendSource(g, source as TrendGoal['source_type']))}
      >
        <option value="activity_type">Activity type</option>
        <option value="metric">Metric</option>
        {isCategory && <option value="productivity_category">Screen time category</option>}
      </SelectField>
      <PatternField goal={goal} onEdit={onEdit} />
      {!isCategory && goal.source_type !== 'metric' && (
        <MeasureFields goal={goal} types={types} onEdit={onEdit} />
      )}
      {!goal.measure && <RateFields goal={goal} onEdit={onEdit} />}
      <SelectField
        label="Half-life"
        value={goal.half_life_days}
        onChange={(days) => onEdit((g) => setTrendHalfLife(g, Number(days)))}
      >
        {halfLives(goal).map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </SelectField>
    </>
  )
}
