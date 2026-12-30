/** Reads what an improvement challenge is measured on: metric readings, or the records of one exercise. */
import {
  type ActivityMeasure,
  type ChallengeBreakdownItem,
  type ChallengeEffectiveBucketSize,
  recordMeasures,
  strengthScoreGroups,
  strengthScoreMetricOf,
  strengthScoreMetrics,
} from '@aurboda/api-spec'
import { createHash } from 'node:crypto'

import type { ChallengeSpecFields } from '../db/index.ts'

import {
  expandActivityTypes,
  getMetricChangeAggregates,
  getStrengthScoreInputAggregates,
  getTimeBucketStarts,
  getTimeSeriesWithSource,
} from '../db/index.ts'
import { normalizeItemValue } from './activity-measures.ts'
import {
  baselineSince,
  compositeBreakdown,
  compositeLevels,
  compositeReadings,
  type Improvement,
  improvementLevels,
  improvementSeries,
  type Reading,
} from './challenge-improvement.ts'
import {
  MILESTONE_POINTS,
  MILESTONE_RECORD,
  type MilestoneRow,
  type MilestoneRows,
  SINGLE_ROW,
} from './challenge-milestones.ts'
import { dayEndInTz, dayKey, dayStartInTz } from './day-keys.ts'
import { loadExerciseCatalog } from './exercise-catalog.ts'
import { dataStamp } from './fitness-score-metrics/stamp.ts'
import { measureFilter, queryMeasuredActivities } from './queries/activity-measure-series.ts'
import { loadSessions } from './queries/muscle-group-history.ts'
import { recordCandidates } from './scorecard/load.ts'
import { recordKey } from './scorecard/values.ts'

export interface ImprovementWindow {
  /** Exclusive */
  end: Date
  start: Date
  tz: string
}

type RecordMeasure = (typeof recordMeasures)[number]

const isRecordMeasure = (measure: ActivityMeasure | null): measure is RecordMeasure =>
  (recordMeasures as readonly unknown[]).includes(measure)

/**
 * A strength score is stored once per local day, stamped at noon and worth the score at the end of that day.
 * It is read as of the end of the challenge's day of the same date, so that a workout on the first day is not
 * in the start value, one on the day before is no gain, and one on the last day counts to the end, also for a
 * member in another time zone.
 */
const strengthReadings = async (
  user: string,
  metric: string,
  { end, start, tz }: ImprovementWindow,
  now: Date,
): Promise<Reading[]> => {
  const from = dayStartInTz(dayKey(baselineSince(start), tz), tz)
  const latest = Math.min(now.getTime(), end.getTime() - 1)
  const rows = await getTimeSeriesWithSource(user, metric, from, end)
  return rows.map(({ time, value }) => ({
    time: new Date(Math.min(dayEndInTz(dayKey(time, tz), tz).getTime(), latest)),
    value,
  }))
}

const isStrengthScore = (metric: string): boolean =>
  (strengthScoreMetrics as readonly string[]).includes(metric)

export interface ImprovementReadings {
  /** What the overall strength score is made of: the muscle groups */
  breakdown?: ChallengeBreakdownItem[]
  /** The same muscle groups with every level since the start, for the ones that have a start value */
  groups?: MilestoneRow[]
  readings: Reading[]
}

const metricReadings = async (
  user: string,
  metric: string,
  window: ImprovementWindow,
  now: Date,
): Promise<ImprovementReadings> => {
  if (metric === strengthScoreMetricOf()) {
    const groups = await Promise.all(
      strengthScoreGroups.map(async (id) => ({
        id,
        readings: await strengthReadings(user, strengthScoreMetricOf(id), window, now),
      })),
    )
    return {
      breakdown: compositeBreakdown(groups, window),
      groups: compositeLevels(groups, window).map((group) => ({
        ...group,
        daily: true,
        step: MILESTONE_POINTS,
      })),
      readings: compositeReadings(
        groups.map(({ readings }) => readings),
        window.start,
      ),
    }
  }
  if (isStrengthScore(metric)) {
    return { readings: await strengthReadings(user, metric, window, now) }
  }
  return { readings: await getTimeSeriesWithSource(user, metric, baselineSince(window.start), window.end) }
}

/**
 * Every working set of the exercise with the measure: under any logged name of the same catalogue exercise,
 * or, for an exercise the catalogue does not know, under the same name.
 */
