import {
  type ActivityMeasure,
  exerciseMuscleGroups,
  exerciseMuscleInfo,
  type MeasureGoal,
  type MeasureGoalAggregation,
  muscleGroupFilter,
} from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { useId } from 'preact/hooks'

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
}

const selectValue = (e: Event): string => (e.target as HTMLSelectElement).value

type GoalEdit = MeasureGoalFieldsProps['onEdit']

/** Narrows a measure to one item value, such as an exercise; an empty value is all of them. */
export function ExerciseFilterField({
  activityType,
  filter,
  onChange,
  value,
}: {
  activityType: string
  filter: { label: string; path: string }
  onChange: (value: string) => void
  value: string
}) {
  const id = useId()
  const { data: fieldValues } = useQuery({
    queryFn: () => fetchActivityFieldValues(activityType, filter.path),
    queryKey: ['activity-field-values', activityType, filter.path],
    staleTime: 5 * 60 * 1000,
  })
  const valueKnown = !value || fieldValues?.values.some((v) => v.value === value)

  return (
    <div class="goal-field measure-field">
      <label for={id}>{filter.label}</label>
      <select id={id} value={value} onChange={(e) => onChange(selectValue(e))}>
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
  const id = useId()
  const muscle = muscleGroupFilter(goal.filter_field, goal.filter_value)
  return (
    <div class="goal-field measure-field">
      <label for={id}>Muscle group</label>
      <select
        id={id}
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

export function MeasureGoalFields({ goal, types, onEdit }: MeasureGoalFieldsProps) {
  const typeId = useId()
  const measureId = useId()
  const aggregationId = useId()
  const definition = types.find((t) => t.name === goal.activity_type)
  const filter = measureFilter(definition)
  const musclePath = muscleFilterPath(definition?.data_schema, 'set_count')
  const onMuscleGroup = muscleGroupFilter(goal.filter_field, goal.filter_value) !== undefined
  const typeKnown = types.some((t) => t.name === goal.activity_type)

  return (
    <>
      <div class="goal-field measure-field">
        <label for={typeId}>Activity type</label>
        <select
          id={typeId}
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

      {filter && (
        <ExerciseFilterField
          activityType={goal.activity_type}
          filter={filter}
          value={onMuscleGroup ? '' : (goal.filter_value ?? '')}
          onChange={(value) => onEdit((g) => setExerciseFilter(g, filter.path, value))}
        />
      )}

      {musclePath && <MuscleGroupField goal={goal} onEdit={onEdit} path={musclePath} />}

      <div class="goal-field measure-field">
        <label for={measureId}>Measure</label>
        <select
          id={measureId}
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
        <label for={aggregationId}>Aggregation</label>
        <select
          id={aggregationId}
          value={goal.aggregation}
          onChange={(e) => onEdit((g) => setAggregation(g, selectValue(e) as MeasureGoalAggregation))}
        >
          <option value="max">Max</option>
          <option value="sum">Sum</option>
        </select>
      </div>
    </>
  )
}
