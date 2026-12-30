/**
 * When a member of an improvement challenge got better at something the others should hear of, and how the
 * post in the challenge's thread says it. Every wait, limit and threshold of those posts is here.
 */
import {
  formatChange,
  formatPercentChange,
  formatSigned,
  getMetricDisplayName,
  metricUnits,
  type MetricType,
} from '@aurboda/api-spec'

import type { ChallengeSpecFields } from '../db/index.ts'

import { formatMeasureValue } from './feed-exercises.ts'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS

/** How long an improvement stands unchanged before it is posted, so that one session makes one post. */
export const MILESTONE_WAIT_MS = 20 * MINUTE_MS
/** A result older than this is history that was imported or synced late, and no news. */
export const MILESTONE_MAX_AGE_MS = 48 * HOUR_MS
/** What the limit of one post a day held back is not posted before this hour of the next, in the member's zone. */
export const MILESTONE_MORNING_HOUR = 8
/** How long after the end of a challenge its last results can still be posted: into the morning after it. */
export const MILESTONE_AFTER_END_MS = 12 * HOUR_MS
export const MILESTONE_RETRY_MS = HOUR_MS
export const MILESTONE_MAX_ATTEMPTS = 24
/** The least gain in points on a test, a muscle group or a metric. */
export const MILESTONE_POINTS = 1
/** The least gain on a test that is read as the mean of a week, or a resting heart rate would post by itself. */
export const MILESTONE_SMOOTHED_POINTS = 3
/** An exercise record counts however little it is beaten by. */
export const MILESTONE_RECORD = 0
export const MILESTONE_ROWS_SHOWN = 5

/** The row of a challenge that has one measure and no breakdown. */
export const SINGLE_ROW = 'score'

export interface Level {
  /** When the result behind the value is from */
  at: Date
  /** The result of the level before it, worth other points as the bodyweight or height changed: no news */
  rescored?: boolean
  value: number
}

/** One thing a member can get better at: a test, a muscle group, or the one measure of the challenge. */
export interface MilestoneRow {
  /** Stored once a day and read as of now, so that the time of a level does not tell when that day it came */
  daily?: boolean
  id: string
  /** The start value and then each level after it, oldest first; never empty */
  levels: Level[]
  /** The least gain that is an improvement; with 0 any gain is */
  step: number
}

export interface MilestoneRows {
  rows: MilestoneRow[]
  /** The member's score: points or percent gained since the start */
  total: number
}

/** The value per row id. */
export type RowValues = Record<string, number>

export interface Milestone {
  from: number
  id: string
  to: number
}

const round2 = (value: number): number => Math.round(value * 100) / 100

const highest = (levels: readonly Level[]): number => Math.max(...levels.map(({ value }) => value))

/**
 * The best a member had at `at`, when posts are switched on, read at `now`: nothing of it is news. A result
 * dated later than now is there already: a source that gives one value a day may date it noon.
 */
export const bestAt = (rows: readonly MilestoneRow[], at: Date, now: Date): RowValues =>
  Object.fromEntries(
    rows.map(({ daily, id, levels }) => [
      id,
      highest(levels.filter((level, i) => i === 0 || daily || level.at <= at || level.at > now)),
    ]),
  )

/**
 * The rows that beat the best value already announced (`best`) with a result from the last 48 hours. A better
 * value from an older result, or from an announced one that is worth more by now, raises `best` and is no
 * improvement; a first result sets it. A value that was announced and is no longer among the results, as it
 * was corrected, does not count.
 */
