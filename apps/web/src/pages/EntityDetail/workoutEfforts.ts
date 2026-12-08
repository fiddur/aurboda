import type { ActivityStatRow } from './activityStats'

export const WORKOUT_EFFORT_SOURCE = 'workout_heart_rate'

export const WORKOUT_EFFORTS = [
  { label: 'Heart rate recovery', metric: 'heart_rate_recovery', unit: 'bpm' },
  { label: 'Longest steady effort', metric: 'longest_steady_effort', unit: 'min' },
] as const

export interface EffortPoint {
  metric: string
  source: string
  time: Date
  value: number
}

/** A row per workout effort Aurboda stored for the workout starting at one of `starts`; none without a point. */
export const workoutEffortRows = (points: EffortPoint[], starts: Date[]): ActivityStatRow[] => {
  const startTimes = new Set(starts.map((start) => start.getTime()))
  return WORKOUT_EFFORTS.flatMap(({ label, metric, unit }) => {
    const point = points.find(
      (p) => p.metric === metric && p.source === WORKOUT_EFFORT_SOURCE && startTimes.has(p.time.getTime()),
    )
    return point ? [{ label, value: `${point.value} ${unit}` }] : []
  })
}
