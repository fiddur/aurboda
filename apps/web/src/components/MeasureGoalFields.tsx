import {
  type ActivityMeasure,
  activityMeasureUnits,
  exerciseMuscleGroups,
  exerciseMuscleInfo,
  type MeasureGoal,
  type MeasureGoalAggregation,
  muscleGroupFilter,
} from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'

import { muscleFilterPath } from '../pages/Chart/chartMeasures'
import { type ActivityTypeDefinition, fetchActivityFieldValues } from '../state/api'
import { measureFilter, measureOptions } from '../utils/measures'
import {
  setActivityType,
  setAggregation,
  setExerciseFilter,
  setMeasure,
  setMuscleGroupFilter,
} from './measureGoalEdits'

interface MeasureGoalFieldsProps {
  goal: MeasureGoal
  /** The activity types with list items to measure. */
  types: ActivityTypeDefinition[]
  onEdit: (edit: (goal: MeasureGoal) => MeasureGoal) => void
  onBoundChange: (field: 'min' | 'max', value: string) => void
  onBoundBlur: () => void
}

const selectValue = (e: Event): string => (e.target as HTMLSelectElement).value

type GoalEdit = MeasureGoalFieldsProps['onEdit']

function ExerciseFilterField({
  filter,
  goal,
  onEdit,
}: {
  filter: { label: string; path: string }
  goal: MeasureGoal
  onEdit: GoalEdit
}) {
  const { data: fieldValues } = useQuery({
    queryFn: () => fetchActivityFieldValues(goal.activity_type, filter.path),
    queryKey: ['activity-field-values', goal.activity_type, filter.path],
    staleTime: 5 * 60 * 1000,
  })
  const onMuscleGroup = muscleGroupFilter(goal.filter_field, goal.filter_value) !== undefined
  const value = onMuscleGroup ? '' : (goal.filter_value ?? '')
  const valueKnown = !value || fieldValues?.values.some((v) => v.value === value)

  return (
    <div class="goal-field measure-field">
      <label>{filter.label}</label>
      <select
        value={value}
        onChange={(e) => onEdit((g) => setExerciseFilter(g, filter.path, selectValue(e)))}
      >
        <option value="">All</option>
        {!valueKnown && <option value={value}>{value}</option>}
        {fieldValues?.values.map((v) => (
          <option key={v.value} value={v.value}>
            {v.value}
          </option>
        ))}
      </select>
    </div>
  )
}

function MuscleGroupField({ goal, onEdit, path }: { goal: MeasureGoal; onEdit: GoalEdit; path: string }) {
  const muscle = muscleGroupFilter(goal.filter_field, goal.filter_value)
  return (
    <div class="goal-field measure-field">
      <label>Muscle group</label>
      <select
        value={muscle?.group ?? ''}
        onChange={(e) => onEdit((g) => setMuscleGroupFilter(g, path, selectValue(e)))}
      >
        <option value="">All</option>
        {exerciseMuscleGroups.map((group) => (
          <option key={group} value={group}>
            {exerciseMuscleInfo[group].name}
          </option>
        ))}
      </select>
    </div>
  )
}

export function MeasureGoalFields({
  goal,
  types,
  onEdit,
  onBoundChange,
  onBoundBlur,
}: MeasureGoalFieldsProps) {
  const definition = types.find((t) => t.name === goal.activity_type)
  const filter = measureFilter(definition)
  const musclePath = muscleFilterPath(definition?.data_schema, 'set_count')
  const unit = activityMeasureUnits[goal.measure]
  const boundError = goal.min === undefined && goal.max === undefined ? 'field-error' : ''
  const typeKnown = types.some((t) => t.name === goal.activity_type)

  return (
    <>
      <div class="goal-field measure-field">
        <label>Activity type</label>
        <select
          value={goal.activity_type}
          onChange={(e) => onEdit((g) => setActivityType(g, selectValue(e)))}
        >
          {!typeKnown && <option value={goal.activity_type}>{goal.activity_type}</option>}
          {types.map((t) => (
            <option key={t.name} value={t.name}>
              {t.display_name}
            </option>
          ))}
        </select>
      </div>

      {filter && <ExerciseFilterField filter={filter} goal={goal} onEdit={onEdit} />}

      {musclePath && <MuscleGroupField goal={goal} onEdit={onEdit} path={musclePath} />}

      <div class="goal-field measure-field">
        <label>Measure</label>
        <select
          value={goal.measure}
          onChange={(e) => onEdit((g) => setMeasure(g, selectValue(e) as ActivityMeasure))}
        >
          {measureOptions().map(({ label, value }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </div>

      <div class="goal-field measure-field aggregation-field">
        <label>Aggregation</label>
        <select
          value={goal.aggregation}
          onChange={(e) => onEdit((g) => setAggregation(g, selectValue(e) as MeasureGoalAggregation))}
        >
          <option value="max">Max</option>
          <option value="sum">Sum</option>
        </select>
      </div>

      <div class={`goal-field min-field ${boundError}`}>
        <label>Min</label>
        <div class="input-with-unit">
          <input
            type="number"
            step="any"
            value={goal.min ?? ''}
            onInput={(e) => onBoundChange('min', (e.target as HTMLInputElement).value)}
            onBlur={onBoundBlur}
            placeholder="-"
          />
          <span class="unit">{unit}</span>
        </div>
      </div>

      <div class={`goal-field max-field ${boundError}`}>
        <label>Max</label>
        <div class="input-with-unit">
          <input
            type="number"
            step="any"
            value={goal.max ?? ''}
            onInput={(e) => onBoundChange('max', (e.target as HTMLInputElement).value)}
            onBlur={onBoundBlur}
            placeholder="-"
          />
          <span class="unit">{unit}</span>
        </div>
      </div>
    </>
  )
}
