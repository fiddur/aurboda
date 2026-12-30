import {
  activityMeasureUnits,
  type CustomMetricDefinition,
  getMetricUnit,
  type ScorecardArea,
  type ScorecardRecordMeasure,
  type ScorecardRow,
  type ScorecardSource,
  type StoredExerciseCatalogEntry,
  type StoredMetricCatalog,
} from '@aurboda/api-spec'

import type { ExerciseSession, loadSessions, ResolverOf } from '../queries/muscle-group-history.ts'
import type { ScorecardSubject, UnitOf } from './score.ts'

import { isWorkingItem, normalizeItemValue } from '../activity-measures.ts'
import { getCatalogMetric } from '../metric-catalog.ts'
import { STRENGTH_SCORE_ACTIVITY_TYPE, STRENGTH_SCORE_PATH } from '../strength-score-metrics/refresh.ts'
import { bodyweightLookup } from '../strength-score.ts'
import {
  exerciseRef,
  type MetricSample,
  type RecordCandidate,
  recordKey,
  type Result,
  type ScorecardInputs,
} from './values.ts'

export interface ScorecardLoadDeps {
  getCustomMetricDefinitions: (user: string) => Promise<CustomMetricDefinition[]>
  getTimeSeriesWithSource: (user: string, metric: string, start: Date, end: Date) => Promise<MetricSample[]>
  getUserSettings: (user: string) => Promise<{ sex?: ScorecardSubject['sex'] | null } | null>
  loadSessions: typeof loadSessions
  metricCatalog: () => StoredMetricCatalog
}

export interface LoadedScorecard {
  inputs: ScorecardInputs
  /** The sex setting, with the height and bodyweight latest at or before the moment scored. */
  subjectAt: (at: Date) => ScorecardSubject
  unitOf: UnitOf
}

const sourcesOf = (row: ScorecardRow): ScorecardSource[] =>
  row.paired_source ? [row.source, row.paired_source] : [row.source]

const rowsOf = (areas: ScorecardArea[]): ScorecardRow[] => areas.flatMap((a) => a.rows)

/** What a definition's rows read: the metrics, the record exercises, and whether a level is per height or bodyweight. */
export const neededInputs = (areas: ScorecardArea[]) => {
  const metrics = new Set<string>()
  const exercises = new Set<string>()
  let height = false
  let bodyweight = false
  for (const row of rowsOf(areas)) {
    for (const source of sourcesOf(row)) {
      if (source.type === 'metric') metrics.add(source.metric)
      else exercises.add(exerciseRef(source))
    }
    for (const level of [row.reference, row.minimum]) {
      if (level?.per === 'height') height = true
      if (level?.per === 'bodyweight') bodyweight = true
    }
  }
  return { bodyweight, exercises, height, metrics }
}

const positive = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined

const round1 = (v: number): number => Math.round(v * 10) / 10

const measuresOf = (item: Record<string, unknown>): (readonly [ScorecardRecordMeasure, number])[] => {
  const reps = positive(item.reps)
  const time = positive(item.time)
  const weight = positive(item.weight)
  return [
    ...(reps !== undefined ? [['max_reps', reps] as const] : []),
    ...(time !== undefined ? [['max_time', time] as const] : []),
    ...(weight !== undefined ? [['max_weight', weight] as const] : []),
    ...(weight !== undefined && reps !== undefined
      ? [['e1rm', round1(weight * (1 + reps / 30))] as const]
      : []),
  ]
}

/**
 * Per exercise and measure, a candidate for every working set of the exercise, timed at its session's start, in time
 * order. A logged name counts for a `key:` exercise when it resolves to that catalogue entry through the resolver of
 * the type the session was logged as, and for a `name:` exercise when it equals it normalised.
 */
