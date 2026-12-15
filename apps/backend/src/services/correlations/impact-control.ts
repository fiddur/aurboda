/**
 * The same-hours control of the activity impact: each session's clock interval on the nearby days
 * without the activity, so the daily rhythm of a metric can be told apart from the activity's effect.
 */
import {
  type ControlDifference,
  IMPACT_CONTROL_DAYS,
  type ImpactBucket,
  type ImpactControl,
  type ImpactFilter,
  type TimeWindowStats,
  type WindowEffect,
} from '@aurboda/api-spec'

import { type SleepKey, sleepKey } from './impact-dimensions.ts'
import {
  type BinnedSeries,
  EMPTY_SERIES,
  extraMetricKeys,
  type Interval,
  lowerBound,
  METRIC_KEYS,
  type MetricSeries,
  pairedEffect,
  round,
  sessionWindows,
  timelineBuckets,
} from './impact.ts'
import { mean, stddev } from './utils.ts'

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000

/** How far a control day's windows can lie from the session's: the days plus an hour of DST slack. */
export const CONTROL_SPAN_MS = (IMPACT_CONTROL_DAYS * 24 + 1) * HOUR_MS

const OFFSETS = [
  ...Array.from({ length: IMPACT_CONTROL_DAYS }, (_, i) => i - IMPACT_CONTROL_DAYS),
  ...Array.from({ length: IMPACT_CONTROL_DAYS }, (_, i) => i + 1),
]

export interface ControlDay {
  shiftMs: number
  sleep?: SleepKey
}

/** Milliseconds from `ms` to the same local clock time `days` calendar days away in `tz`. */
export const localDayShift = (ms: number, days: number, tz: string): number =>
  Temporal.Instant.fromEpochMilliseconds(ms).toZonedDateTimeISO(tz).add({ days }).epochMilliseconds - ms

const shift = ({ end, start }: Interval, by: number): Interval => ({ end: end + by, start: start + by })

/** `blockers` sorted and disjoint, as `mergeIntoSessions` leaves them. */
const overlapsAny = (blockers: Interval[], starts: number[], range: Interval): boolean => {
  const last = blockers[lowerBound(starts, range.end) - 1]
  return last !== undefined && last.end > range.start
}

/** Per session, the days around it in offset order, without those with a blocker in the shifted span. */
export const controlDays = (
  sessions: Interval[],
  windowMinutes: number,
  blockers: Interval[],
  tz: string,
  sleeps?: Interval[],
): ControlDay[][] => {
  const windowMs = windowMinutes * MINUTE_MS
  const starts = blockers.map((b) => b.start)
  return sessions.map((session) => {
    const span = { end: session.end + windowMs, start: session.start - windowMs }
    return OFFSETS.flatMap((days) => {
      const shiftMs = localDayShift(session.start, days, tz)
      if (overlapsAny(blockers, starts, shift(span, shiftMs))) return []
      return [
        {
          shiftMs,
          ...(sleeps ? { sleep: sleepKey(shift(session, shiftMs), windowMinutes, sleeps) } : {}),
        },
      ]
    })
  })
}

/** Which control days a selection may use: those whose own sleep passes its sleep filters and group. */
export const sleepMatchedDays = (
  filters: readonly ImpactFilter[],
  sleepGroup?: string,
): ((day: ControlDay) => boolean) | undefined => {
  const sleepFilters = filters.filter((f) => f.dimension === 'sleep')
  if (sleepFilters.length === 0 && sleepGroup === undefined) return undefined
  return ({ sleep }) =>
    sleep !== undefined &&
    sleepFilters.every((f) => f.keys.includes(sleep)) &&
    (sleepGroup === undefined || sleep === sleepGroup)
}

interface Sum {
  sum: number
  count: number
}

interface Prefix {
  times: number[]
  sums: Float64Array
}

const prefixOf = ({ times, values }: BinnedSeries): Prefix => {
  const sums = new Float64Array(values.length + 1)
  for (let i = 0; i < values.length; i++) sums[i + 1] = sums[i] + values[i]
  return { sums, times }
}

const sumBetween = ({ sums, times }: Prefix, { end, start }: Interval): Sum => {
  if (end <= start) return { count: 0, sum: 0 }
  const from = lowerBound(times, start)
  const to = lowerBound(times, end)
  return { count: to - from, sum: sums[to] - sums[from] }
}

const meanOf = ({ count, sum }: Sum): number | null => (count > 0 ? sum / count : null)

const pooledStats = (perSession: Sum[]): TimeWindowStats => {
  const withData = perSession.filter((s) => s.count > 0)
  const sessionMeans = withData.map((s) => s.sum / s.count)
  return {
    mean: round(mean(sessionMeans), 1),
    occurrences: sessionMeans.length,
    sample_count: withData.reduce((n, s) => n + s.count, 0),
    stddev: round(stddev(sessionMeans), 1),
  }
}

type ByKey<T> = Record<string, T>

interface DayStats {
  day: ControlDay
  before: ByKey<Sum>
  after: ByKey<Sum>
  /** By bucket index. */
  buckets: ByKey<Sum>[]
}

