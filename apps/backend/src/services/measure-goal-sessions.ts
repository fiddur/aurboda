import { type MeasureGoal, muscleGroupFilter } from '@aurboda/api-spec'

import { round2 } from './muscle-group-measures.ts'
import {
  type MeasuredActivity,
  measureFilter,
  queryMeasuredActivities,
  queryMuscleGroupMeasuredActivities,
} from './queries/activity-measure-series.ts'

type GoalFilter = Pick<MeasureGoal, 'activity_type' | 'filter_field' | 'filter_value'>

/** A measure goal's sessions with their measures: over one exercise, one muscle group (weighted) or all items. */
export const measureGoalSessions = (
  user: string,
  goal: GoalFilter,
  start: Date,
  end: Date,
): Promise<MeasuredActivity[]> => {
  const muscle = muscleGroupFilter(goal.filter_field, goal.filter_value)
  return muscle
    ? queryMuscleGroupMeasuredActivities(user, goal.activity_type, start, end, muscle)
    : queryMeasuredActivities(
        user,
        goal.activity_type,
        start,
        end,
        measureFilter(goal.filter_field, goal.filter_value),
      )
}

/** Muscle-group goals are weighted sums: rounded to two decimals as the charts round them. */
export const measureGoalRound = (goal: GoalFilter): ((value: number) => number) =>
  muscleGroupFilter(goal.filter_field, goal.filter_value) ? round2 : (value) => value
