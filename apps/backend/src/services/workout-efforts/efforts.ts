import type { DataSource } from '@aurboda/api-spec'

import type { TimeSeriesPoint } from '../../db/types.ts'

/** Its own source, so the stored values are told from typed ones (source `aurboda`) and never replace them. */
export const WORKOUT_EFFORT_SOURCE: DataSource = 'workout_heart_rate'

export const WORKOUT_EFFORT_METRICS = ['heart_rate_recovery', 'longest_steady_effort'] as const
export type WorkoutEffortMetric = (typeof WORKOUT_EFFORT_METRICS)[number]

export const WORKOUT_EFFORT_UNITS: Record<WorkoutEffortMetric, string> = {
  heart_rate_recovery: 'bpm',
  longest_steady_effort: 'min',
}

export const BIN_SECONDS = 10
export const BIN_INTERVAL = `${BIN_SECONDS} seconds`
export const HARD_BINS = 12
/** Bins after the first bin past the effort: 60 seconds after its last bin, then 10 seconds later, then earlier. */
export const RECOVERY_READING_OFFSETS = [5, 6, 4] as const
export const MIN_STEADY_MINUTES = 10
export const MIN_VALID_BPM = 30
export const MAX_VALID_BPM = 230
export const MAX_WORKOUT_MS = 12 * 60 * 60 * 1000
export const WINDOW_TAIL_MS = 90 * 1000

const BIN_MS = BIN_SECONDS * 1000
const BINS_PER_MINUTE = 60 / BIN_SECONDS

export interface EffortRules {
  hard_bpm: number
  steady_bpm: number
}

export interface EffortWorkout {
  end_time?: Date
  start_time: Date
}

/** The heart rate read for a workout: from its start to its end (at most 12 hours on), and 90 seconds more. */
export const effortWindow = (workout: { end_time: Date; start_time: Date }): { end: Date; start: Date } => {
  const start = workout.start_time.getTime()
  const end = Math.min(workout.end_time.getTime(), start + MAX_WORKOUT_MS)
  return { end: new Date(end + WINDOW_TAIL_MS), start: workout.start_time }
}

/** The bins by number from the window start; an average outside 30..230 bpm counts as missing. */
const numberBins = (bins: readonly [Date, number][], windowStart: Date): Map<number, number> =>
  new Map(
    bins
      .filter(([, bpm]) => bpm >= MIN_VALID_BPM && bpm <= MAX_VALID_BPM)
      .map(([time, bpm]) => [Math.round((time.getTime() - windowStart.getTime()) / BIN_MS), bpm]),
  )

/** The largest drop in the minute after 2 minutes at or above `hardBpm`, in whole bpm. */
export const heartRateRecovery = (
  bins: readonly [Date, number][],
  windowStart: Date,
  hardBpm: number,
): number | undefined => {
  const numbered = numberBins(bins, windowStart)
  if (numbered.size === 0) return undefined
  const last = Math.max(...numbered.keys())
  let hardRun = 0
  let largest: number | undefined
  for (let k = 0; k <= last + 1; k++) {
    if (hardRun >= HARD_BINS) {
      const effortEnd = numbered.get(k - 1) as number
      const after = RECOVERY_READING_OFFSETS.map((offset) => numbered.get(k + offset)).find(
        (bpm) => bpm !== undefined,
      )
      if (after !== undefined) largest = Math.max(largest ?? -Infinity, effortEnd - after)
    }
    const bpm = numbered.get(k)
    hardRun = bpm !== undefined && bpm >= hardBpm ? hardRun + 1 : 0
  }
  return largest !== undefined && largest > 0 ? Math.round(largest) : undefined
}

/**
 * The longest run of minutes at or above `steadyBpm`, bridging single minutes below or missing, in whole minutes.
 * Only the whole minutes of the session count: a minute ending after `durationMs` is not read.
 */
export const longestSteadyMinutes = (
  bins: readonly [Date, number][],
  windowStart: Date,
  steadyBpm: number,
  durationMs: number,
): number | undefined => {
  const wholeMinutes = Math.floor(Math.min(durationMs, MAX_WORKOUT_MS) / 60_000)
  const perMinute = new Map<number, number[]>()
  for (const [bin, bpm] of numberBins(bins, windowStart)) {
    const minute = Math.floor(bin / BINS_PER_MINUTE)
    if (minute < 0 || minute >= wholeMinutes) continue
    perMinute.set(minute, [...(perMinute.get(minute) ?? []), bpm])
  }
  if (perMinute.size === 0) return undefined
  const steady = (minute: number): boolean => {
    const values = perMinute.get(minute)
    return values !== undefined && values.reduce((sum, v) => sum + v, 0) / values.length >= steadyBpm
  }
  const last = Math.max(...perMinute.keys())
  let longest = 0
  let runStart: number | undefined
  for (let m = 0; m <= last + 1; m++) {
    const inRun = steady(m) || (m > 0 && steady(m - 1) && steady(m + 1))
    if (inRun) runStart ??= m
    else if (runStart !== undefined) {
      longest = Math.max(longest, m - runStart)
      runStart = undefined
    }
  }
  return longest >= MIN_STEADY_MINUTES ? longest : undefined
}

/**
 * One point per metric and workout with an end, stamped at the workout's start; `binsPerWorkout` is index-aligned
 * with `workouts`. Of two workouts with the same start, the larger value is kept.
 */
export const workoutEffortPoints = (
  workouts: readonly EffortWorkout[],
  binsPerWorkout: readonly (readonly [Date, number][])[],
  rules: EffortRules,
): TimeSeriesPoint[] => {
  const best = new Map<string, TimeSeriesPoint>()
  const add = (metric: WorkoutEffortMetric, time: Date, value: number | undefined) => {
    if (value === undefined) return
    const key = `${metric}|${time.getTime()}`
    const stored = best.get(key)
    if (stored && stored.value >= value) return
    best.set(key, { metric, source: WORKOUT_EFFORT_SOURCE, time, unit: WORKOUT_EFFORT_UNITS[metric], value })
  }
  workouts.forEach((workout, i) => {
    if (!workout.end_time) return
    const bins = binsPerWorkout[i] ?? []
    add(
      'heart_rate_recovery',
      workout.start_time,
      heartRateRecovery(bins, workout.start_time, rules.hard_bpm),
    )
    add(
      'longest_steady_effort',
      workout.start_time,
      longestSteadyMinutes(
        bins,
        workout.start_time,
        rules.steady_bpm,
        workout.end_time.getTime() - workout.start_time.getTime(),
      ),
    )
  })
  return [...best.values()]
}
