import {
  type WorkoutEffortMetric,
  workoutEffortMetrics,
  workoutEffortSource,
  workoutEffortUnits,
} from '@aurboda/api-spec'

import type { ActivityStatRow } from './activityStats'

const WORKOUT_EFFORT_LABELS: Record<WorkoutEffortMetric, string> = {
  heart_rate_recovery: 'Heart rate recovery',
  longest_steady_effort: 'Longest steady effort',
}

export interface EffortPoint {
  metric: string
  source: string
  time: Date
  value: number
}

/** A row per workout effort Aurboda stored for the workout starting at one of `starts`; none without a point. */
export const workoutEffortRows = (points: EffortPoint[], starts: Date[]): ActivityStatRow[] => {
  const startTimes = new Set(starts.map((start) => start.getTime()))
  return workoutEffortMetrics.flatMap((metric) => {
    const point = points.find(
      (p) => p.metric === metric && p.source === workoutEffortSource && startTimes.has(p.time.getTime()),
    )
    return point
      ? [{ label: WORKOUT_EFFORT_LABELS[metric], value: `${point.value} ${workoutEffortUnits[metric]}` }]
      : []
  })
}
