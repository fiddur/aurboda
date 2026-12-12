import {
  type CustomMetricDefinition,
  type HrZoneThresholds,
  sameUnit,
  workoutEffortMetrics,
  workoutEffortSource,
} from '@aurboda/api-spec'

import type { TimeSeriesPoint } from '../../db/types.ts'

import { mutateDerivedMetricStamp } from '../../db/index.ts'
import { catalogMetricDefinition, getCatalogMetric, loadMetricCatalog } from '../metric-catalog.ts'
import { effortWindow, type EffortWorkout, workoutEffortPoints } from './efforts.ts'
import {
  CHUNK_MS,
  decodeState,
  effortRulesKey,
  forwardStart,
  nextFillChunk,
  parseState,
  recheckDue,
  serializeState,
  settleChunk,
  withDirtyMark,
  withFillComplete,
  withFilled,
  withStart,
  WORKOUT_EFFORTS_STATE_NAME,
  type WorkoutEffortsState,
} from './state.ts'

export const MAX_CHUNKS_PER_RUN = 12

export interface WorkoutEffortsDeps {
  getHrZones: (user: string) => Promise<HrZoneThresholds>
  /** The workouts after merges, overrides and rules, of every workout type, in the range, marked endurance or not */
  getWorkoutActivities: (user: string, start: Date, end: Date) => Promise<EffortWorkout[]>
  getEarliestWorkoutStart: (user: string) => Promise<Date | undefined>
  /** Heart rate in 10-second averages from each window's start, from the window's densest source; index-aligned with `windows` */
  getHeartRateBins: (user: string, windows: { end: Date; start: Date }[]) => Promise<[Date, number][][]>
  getCustomMetricDefinitions: (user: string) => Promise<CustomMetricDefinition[]>
  /** Adds the catalogue metric to the user's metrics unless they have one of that name; gives the unit it has */
  adoptCatalogMetric: (user: string, definition: CustomMetricDefinition) => Promise<string>
  reconcileTimeSeries: (
    user: string,
    source: string,
    metrics: readonly string[],
    points: TimeSeriesPoint[],
    options: { keep_deleted: boolean; range: { end: Date; start: Date } },
  ) => Promise<{ removed: number; written: number }>
  getDerivedMetricStamp: (user: string, name: string) => Promise<string | null>
  mutateDerivedMetricStamp: (
    user: string,
    name: string,
    mutate: (current: string | null) => string,
  ) => Promise<string>
}

export interface WorkoutEffortsRefreshResult {
  chunks: number
  complete: boolean
  removed: number
  written: number
}

const catalogDefinitions = (): Map<string, CustomMetricDefinition> => {
  const catalog = loadMetricCatalog()
  return new Map(
    workoutEffortMetrics.map((metric) => {
      const entry = getCatalogMetric(catalog, metric)
      if (!entry) throw new Error(`Metric catalogue has no ${metric}`)
      return [metric, catalogMetricDefinition(entry)]
    }),
  )
}

/**
 * Brings the stored heart rate recovery and longest steady effort of the user's workouts up to date, in at most
 * `MAX_CHUNKS_PER_RUN` chunks of workouts: first the workouts marked dirty and those of the last 48 hours (hourly),
 * oldest first, then the history not computed yet, newest first. A run that used its budget stops; the next goes on.
 */
