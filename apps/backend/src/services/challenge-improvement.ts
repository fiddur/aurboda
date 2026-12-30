/**
 * How much a member improved over a challenge, in percent of their own start value.
 *
 * The series is the change of that score: a bucket holds the percentage points gained or lost in it, so
 * the buckets add up to the score the way those of a `sum` challenge do.
 */
import {
  type ChallengeBreakdownItem,
  type ChartDataBucket,
  IMPROVEMENT_BASELINE_DAYS,
} from '@aurboda/api-spec'

const DAY_MS = 24 * 60 * 60 * 1000

export interface Reading {
  time: Date
  value: number
}

export interface Improvement {
  /** What the improvement is measured from; null while there is nothing to measure from */
  baseline: number | null
  buckets: ChartDataBucket[]
  current: number | null
  total: number
}

interface ImprovementInput {
  better: 'higher' | 'lower'
  bucketOf: (time: Date) => string
  /** The calendar day of a moment, in the challenge's time zone */
  dayOf: (time: Date) => string
  end: Date
  /** Whether the level is the latest reading or the best one so far */
  level: 'best' | 'latest'
  readings: Reading[]
  start: Date
}

const round2 = (value: number): number => Math.round(value * 100) / 100 || 0

const byTime = (readings: Reading[]): Reading[] =>
  readings.toSorted((a, b) => a.time.getTime() - b.time.getTime())

/** The earliest moment a start value may be from. */
export const baselineSince = (start: Date): Date =>
  new Date(start.getTime() - IMPROVEMENT_BASELINE_DAYS * DAY_MS)

const isBefore =
  (start: Date) =>
  ({ time }: { time: Date }): boolean =>
    time < start && time >= baselineSince(start)

export const improvementSeries = ({
  better,
  bucketOf,
  dayOf,
  end,
  level,
  readings,
  start,
}: ImprovementInput): Improvement => {
  const next = (held: number, value: number): number =>
    level === 'latest' ? value : better === 'higher' ? Math.max(held, value) : Math.min(held, value)
  const levelOf = (values: Reading[]): number => values.map((r) => r.value).reduce(next)

  const sorted = byTime(readings)
  const inside = sorted.filter((r) => r.time >= start && r.time < end)
  const usable = (r: Reading): boolean => r.value > 0
  const before = sorted.filter(isBefore(start)).filter(usable)
  const first = inside.find(usable)
  if (before.length === 0 && first === undefined) {
    return { baseline: null, buckets: [], current: null, total: 0 }
  }

  const firstDay = first && dayOf(first.time)
  const baseline =
    before.length > 0
      ? levelOf(before)
      : levelOf(inside.filter((r) => usable(r) && dayOf(r.time) === firstDay))
  const counted =
    before.length > 0
      ? inside
      : inside.filter((r) => first && r.time > first.time && dayOf(r.time) !== firstDay)

  const changeAt = (value: number): number =>
    round2(((better === 'higher' ? value - baseline : baseline - value) / baseline) * 100)

  const changes = new Map<string, number>()
  let current = baseline
  let total = 0
  for (const { time, value } of counted) {
    current = next(current, value)
    const score = changeAt(current)
    const bucket = bucketOf(time)
    changes.set(bucket, round2((changes.get(bucket) ?? 0) + score - total))
    total = score
  }
  return {
    baseline: round2(baseline),
    buckets: [...changes].map(([bucket_start, value]) => ({ bucket_start, value })),
    current: round2(current),
    total,
  }
}

const timesOf = (parts: Reading[][]): Date[] =>
  [...new Set(parts.flat().map((r) => r.time.getTime()))]
    .toSorted((a, b) => a - b)
    .map((time) => new Date(time))

/** The moment the start values of a composite are from. */
const baselineTime = (times: Date[], start: Date): Date | undefined =>
  times.findLast((time) => isBefore(start)({ time })) ?? times.find((time) => time >= start)

/**
 * What each part of `compositeReadings` had at the start and has now. One that the composite leaves out,
 * as it got its first reading later, has no start value.
 */
export const compositeBreakdown = (
  parts: { id: string; readings: Reading[] }[],
  { end, start }: { end: Date; start: Date },
): ChallengeBreakdownItem[] => {
  const inside = parts.map(({ id, readings }) => ({
    id,
    readings: byTime(readings.filter((r) => r.time < end)),
  }))
  const from = baselineTime(timesOf(inside.map(({ readings }) => readings)), start)
  if (from === undefined) return parts.map(({ id }) => ({ baseline: null, current: null, id }))
  return inside.map(({ id, readings }) => {
    const now = readings.findLast((r) => r.time >= from)
    const first = readings.find((r) => r.time.getTime() === from.getTime())
    return { baseline: first ? round2(first.value) : null, current: now ? round2(now.value) : null, id }
  })
}

/**
 * One series out of several measured on the same days (the muscle groups of the overall strength score): the
 * mean of the ones that have a reading at the baseline, for the baseline and every later moment, so that one
 * that gets its first reading later moves nothing. One without a reading at a moment keeps its last.
 */
export const compositeReadings = (parts: Reading[][], start: Date): Reading[] => {
  const times = timesOf(parts)
  const from = baselineTime(times, start)
  if (from === undefined) return []

  const members = parts
    .map((part) => new Map(part.map((r) => [r.time.getTime(), r.value])))
    .filter((part) => part.has(from.getTime()))
  const levels = members.map((part) => part.get(from.getTime()) ?? 0)
  return times
    .filter((time) => time >= from)
    .map((time) => {
      members.forEach((part, i) => {
        levels[i] = part.get(time.getTime()) ?? levels[i]
      })
      return { time, value: levels.reduce((sum, v) => sum + v, 0) / levels.length }
    })
}
