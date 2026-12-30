import type {
  ChallengeAggregation,
  ChallengeBreakdownItem,
  ChallengeSourceType,
} from './schemas/challenges.ts'

import { SCORECARD_AREA_POINTS_CAP, type ScorecardDefinition } from './schemas/scorecard.ts'

/** The scorings that measure a member from their own start, and so have a `baseline` and a `current`. */
export const isChangeAggregation = (
  aggregation: ChallengeAggregation | undefined,
): aggregation is 'pct_change' | 'change' => aggregation === 'pct_change' || aggregation === 'change'

/**
 * What a member is ranked by, or null when they have no result yet: a change needs a baseline to be
 * measured from, and `total` is 0 until there is one.
 */
export const standingScore = (
  aggregation: ChallengeAggregation,
  standing: { baseline?: number | null; total: number },
): number | null =>
  isChangeAggregation(aggregation) && (standing.baseline ?? null) === null ? null : standing.total

/** Highest first, no score last. */
export const compareScores = (a: number | null, b: number | null): number =>
  a === null || b === null ? Number(a === null) - Number(b === null) : b - a

/** Rank per sorted score: equal scores share a rank (1, 1, 3), and no score is never level with one. */
export const competitionRanks = (sortedScores: readonly (number | null)[]): number[] =>
  sortedScores.map((score) => sortedScores.indexOf(score) + 1)

/** `+14.2`, `−3.1`, `0`. */
export const formatSigned = (value: number): string => {
  const rounded = Math.round(Math.abs(value) * 10) / 10
  const sign = rounded === 0 ? '' : value > 0 ? '+' : '−'
  return `${sign}${rounded}`
}

/** `+14.2%`, `−3.1%`, `0%`. */
export const formatPercentChange = (value: number): string => `${formatSigned(value)}%`

/** `+4.2 points`, `+1 point`. */
export const formatPointsChange = (value: number): string => {
  const signed = formatSigned(value)
  return `${signed} ${/^.?1$/.test(signed) ? 'point' : 'points'}`
}

/** A change with its sign and unit; undefined for a scoring that is not one. */
export const formatChange = (
  aggregation: ChallengeAggregation | undefined,
  value: number,
): string | undefined => {
  if (aggregation === 'pct_change') return formatPercentChange(value)
  return aggregation === 'change' ? formatPointsChange(value) : undefined
}

/** A change in percent of the start value; null without one to divide by. */
export const changePercent = ({
  baseline,
  total,
}: {
  baseline?: number | null
  total: number
}): number | null => (baseline ? (total / baseline) * 100 : null)

export type ChallengeBreakdownKind = 'scorecard' | 'strength_groups'

/** What the members can be compared by, piece by piece; null when a score is one number only. */
export const challengeBreakdownKind = (spec: {
  aggregation: ChallengeAggregation
  pattern: string
  source_type: ChallengeSourceType
}): ChallengeBreakdownKind | null => {
  if (spec.source_type === 'scorecard') return 'scorecard'
  const overallStrength = spec.source_type === 'metric' && spec.pattern === 'strength_score'
  return overallStrength && spec.aggregation === 'pct_change' ? 'strength_groups' : null
}

export interface AssessmentAreaTotal {
  gain: number
  id: string
  /** Mean over the tests with a result; null without one. */
  points: number | null
}

export interface AssessmentTotals {
  areas: AssessmentAreaTotal[]
  baseline: number | null
  current: number | null
  tested: number
  tests: number
  total: number
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length

const twoDecimals = (value: number): number => Math.round(value * 100) / 100

const counted = (points: number): number => Math.min(points, SCORECARD_AREA_POINTS_CAP)

/**
 * The score of an assessment challenge from the points per test: the mean gain over an area's tests, then
 * over the areas. A test without a start value counts as no gain, so taking a new test costs nothing and
 * skipping one never helps. Only tests with a `reference` give points.
 */
export const assessmentTotals = (
  definition: ScorecardDefinition,
  rows: readonly ChallengeBreakdownItem[],
): AssessmentTotals => {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const areas = definition.areas.flatMap((area) => {
    const tests = area.rows.filter((row) => row.reference).map((row) => byId.get(row.id))
    if (tests.length === 0) return []
    const started = tests.flatMap((test) =>
      test && test.baseline !== null && test.current !== null
        ? [{ current: counted(test.current), start: counted(test.baseline) }]
        : [],
    )
    const sum = (values: number[]) => mean(values) * (started.length / tests.length)
    return [
      {
        baseline: sum(started.map(({ start }) => start)),
        gain: sum(started.map(({ current, start }) => current - start)),
        id: area.id,
        points: started.length === 0 ? null : mean(started.map(({ current }) => current)),
        tested: started.length,
        tests: tests.length,
      },
    ]
  })
  const tested = areas.reduce((sum, area) => sum + area.tested, 0)
  const total = twoDecimals(mean(areas.map((area) => area.gain)))
  const baseline = tested === 0 ? null : twoDecimals(mean(areas.map((area) => area.baseline)))
  return {
    areas: areas.map(({ gain, id, points }) => ({ gain, id, points })),
    baseline,
    current: baseline === null ? null : twoDecimals(baseline + total),
    tested,
    tests: areas.reduce((sum, area) => sum + area.tests, 0),
    total,
  }
}
