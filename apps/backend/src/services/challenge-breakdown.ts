import {
  type ChallengeAggregation,
  type ChallengeBreakdownItem,
  challengeBreakdownKind,
  isChangeAggregation,
  SCORECARD_MAX_POINTS,
  strengthScoreGroups,
} from '@aurboda/api-spec'

import type { ChallengeSpecFields } from '../db/index.ts'

/**
 * The start and current value, in the measured value's own unit wherever they are sent. Only a change has them,
 * so the standings and entries of the other challenges read as before.
 */
export const startAndCurrent = (
  aggregation: ChallengeAggregation,
  { baseline, current }: { baseline?: number | null; current?: number | null },
): { baseline?: number | null; current?: number | null } =>
  isChangeAggregation(aggregation) ? { baseline: baseline ?? null, current: current ?? null } : {}

/** The ids a member's breakdown can have: the tests that give points, or the muscle groups; null without a breakdown. */
const breakdownIds = (spec: ChallengeSpecFields): readonly string[] | null => {
  const kind = challengeBreakdownKind(spec)
  if (kind === 'strength_groups') return strengthScoreGroups
  if (kind === null || !spec.scorecard) return null
  return spec.scorecard.areas.flatMap(({ rows }) => rows.filter((row) => row.reference).map(({ id }) => id))
}

const inRange = (points: number | null): number | null =>
  points === null || !Number.isFinite(points) ? null : Math.min(SCORECARD_MAX_POINTS, Math.max(0, points))

/** What another server says a member has, kept to what the challenge asks for and what points can be. */
export const knownBreakdown = (
  spec: ChallengeSpecFields,
  breakdown: readonly ChallengeBreakdownItem[] | null | undefined,
): ChallengeBreakdownItem[] | undefined => {
  const ids = breakdownIds(spec)
  if (!ids || !breakdown) return undefined
  const byId = new Map(breakdown.map((item) => [item.id, item]))
  return ids.flatMap((id) => {
    const item = byId.get(id)
    return item ? [{ baseline: inRange(item.baseline), current: inRange(item.current), id }] : []
  })
}