const recordReadings = async (
  user: string,
  spec: ChallengeSpecFields,
  measure: RecordMeasure,
  window: ImprovementWindow,
): Promise<Reading[]> => {
  const value = spec.filter_value ?? ''
  const field = spec.filter_field ?? ''
  const period = { end: new Date(window.end.getTime() - 1), start: baselineSince(window.start) }
  const loaded = await loadSessions(user, spec.pattern, field, period)
  if (!loaded.success) {
    const measured = await queryMeasuredActivities(
      user,
      spec.pattern,
      period.start,
      period.end,
      measureFilter(field, value),
    )
    return measured.flatMap(({ activity, measures }) =>
      measures[measure] === undefined ? [] : [{ time: activity.start_time, value: measures[measure] }],
    )
  }
  const { key, resolverOf, sessions } = loaded.data
  const entry = resolverOf(spec.pattern)(value)
  const exercise = entry ? `key:${entry.key}` : `name:${normalizeItemValue(value) ?? ''}`
  return (
    recordCandidates(sessions, key, resolverOf, new Set([exercise])).get(recordKey(exercise, measure)) ?? []
  )
}

/** What the member's improvement is read from, from 90 days before the start of the window. */
export const loadImprovementReadings = async (
  user: string,
  spec: ChallengeSpecFields,
  window: ImprovementWindow,
  now: Date,
): Promise<ImprovementReadings> => {
  if (spec.source_type === 'metric') return metricReadings(user, spec.pattern, window, now)
  return {
    readings: isRecordMeasure(spec.measure) ? await recordReadings(user, spec, spec.measure, window) : [],
  }
}

const improvementInput = (
  spec: ChallengeSpecFields,
  readings: Reading[],
  { end, start, tz }: ImprovementWindow,
) =>
  ({
    dayOf: (time: Date) => dayKey(time, tz),
    end,
    level: spec.source_type === 'metric' ? 'latest' : 'best',
    readings,
    start,
  }) as const

export const scoreImprovement = async (
  user: string,
  spec: ChallengeSpecFields,
  readings: Reading[],
  window: ImprovementWindow & { bucketSize: ChallengeEffectiveBucketSize },
): Promise<Improvement> => {
  const { bucketSize, end, start, tz } = window
  const times = [...new Set(readings.map((r) => r.time.getTime()))].filter(
    (time) => time >= start.getTime() && time < end.getTime(),
  )
  const starts = await getTimeBucketStarts(
    user,
    times.map((time) => new Date(time)),
    bucketSize,
    tz,
  )
  const buckets = new Map(times.map((time, i) => [time, starts[i].toISOString()]))
  return improvementSeries({
    ...improvementInput(spec, readings, window),
    bucketOf: (time) => buckets.get(time.getTime()) ?? time.toISOString(),
  })
}

/** What the member can have got better at: each muscle group of the overall strength score, else the one measure. */
export const resolveImprovementMilestoneRows = async (
  user: string,
  spec: ChallengeSpecFields,
  window: ImprovementWindow,
  now: Date,
): Promise<MilestoneRows> => {
  const { groups, readings } = await loadImprovementReadings(user, spec, window, now)
  const input = improvementInput(spec, readings, window)
  const { total } = improvementSeries({ ...input, bucketOf: () => '' })
  const levels = improvementLevels(input)
  const step = spec.source_type === 'metric' ? MILESTONE_POINTS : MILESTONE_RECORD
  const daily = isStrengthScore(spec.pattern)
  return { rows: groups ?? (levels.length === 0 ? [] : [{ daily, id: SINGLE_ROW, levels, step }]), total }
}

const readMetrics = ({ pattern, source_type }: ChallengeSpecFields): string[] => {
  if (source_type !== 'metric') return []
  return pattern === strengthScoreMetricOf()
    ? strengthScoreGroups.map((id) => strengthScoreMetricOf(id))
    : [pattern]
}

/** A string that stays the same while nothing the member's improvement follows from has changed. */
export const improvementStamp = async (
  user: string,
  spec: ChallengeSpecFields,
  { end, start, tz }: ImprovementWindow,
  now: Date,
): Promise<string> => {
  const metrics = await getMetricChangeAggregates(user, readMetrics(spec))
  const types = spec.source_type === 'metric' ? [] : await expandActivityTypes(user, [spec.pattern])
  const records =
    types.length === 0
      ? undefined
      : {
          activity_types: types,
          aggregates: await getStrengthScoreInputAggregates(user, types),
          catalog_version: loadExerciseCatalog().version,
        }
  const day = dayKey(now < end ? now : end, tz)
  const stamp = JSON.stringify([spec, start, end, tz, day, ...dataStamp({ metrics, records })])
  return createHash('sha256').update(stamp).digest('hex')
}
