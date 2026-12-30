import type { ChallengeAggregation } from './schemas/challenges.ts'

/**
 * What a member is ranked by, or null when they have no result yet: an improvement needs a baseline to be
 * measured from, and `total` is 0 until there is one.
 */
export const standingScore = (
  aggregation: ChallengeAggregation,
  standing: { baseline?: number | null; total: number },
): number | null =>
  aggregation === 'pct_change' && (standing.baseline ?? null) === null ? null : standing.total

/** Highest first, no score last. */
export const compareScores = (a: number | null, b: number | null): number =>
  a === null || b === null ? Number(a === null) - Number(b === null) : b - a

/** Rank per sorted score: equal scores share a rank (1, 1, 3), and no score is never level with one. */
export const competitionRanks = (sortedScores: readonly (number | null)[]): number[] =>
  sortedScores.map((score) => sortedScores.indexOf(score) + 1)

/** `+14.2%`, `−3.1%`, `0%`. */
export const formatPercentChange = (value: number): string => {
  const rounded = Math.round(Math.abs(value) * 10) / 10
  const sign = rounded === 0 ? '' : value > 0 ? '+' : '−'
  return `${sign}${rounded}%`
}