export const refreshWorkoutEfforts = async (
  user: string,
  deps: WorkoutEffortsDeps,
  now: Date = new Date(),
): Promise<WorkoutEffortsRefreshResult> => {
  const [zones, stamp] = await Promise.all([
    deps.getHrZones(user),
    deps.getDerivedMetricStamp(user, WORKOUT_EFFORTS_STATE_NAME),
  ])
  const rules = effortRulesKey(zones)
  const effortRules = { hard_bpm: zones[4], steady_bpm: zones[2] }
  let state = parseState(stamp, rules)
  const result: WorkoutEffortsRefreshResult = { chunks: 0, complete: false, removed: 0, written: 0 }

  const mutate = async (change: (current: WorkoutEffortsState) => WorkoutEffortsState) => {
    const stored = await deps.mutateDerivedMetricStamp(user, WORKOUT_EFFORTS_STATE_NAME, (current) =>
      serializeState(change(parseState(current, rules))),
    )
    state = parseState(stored, rules)
  }

  let definitions: CustomMetricDefinition[] | undefined
  const catalog = catalogDefinitions()
  const writableMetrics = async (points: TimeSeriesPoint[]): Promise<string[]> => {
    definitions ??= await deps.getCustomMetricDefinitions(user)
    const writable: string[] = []
    for (const [metric, definition] of catalog) {
      const own = definitions.find((d) => d.name === metric)
      if (own) {
        if (sameUnit(own.unit, definition.unit)) writable.push(metric)
        continue
      }
      if (!points.some((p) => p.metric === metric)) {
        writable.push(metric)
        continue
      }
      const unit = await deps.adoptCatalogMetric(user, definition)
      definitions.push({ ...definition, unit })
      if (sameUnit(unit, definition.unit)) writable.push(metric)
    }
    return writable
  }

  const computeChunk = async (start: Date, end: Date) => {
    const workouts = (await deps.getWorkoutActivities(user, start, end)).filter(
      (w): w is EffortWorkout & { end_time: Date } =>
        w.end_time !== undefined && w.start_time >= start && w.start_time < end,
    )
    const bins = workouts.length > 0 ? await deps.getHeartRateBins(user, workouts.map(effortWindow)) : []
    const points = workoutEffortPoints(workouts, bins, effortRules)
    const metrics = await writableMetrics(points)
    result.chunks++
    if (metrics.length === 0) return
    const written = await deps.reconcileTimeSeries(
      user,
      workoutEffortSource,
      metrics,
      points.filter((p) => metrics.includes(p.metric)),
      { keep_deleted: true, range: { end, start } },
    )
    result.removed += written.removed
    result.written += written.written
  }

  if (!state.computed_from) await mutate((current) => withStart(current, now))

  const recheck = recheckDue(state, now)
  let cursor = forwardStart(state, now)
  while (cursor && result.chunks < MAX_CHUNKS_PER_RUN) {
    const revBefore = state.dirty_rev
    const end = new Date(Math.min(cursor.getTime() + CHUNK_MS, now.getTime()))
    await computeChunk(cursor, end)
    let next: Date | undefined
    await mutate((current) => {
      const settled = settleChunk(current, revBefore, end, now)
      next = settled.next
      return recheck ? { ...settled.state, rechecked_at: now.toISOString() } : settled.state
    })
    cursor = next
  }

  let earliest: { start: Date | undefined } | undefined
  while (!state.complete && state.computed_from && result.chunks < MAX_CHUNKS_PER_RUN) {
    const revBefore = state.dirty_rev
    const computedFrom = state.computed_from
    earliest ??= { start: await deps.getEarliestWorkoutStart(user) }
    const chunk = nextFillChunk(state, earliest.start)
    if (!chunk) {
      await mutate((current) => withFillComplete(current, computedFrom, revBefore))
      break
    }
    await computeChunk(chunk.start, chunk.end)
    const reached = earliest.start
    await mutate((current) => withFilled(current, chunk, reached, revBefore))
  }

  result.complete = state.complete === true
  return result
}

/** The stored workout efforts from `from` on are recomputed on the next refresh. */
export const markWorkoutEffortsDirty = (
  user: string,
  from: Date,
  mutate: WorkoutEffortsDeps['mutateDerivedMetricStamp'] = mutateDerivedMetricStamp,
): Promise<string> =>
  mutate(user, WORKOUT_EFFORTS_STATE_NAME, (current) =>
    serializeState(withDirtyMark(decodeState(current), from)),
  )