interface SessionStats {
  before: ByKey<number | null>
  after: ByKey<number | null>
  days: DayStats[]
}

const difference = (e: WindowEffect): ControlDifference => ({
  control_change: e.before_mean,
  difference: e.change,
  difference_stddev: e.change_stddev,
  p_value: e.p_value,
  paired_occurrences: e.paired_occurrences,
  session_change: e.after_mean,
})

const change = (before: number | null, after: number | null): number | null =>
  before === null || after === null ? null : after - before

/**
 * Prepares the control once per request; the returned function computes it for a selection of
 * sessions, using only the control days `keepDay` accepts. Its differences are not yet adjusted.
 */
export const sameTimeControl = (input: {
  sessions: Interval[]
  windowMinutes: number
  blockers: Interval[]
  tz: string
  sleeps?: Interval[]
  series: MetricSeries
  extraKeys: string[]
}): ((indices: readonly number[], keepDay?: (day: ControlDay) => boolean) => ImpactControl) => {
  const { sessions, windowMinutes } = input
  const days = controlDays(sessions, windowMinutes, input.blockers, input.tz, input.sleeps)
  const windows = sessionWindows(sessions, windowMinutes)
  const buckets = timelineBuckets(windowMinutes)
  const extras = extraMetricKeys(input.extraKeys)
  const keys: string[] = [...METRIC_KEYS, ...extras]
  const byKey = <T>(f: (key: string) => T): ByKey<T> => Object.fromEntries(keys.map((key) => [key, f(key)]))
  const prefixes = byKey((key) => prefixOf(input.series[key] ?? EMPTY_SERIES))
  const sumOf = (key: string, interval: Interval): Sum => sumBetween(prefixes[key], interval)

  const cache = new Map<number, SessionStats>()
  const statsOf = (i: number): SessionStats =>
    cache.getOrInsertComputed(i, () => {
      const w = windows[i]
      const clipped = buckets.map((bucket) => w.clip(bucket))
      return {
        after: byKey((key) => meanOf(sumOf(key, w.after))),
        before: byKey((key) => meanOf(sumOf(key, w.before))),
        days: days[i].map((day) => ({
          after: byKey((key) => sumOf(key, shift(w.after, day.shiftMs))),
          before: byKey((key) => sumOf(key, shift(w.before, day.shiftMs))),
          buckets: clipped.map((interval) => byKey((key) => sumOf(key, shift(interval, day.shiftMs)))),
          day,
        })),
      }
    })

  const pairedOnDay = (d: DayStats, key: string): boolean => d.before[key].count > 0 && d.after[key].count > 0
  const daysMean = (kept: DayStats[], side: (d: DayStats) => Sum): number | null =>
    mean(kept.map((d) => side(d).sum / side(d).count))

  return (indices, keepDay) => {
    const selected = indices.map((i) => {
      const stats = statsOf(i)
      return { ...stats, days: keepDay ? stats.days.filter((d) => keepDay(d.day)) : stats.days }
    })

    const summarize = (key: string) => {
      const controlBefore: (number | null)[] = []
      const controlAfter: (number | null)[] = []
      for (const s of selected) {
        const paired = s.days.filter((d) => pairedOnDay(d, key))
        controlBefore.push(daysMean(paired, (d) => d.before[key]))
        controlAfter.push(daysMean(paired, (d) => d.after[key]))
      }
      return {
        difference: difference(
          pairedEffect(
            selected.map((_, j) => change(controlBefore[j], controlAfter[j])),
            selected.map((s) => change(s.before[key], s.after[key])),
          ),
        ),
        effect: pairedEffect(controlBefore, controlAfter),
      }
    }

    const summaries = byKey(summarize)
    const used = selected.map((s) => s.days.filter((d) => keys.some((key) => pairedOnDay(d, key))).length)
    const bucketStats = (key: string, b: number): TimeWindowStats =>
      pooledStats(
        selected.map((s) =>
          s.days.reduce(
            (acc, d) => {
              const part = d.buckets[b][key]
              return { count: acc.count + part.count, sum: acc.sum + part.sum }
            },
            { count: 0, sum: 0 },
          ),
        ),
      )
    const timeline: ImpactBucket[] = buckets.map((bucket, b) => ({
      ...bucket,
      hr: bucketStats('hr', b),
      hrv: bucketStats('hrv', b),
      ...(extras.length > 0
        ? { metrics: Object.fromEntries(extras.map((metric) => [metric, bucketStats(metric, b)])) }
        : {}),
      stress: bucketStats('stress', b),
    }))
    return {
      days: used.reduce((a, b) => a + b, 0),
      hr_difference: summaries.hr.difference,
      hr_effect: summaries.hr.effect,
      hrv_difference: summaries.hrv.difference,
      hrv_effect: summaries.hrv.effect,
      ...(extras.length > 0
        ? {
            metric_differences: Object.fromEntries(extras.map((key) => [key, summaries[key].difference])),
            metric_effects: Object.fromEntries(extras.map((key) => [key, summaries[key].effect])),
          }
        : {}),
      occurrences: used.filter((n) => n > 0).length,
      stress_difference: summaries.stress.difference,
      stress_effect: summaries.stress.effect,
      timeline,
    }
  }
}
