import { cumulativeSources, type DataSource } from '@aurboda/api-spec'

import type { ImportWriteCounts, MetricWindow, TimeSeriesPoint } from '../../db/index.ts'

import {
  findSourcesInWindows,
  insertTimeSeriesCounted,
  insertTimeSeriesKeepingGreater,
  softDeleteTimeSeriesInWindows,
  withTimeSeriesImportLock,
} from '../../db/index.ts'
import { dayEndInTz, dayKey, dayStartInTz } from '../day-keys.ts'

/** The sources archive imports (and the Oura sync's daily step totals) write cumulative metrics as, the preferred first. */
export const cumulativeImportSources = [
  'google_health',
  'polar',
  'withings',
  'apple_health',
  'google_fit',
  'oura',
] as const satisfies DataSource[]

export type CumulativeImportSource = (typeof cumulativeImportSources)[number]

const otherTrustedSources: DataSource[] = cumulativeSources.filter(
  (source) => !(cumulativeImportSources as readonly DataSource[]).includes(source),
)

export interface CumulativeDay extends MetricWindow {
  day: string
  points: TimeSeriesPoint[]
}

/** The points by metric and calendar day in `timezone`, each day with its window. */
export const groupByMetricDay = (points: TimeSeriesPoint[], timezone: string): CumulativeDay[] => {
  const days = new Map<string, CumulativeDay>()
  for (const point of points) {
    const day = dayKey(point.time, timezone)
    const key = `${point.metric}|${day}`
    const existing = days.get(key)
    if (existing) existing.points.push(point)
    else {
      days.set(key, {
        day,
        end: dayEndInTz(day, timezone),
        metric: point.metric,
        points: [point],
        start: dayStartInTz(day, timezone),
      })
    }
  }
  return [...days.values()]
}

export interface CumulativeImportPlan {
  write: TimeSeriesPoint[]
  /**
   * The days whose points of an import source are deleted: those of a less preferred source this import takes over,
   * and the written days of its own it replaces whole (except at the times it writes).
   */
  replace: { source: CumulativeImportSource; windows: MetricWindow[] }[]
  /** Points left out because their day is covered already. */
  dropped: number
}

export interface CumulativeImportOptions {
  /**
   * Calendar days (in the import's timezone) the points hold whole, e.g. a file of one day: where such a day is
   * written, the source's own points of it at other times are replaced, so a day imported before under another
   * timezone is not counted twice.
   */
  replace_own_days?: string[]
  /**
   * A stored point of the source at the same metric and time keeps the greater value rather than taking the new one,
   * so points of one minute written in several calls end at the largest, whatever the order.
   */
  keep_greater?: boolean
}

/**
 * What an import of `source` writes of each metric and day, given the trusted sources that already have points
 * there (`present`, one set per day). A day another trusted source covers is left out, as is one a preferred import
 * source has; otherwise the day is written and a less preferred import source's points of it are replaced, and with
 * `replace_own_days` the source's own points of it too. So the outcome does not depend on which import source
 * arrives first.
 */
export const planCumulativeImport = (
  source: CumulativeImportSource,
  days: CumulativeDay[],
  present: Set<string>[],
  { replace_own_days: wholeDays = [] }: CumulativeImportOptions = {},
): CumulativeImportPlan => {
  const rank = cumulativeImportSources.indexOf(source)
  const preferred = cumulativeImportSources.slice(0, rank)
  const lesser = cumulativeImportSources.slice(rank + 1)
  const write: TimeSeriesPoint[] = []
  const replace = new Map<CumulativeImportSource, MetricWindow[]>()
  let dropped = 0
  days.forEach((day, i) => {
    const there = present[i] ?? new Set<string>()
    const covered = [...otherTrustedSources, ...preferred].some((other) => there.has(other))
    if (covered) {
      dropped += day.points.length
      return
    }
    write.push(...day.points)
    const replaced = wholeDays.includes(day.day) ? [source, ...lesser] : lesser
    for (const other of replaced) {
      if (other !== source && !there.has(other)) continue
      replace.set(other, [
        ...(replace.get(other) ?? []),
        { end: day.end, metric: day.metric, start: day.start },
      ])
    }
  })
  return { dropped, replace: [...replace].map(([other, windows]) => ({ source: other, windows })), write }
}

/**
 * Writes imported points of cumulative metrics (steps, distance, floors) as `source`, only for the calendar days (in
 * `timezone`) no other trusted source covers, by `planCumulativeImport`. Imports run one at a time, so two files
 * sent together cannot both decide a day is theirs.
 */
export const writeCumulativeImport = async (
  user: string,
  source: CumulativeImportSource,
  points: TimeSeriesPoint[],
  timezone: string,
  options: CumulativeImportOptions = {},
): Promise<ImportWriteCounts> => {
  if (points.length === 0) return { already: 0, written: 0 }
  return withTimeSeriesImportLock(user, async (tx) => {
    const days = groupByMetricDay(
      points.map((point) => (point.source === source ? point : { ...point, source })),
      timezone,
    )
    const present = await findSourcesInWindows(
      tx,
      days,
      cumulativeSources.filter((other) => other !== source),
    )
    const plan = planCumulativeImport(source, days, present, options)
    for (const { source: other, windows } of plan.replace) {
      await softDeleteTimeSeriesInWindows(tx, other, windows, other === source ? plan.write : [])
    }
    const write = options.keep_greater ? insertTimeSeriesKeepingGreater : insertTimeSeriesCounted
    const counts = await write(tx, plan.write)
    return { already: counts.already + plan.dropped, written: counts.written }
  })
}
