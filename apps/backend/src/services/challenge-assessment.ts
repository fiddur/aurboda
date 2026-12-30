/**
 * How many points a member gained on the tests of a scorecard since the start of a challenge.
 *
 * Every test is measured from its own start value: what it had at the start, or else at the end of the first
 * day in the challenge with a result. From there on a result never expires, and a best stays the best.
 */
import {
  assessmentTotals,
  type ChallengeBreakdownItem,
  SCORECARD_AREA_POINTS_CAP,
  type ScorecardDefinition,
  type ScorecardRow,
} from '@aurboda/api-spec'

import type { Improvement } from './challenge-improvement.ts'

import {
  type Level,
  MILESTONE_POINTS,
  MILESTONE_SMOOTHED_POINTS,
  type MilestoneRows,
} from './challenge-milestones.ts'
import { pointsFor, resolveLevel, type ScorecardSubject, weaker } from './scorecard/score.ts'
import { pickOf, type Result, type ScorecardInputs, sourceResults, windowStart } from './scorecard/values.ts'

const SMOOTHED_DAYS = 7
const SMOOTHED_READINGS = 3
const SMOOTHED_MS = SMOOTHED_DAYS * 24 * 60 * 60 * 1000

export interface Assessment extends Improvement {
  breakdown: ChallengeBreakdownItem[]
}

export interface AssessmentInput {
  bucketOf: (time: Date) => string
  /** The calendar day of a moment (`YYYY-MM-DD`), in the challenge's time zone */
  dayOf: (time: Date) => string
  definition: ScorecardDefinition
  /** Exclusive */
  end: Date
  inputs: ScorecardInputs
  start: Date
  subjectAt: (time: Date) => ScorecardSubject
  /** When the height or bodyweight a level can be relative to was measured */
  subjectChanges: readonly Date[]
}

interface SmoothedResult extends Result {
  /** A mean of several readings, and not one reading itself. */
  mean: boolean
}

/**
 * Every reading as the mean of the readings in the seven days up to it, when those are at least three, so that
 * one good night of resting heart rate or one odd weighing does not decide a challenge.
 */
export const smoothed = (results: readonly Result[]): SmoothedResult[] => {
  let first = 0
  let sum = 0
  return results.map(({ at, value }, i) => {
    sum += value
    while (results[first].at.getTime() <= at.getTime() - SMOOTHED_MS) {
      sum -= results[first].value
      first += 1
    }
    const readings = i - first + 1
    const mean = readings >= SMOOTHED_READINGS
    return { at, mean, value: mean ? sum / readings : value }
  })
}

/** One side of a test from its start value on. */
interface Track {
  changes: SmoothedResult[]
  /** The day the start value is from; empty when it is from before the challenge */
  day: string
  start: Result
}

type Period = Pick<AssessmentInput, 'dayOf' | 'end' | 'inputs' | 'start'>

const trackOf = (source: ScorecardRow['source'], row: ScorecardRow, period: Period): Track | null => {
  const { dayOf, end, inputs, start } = period
  const pick = pickOf(source, row.better)
  const next = (held: number, value: number): number =>
    pick === 'latest' ? value : pick === 'higher' ? Math.max(held, value) : Math.min(held, value)
  const results = sourceResults(source, inputs)
  const levels = pick === 'latest' ? smoothed(results) : results.map((result) => ({ ...result, mean: false }))
  const since = windowStart(start, row.window_months)
  const before = levels.filter(({ at }) => at > since && at < start)
  const inside = levels.filter(({ at }) => at >= start && at < end)

  const first = inside.at(0)
  const day = before.length > 0 || !first ? '' : dayOf(first.at)
  const later = day === '' ? inside : inside.filter(({ at }) => dayOf(at) !== day)
  const from = day === '' ? before : inside.slice(0, inside.length - later.length)
  const last = from.at(-1)
  if (!last) return null

  const startValue = from.map(({ value }) => value).reduce(next)
  let held = startValue
  return {
    changes: later.map(({ at, mean, value }) => {
      held = next(held, value)
      return { at, mean, value: held }
    }),
    day,
    start: { at: day === '' ? start : last.at, value: startValue },
  }
}

interface PointsChange {
  at: Date
  points: number
}

interface RowTrack {
  baseline: number | null
  changes: PointsChange[]
  id: string
  /** The points from the start value on, each time they changed, with the result they are from. */
  levels: Level[]
  /** The latest result counts as the mean of a week's readings. */
  smoothed: boolean
}

type RowInput = Omit<AssessmentInput, 'bucketOf'>

const byTime = <T extends { at: Date }>(items: readonly T[]): T[] =>
  items.toSorted((a, b) => a.at.getTime() - b.at.getTime())

