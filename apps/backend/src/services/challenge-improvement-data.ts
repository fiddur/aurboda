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

import type { ChallengeSpecFields } from '../db/index.ts'

import { getTimeBucketStarts, getTimeSeriesWithSource } from '../db/index.ts'
import { normalizeItemValue } from './activity-measures.ts'
import {
  baselineSince,
  compositeBreakdown,
  compositeReadings,
  type Improvement,
  improvementSeries,
  type Reading,
} from './challenge-improvement.ts'
import { dayEndInTz, dayKey, dayStartInTz } from './day-keys.ts'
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

export interface ImprovementReadings {
  /** What the overall strength score is made of: the muscle groups */
  breakdown?: ChallengeBreakdownItem[]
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
      readings: compositeReadings(
        groups.map(({ readings }) => readings),
        window.start,
      ),
    }
  }
  if ((strengthScoreMetrics as readonly string[]).includes(metric)) {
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

export const scoreImprovement = async (
  user: string,
  spec: ChallengeSpecFields,
  readings: Reading[],
  { bucketSize, end, start, tz }: ImprovementWindow & { bucketSize: ChallengeEffectiveBucketSize },
): Promise<Improvement> => {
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
    bucketOf: (time) => buckets.get(time.getTime()) ?? time.toISOString(),
    dayOf: (time) => dayKey(time, tz),
    end,
    level: spec.source_type === 'metric' ? 'latest' : 'best',
    readings,
    start,
  })
}