export const milestones = ({
  best,
  now,
  rows,
}: {
  best: RowValues
  now: Date
  rows: readonly MilestoneRow[]
}): { best: RowValues; improvements: Milestone[] } => {
  const isNews = ({ at }: Level): boolean => now.getTime() - at.getTime() < MILESTONE_MAX_AGE_MS
  const results = rows.map((row) => {
    const beats = (value: number, held: number): boolean => value > held && round2(value - held) >= row.step
    const announced = Math.max(Math.min(best[row.id] ?? -Infinity, highest(row.levels)), row.levels[0].value)
    const old = highest(row.levels.filter((level) => !isNews(level)))
    const { gained, held } = row.levels.filter(isNews).reduce(
      (before, { rescored, value }) => {
        if (!rescored) return { ...before, gained: beats(value, before.held) }
        return before.gained ? before : { ...before, held: Math.max(before.held, value) }
      },
      { gained: false, held: beats(old, announced) ? old : announced },
    )
    const current = row.levels[row.levels.length - 1].value
    return { held, id: row.id, to: gained && beats(current, held) ? current : null }
  })
  return {
    best: { ...best, ...Object.fromEntries(results.map(({ held, id }) => [id, held])) },
    improvements: results.flatMap(({ held, id, to }) => (to === null ? [] : [{ from: held, id, to }])),
  }
}

/** A name somebody typed, so that it reads as typed in a post, which is markdown with links, tags and mentions. */
const plainText = (name: string): string =>
  name
    .trim()
    .replaceAll(/\s+/g, ' ')
    .replaceAll(/[\\`*_~[\]<>|@!]|&(?=[#\w])|:(?=\/\/)|(?<=\bwww)\./gi, (char) => `\\${char}`)
    .replaceAll('#', '&#35;')

const oneDecimal = (value: number): number => Math.round(value * 10) / 10

const groupName = (group: string): string => `${group.charAt(0).toUpperCase()}${group.slice(1)}`

const testNames = (spec: ChallengeSpecFields): Map<string, string> =>
  new Map(spec.scorecard?.areas.flatMap(({ rows }) => rows.map(({ id, name }) => [id, name] as const)))

const pointsText = ({ from, to }: Milestone): string => {
  const [before, after] = [oneDecimal(from), oneDecimal(to)]
  return `from ${before} to ${after} points (${formatSigned(after - before)})`
}

const readingText = (spec: ChallengeSpecFields, value: number): string => {
  if (spec.measure) return formatMeasureValue(spec.measure, value)
  const unit = metricUnits[spec.pattern as MetricType]
  return `${oneDecimal(value)}${unit ? ` ${unit}` : ''}`
}

/** `from 12 to 18 reps`, the unit once; a hold has none (`from 1:30 to 1:45`). */
const readingsText = (spec: ChallengeSpecFields, { from, to }: Milestone): string =>
  `from ${readingText(spec, from).split(' ')[0]} to ${readingText(spec, to)}`

const singleName = (spec: ChallengeSpecFields): string =>
  spec.measure ? (spec.filter_value ?? spec.pattern) : getMetricDisplayName(spec.pattern)

const listed = (parts: readonly string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`

const isSingle = (improvements: readonly Milestone[]): boolean =>
  improvements.length === 1 && improvements[0].id === SINGLE_ROW

/** The post, in the points and values the standings show. */
export const milestoneText = (
  spec: ChallengeSpecFields,
  improvements: readonly Milestone[],
  total: number,
): string => {
  if (isSingle(improvements)) {
    const change = readingsText(spec, improvements[0])
    return `Improved ${plainText(singleName(spec))} ${change} (${formatPercentChange(total)} since the start).`
  }
  const names = testNames(spec)
  const largest = improvements.toSorted((a, b) => b.to - b.from - (a.to - a.from))
  const shown = largest
    .slice(0, MILESTONE_ROWS_SHOWN)
    .map((row) => `${plainText(names.get(row.id) ?? groupName(row.id))} ${pointsText(row)}`)
  const more = improvements.length - shown.length
  const gained = `Improved ${listed([...shown, ...(more > 0 ? [`${more} more`] : [])])}.`
  return total > 0 ? `${gained} ${formatChange(spec.aggregation, total)} in total since the start.` : gained
}