/** The sides that have a start value on the test's first day; a side first tested later is left out. */
const startedSides = (row: ScorecardRow, period: Period): Track[] => {
  const tracks = [row.source, ...(row.paired_source ? [row.paired_source] : [])].flatMap(
    (source) => trackOf(source, row, period) ?? [],
  )
  const first = tracks.map(({ day }) => day).toSorted()[0]
  return tracks.filter(({ day }) => day === first)
}

const rowTrack = (row: ScorecardRow, input: RowInput): RowTrack => {
  const { dayOf, end, subjectAt, subjectChanges } = input
  const noResult = { baseline: null, changes: [], id: row.id, levels: [], smoothed: false }
  const sides = startedSides(row, input)
  if (sides.length === 0) return noResult

  const held = sides.map(({ start }) => start.value)
  const pointsAt = (at: Date): number | null => {
    const reference = row.reference && resolveLevel(row.reference, subjectAt(at)).value
    const value = held.reduce((a, b) => weaker(a, b, row.better))
    return reference === undefined ? null : (pointsFor(value, reference, row.better, row.zero_at) ?? null)
  }
  const startedAt = new Date(Math.max(...sides.map(({ start }) => start.at.getTime())))
  const weighed = row.reference?.per
    ? byTime(
        subjectChanges.filter((at) => at > startedAt && at < end).map((at) => ({ at, result: undefined })),
      )
    : []
  const onFirstDay = weighed.filter(({ at }) => dayOf(at) === sides[0].day)
  const baseline = pointsAt(onFirstDay.at(-1)?.at ?? startedAt)
  if (baseline === null) return noResult

  const measured = sides.flatMap(({ changes }, side) =>
    changes.map(({ at, value }) => ({ at, result: { side, value } })),
  )
  let points = baseline
  const levels: Level[] = [{ at: startedAt, value: baseline }]
  const changes = byTime([...measured, ...weighed.slice(onFirstDay.length)]).map(({ at, result }) => {
    if (result) held[result.side] = result.value
    const before = points
    points = pointsAt(at) ?? points
    if (points !== before) {
      const level = result ? { at } : { at: levels[levels.length - 1].at, rescored: true }
      levels.push({ ...level, value: points })
    }
    return { at, points }
  })
  return {
    baseline,
    changes,
    id: row.id,
    levels,
    smoothed: sides.some((side) => side.changes.at(-1)?.mean === true),
  }
}

const rowTracks = (input: RowInput): RowTrack[] =>
  input.definition.areas.flatMap((area) =>
    area.rows.filter((row) => row.reference).map((row) => rowTrack(row, input)),
  )

const round2 = (value: number): number => Math.round(value * 100) / 100 || 0

export const assessmentSeries = (input: AssessmentInput): Assessment => {
  const { bucketOf, definition } = input
  const rows = rowTracks(input)
  const points = new Map(rows.map(({ baseline, id }) => [id, baseline]))
  const breakdown = (): ChallengeBreakdownItem[] =>
    rows.map(({ baseline, id }) => ({ baseline, current: points.get(id) ?? null, id }))

  const byBucket = Map.groupBy(
    rows
      .flatMap(({ changes, id }) => changes.map((change) => ({ ...change, id })))
      .toSorted((a, b) => a.at.getTime() - b.at.getTime()),
    ({ at }) => bucketOf(at),
  )
  let total = 0
  const buckets = [...byBucket].map(([bucket_start, changes]) => {
    for (const change of changes) points.set(change.id, change.points)
    const before = total
    total = assessmentTotals(definition, breakdown()).total
    return { bucket_start, value: round2(total - before) }
  })
  const { baseline, current } = assessmentTotals(definition, breakdown())
  return { baseline, breakdown: breakdown(), buckets, current, total }
}

/** The tests with a start value, for what the member got better at, in the points that count. */
export const assessmentMilestoneRows = (input: RowInput): MilestoneRows => {
  const rows = rowTracks(input)
  const breakdown = rows.map(({ baseline, id, levels }) => ({
    baseline,
    current: levels.at(-1)?.value ?? null,
    id,
  }))
  return {
    rows: rows.flatMap(({ id, levels, smoothed: isMean }) =>
      levels.length === 0
        ? []
        : [
            {
              id,
              levels: levels.map((level) => ({
                ...level,
                value: Math.min(level.value, SCORECARD_AREA_POINTS_CAP),
              })),
              step: isMean ? MILESTONE_SMOOTHED_POINTS : MILESTONE_POINTS,
            },
          ],
    ),
    total: assessmentTotals(input.definition, breakdown).total,
  }
}