export const recordCandidates = (
  sessions: ExerciseSession[],
  key: string,
  resolverOf: ResolverOf,
  exercises: Set<string>,
): Map<string, RecordCandidate[]> => {
  const candidates = new Map<string, RecordCandidate[]>()
  const entries = new Map<string, StoredExerciseCatalogEntry | undefined>()
  const entryOf = (activityType: string, value: string, normalized: string) =>
    entries.getOrInsertComputed(`${activityType}\u0000${normalized}`, () => resolverOf(activityType)(value))
  const sorted = sessions.toSorted((a, b) => a.start_time.getTime() - b.start_time.getTime())
  for (const session of sorted) {
    for (const item of session.items) {
      if (!isWorkingItem(item)) continue
      const normalized = normalizeItemValue(item[key])
      if (normalized === undefined) continue
      const entry = entryOf(session.activity_type, String(item[key]).trim(), normalized)
      const refs = [`name:${normalized}`, ...(entry ? [`key:${entry.key}`] : [])].filter((r) =>
        exercises.has(r),
      )
      if (refs.length === 0) continue
      for (const [measure, value] of measuresOf(item)) {
        for (const ref of refs) {
          candidates
            .getOrInsertComputed(recordKey(ref, measure), () => [])
            .push({ time: session.start_time, value })
        }
      }
    }
  }
  return candidates
}

const toSeries = (samples: MetricSample[]): [Date, number][] => samples.map((s) => [s.time, s.value])

/** Loads only what the definition's rows need, as of `at`; with `from` only results from then on. */
export const loadScorecardInputs = async (
  user: string,
  areas: ScorecardArea[],
  at: Date,
  now: Date,
  deps: ScorecardLoadDeps,
  from: Date = new Date(0),
): Promise<LoadedScorecard & { subjectChanges: Date[]; weights: Result[] }> => {
  const needed = neededInputs(areas)
  const epoch = new Date(0)
  const latest = new Date(Math.max(at.getTime(), now.getTime()))
  const [settings, customMetrics, metricSeries, sessions, heights, weights] = await Promise.all([
    deps.getUserSettings(user),
    needed.metrics.size > 0 ? deps.getCustomMetricDefinitions(user) : Promise.resolve([]),
    Promise.all(
      [...needed.metrics].map(
        async (metric) => [metric, await deps.getTimeSeriesWithSource(user, metric, from, at)] as const,
      ),
    ),
    needed.exercises.size > 0
      ? deps.loadSessions(user, STRENGTH_SCORE_ACTIVITY_TYPE, STRENGTH_SCORE_PATH, { end: at, start: from })
      : Promise.resolve(undefined),
    needed.height ? deps.getTimeSeriesWithSource(user, 'height', epoch, latest) : Promise.resolve([]),
    needed.bodyweight ? deps.getTimeSeriesWithSource(user, 'weight', epoch, latest) : Promise.resolve([]),
  ])
  const records =
    sessions?.success === true
      ? recordCandidates(
          sessions.data.sessions,
          sessions.data.key,
          sessions.data.resolverOf,
          needed.exercises,
        )
      : new Map<string, RecordCandidate[]>()
  const heightAt = bodyweightLookup(toSeries(heights))
  const bodyweightAt = bodyweightLookup(toSeries(weights))
  const sex = settings?.sex ?? undefined
  const catalog = deps.metricCatalog()
  const unitOf: UnitOf = ({ source }) =>
    source.type === 'record'
      ? activityMeasureUnits[source.measure]
      : (getMetricUnit(source.metric, customMetrics) ?? getCatalogMetric(catalog, source.metric)?.unit)
  return {
    inputs: { metrics: new Map(metricSeries), records },
    subjectAt: (moment) => {
      const heightM = heightAt(moment)
      const bodyweight = bodyweightAt(moment)
      return {
        ...(sex !== undefined && { sex }),
        ...(heightM !== undefined && { height_cm: heightM * 100 }),
        ...(bodyweight !== undefined && { bodyweight_kg: bodyweight }),
      }
    },
    subjectChanges: [...heights, ...weights].map(({ time }) => time),
    unitOf,
    weights: weights.map(({ time, value }) => ({ at: time, value })),
  }
}
