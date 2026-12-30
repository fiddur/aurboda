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

import type { Level } from './challenge-milestones.ts'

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

type TrackInput = Omit<ImprovementInput, 'bucketOf'>

interface ImprovementTrack {
  baseline: number
  /** The level after each reading that counts */
  held: Reading[]
  /** When the start value is from; the start itself when it is older */
  since: Date
}

const improvementTrack = ({
  better,
  dayOf,
  end,
  level,
  readings,
  start,
}: TrackInput): ImprovementTrack | null => {
  const next = (held: number, value: number): number =>
    level === 'latest' ? value : better === 'higher' ? Math.max(held, value) : Math.min(held, value)
  const levelOf = (values: Reading[]): number => values.map((r) => r.value).reduce(next)

  const sorted = byTime(readings)
  const inside = sorted.filter((r) => r.time >= start && r.time < end)
  const usable = (r: Reading): boolean => r.value > 0
  const before = sorted.filter(isBefore(start)).filter(usable)
  const first = inside.find(usable)
  if (before.length === 0 && first === undefined) return null

  const firstDay = first && dayOf(first.time)
  const onFirstDay = inside.filter((r) => usable(r) && dayOf(r.time) === firstDay)
  const baseline = levelOf(before.length > 0 ? before : onFirstDay)
  const counted =
    before.length > 0
      ? inside
      : inside.filter((r) => first && r.time > first.time && dayOf(r.time) !== firstDay)

  let current = baseline
  return {
    baseline,
    held: counted.map(({ time, value }) => {
      current = next(current, value)
      return { time, value: current }
    }),
    since: before.length > 0 ? start : (onFirstDay.at(-1)?.time ?? start),
  }
}

export const improvementSeries = (input: ImprovementInput): Improvement => {
  const { better, bucketOf } = input
  const track = improvementTrack(input)
  if (!track) return { baseline: null, buckets: [], current: null, total: 0 }
  const { baseline, held } = track

  const changeAt = (value: number): number =>
    round2(((better === 'higher' ? value - baseline : baseline - value) / baseline) * 100)

  const changes = new Map<string, number>()
  let total = 0
  for (const { time, value } of held) {
    const score = changeAt(value)
    const bucket = bucketOf(time)
    changes.set(bucket, round2((changes.get(bucket) ?? 0) + score - total))
    total = score
  }
  return {
    baseline: round2(baseline),
    buckets: [...changes].map(([bucket_start, value]) => ({ bucket_start, value })),
    current: round2(held.at(-1)?.value ?? baseline),
    total,
  }
}

/** Each time the value changed, with the reading that changed it. */
const levelsOf = (readings: readonly Reading[]): Level[] =>
  readings
    .map(({ time, value }) => ({ at: time, value: round2(value) }))
    .filter(({ value }, i, all) => i === 0 || value !== all[i - 1].value)

/** The start value and every level after it; empty without a start value. */
export const improvementLevels = (input: TrackInput): Level[] => {
  const track = improvementTrack(input)
  return track ? levelsOf([{ time: track.since, value: track.baseline }, ...track.held]) : []
}

const timesOf = (parts: Reading[][]): Date[] =>
  [...new Set(parts.flat().map((r) => r.time.getTime()))]
    .toSorted((a, b) => a - b)
    .map((time) => new Date(time))

/** The moment the start values of a composite are from. */
const baselineTime = (times: Date[], start: Date): Date | undefined =>
  times.findLast((time) => isBefore(start)({ time })) ?? times.find((time) => time >= start)

interface Part {
  id: string
  readings: Reading[]
}

/** The readings of each part up to the end, and the moment they are measured from. */
const compositeParts = (
  parts: readonly Part[],
  { end, start }: { end: Date; start: Date },
): { from: Date | undefined; inside: Part[] } => {
  const inside = parts.map(({ id, readings }) => ({
    id,
    readings: byTime(readings.filter((r) => r.time < end)),
  }))
  return { from: baselineTime(timesOf(inside.map(({ readings }) => readings)), start), inside }
}

/** The start value and every level after it, for each part of `compositeReadings` that has a start value. */
export const compositeLevels = (
  parts: readonly Part[],
  window: { end: Date; start: Date },
): { id: string; levels: Level[] }[] => {
  const { from, inside } = compositeParts(parts, window)
  if (from === undefined) return []
  return inside.flatMap(({ id, readings }) => {
    const counted = readings.filter(({ time }) => time >= from)
    return counted[0]?.time.getTime() === from.getTime() ? [{ id, levels: levelsOf(counted) }] : []
  })
}

/**
 * What each part of `compositeReadings` had at the start and has now. One that the composite leaves out,
 * as it got its first reading later, has no start value.
 */
export const compositeBreakdown = (
  parts: readonly Part[],
  window: { end: Date; start: Date },
): ChallengeBreakdownItem[] => {
  const { from, inside } = compositeParts(parts, window)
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
