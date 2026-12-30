/**
 * Build challenge standings: each member's series + score.
 *
 * Local members are computed in-process; remote members are pulled from their
 * capability data endpoint with a short TTL cache (persisted on the member row).
 * A failed remote fetch falls back to last-known data flagged `stale`. An assessment
 * reads many results, so a local member's is stored on the member row too, with a stamp
 * of what it was computed from, and reused while the stamp is the same. A local
 * member whose account is gone is left out, and one that cannot be read is `stale`
 * with no score, so that no single member fails the standings for everybody.
 */
import type { ChallengeStanding } from '@aurboda/api-spec'

import { compareScores, isChangeAggregation, standingScore } from '@aurboda/api-spec'

import type { ChallengeMemberRecord, ChallengeRecord } from '../db/index.ts'

import { listChallengeMembers, updateChallengeMemberCache } from '../db/index.ts'
import { isMissingDatabase } from '../db/pg-errors.ts'
import { knownBreakdown } from './challenge-breakdown.ts'
import { fetchMemberData } from './challenge-federation.ts'
import { memberStamp, resolveMemberSeries, scoreBuckets } from './challenge-spec.ts'

const CACHE_TTL_MS = 5 * 60 * 1000

type StandingBase = Pick<ChallengeStanding, 'display_name' | 'identity_base_url' | 'join_order' | 'status'>

/**
 * `last_updated` is when the member's contributing data last changed (null if none), not "now", so a member
 * on 0 shows no update rather than a fake one. Null when the member's account is deleted.
 */
const localStanding = async (
  hostUser: string,
  localUser: string,
  member: ChallengeMemberRecord,
  challenge: ChallengeRecord,
  base: StandingBase,
  now: Date,
): Promise<ChallengeStanding | null> => {
  try {
    const stamp = await memberStamp(localUser, challenge, now)
    if (stamp !== null && stamp === member.cache_stamp) return cachedStanding(member, challenge, base, false)
    const series = await resolveMemberSeries(
      localUser,
      challenge.spec,
      challenge.start_ts,
      challenge.end_ts,
      challenge.timezone,
      now,
    )
    if (stamp !== null) {
      await updateChallengeMemberCache(hostUser, member.id, {
        baseline: series.baseline ?? null,
        breakdown: series.breakdown ?? null,
        buckets: series.buckets,
        current: series.current ?? null,
        dataLastUpdated: series.last_updated === null ? null : new Date(series.last_updated),
        error: null,
        stamp,
        total: series.total,
      })
    }
    return { ...base, ...series, stale: false }
  } catch (error) {
    if (isMissingDatabase(error)) return null
    console.error(`⚠️ Challenge ${challenge.id}: could not read local member ${localUser}:`, error)
    return { ...base, buckets: [], last_updated: null, stale: true, total: 0 }
  }
}

const cachedStanding = (
  member: ChallengeMemberRecord,
  challenge: ChallengeRecord,
  base: StandingBase,
  stale: boolean,
): ChallengeStanding => ({
  ...base,
  buckets: member.cached_buckets ?? [],
  last_updated: member.data_last_updated?.toISOString() ?? null,
  stale,
  total: member.cached_total ?? 0,
  ...startAndCurrent(challenge, member.cached_baseline, member.cached_current),
  ...(member.cached_breakdown ? { breakdown: member.cached_breakdown } : {}),
})

/** Only a change has them, so the standings of the other challenges read as before. */
const startAndCurrent = (
  challenge: ChallengeRecord,
  baseline: number | null | undefined,
  current: number | null | undefined,
): Pick<ChallengeStanding, 'baseline' | 'current'> =>
  isChangeAggregation(challenge.spec.aggregation)
    ? { baseline: baseline ?? null, current: current ?? null }
    : {}

export const getChallengeStandings = async (
  hostUser: string,
  challenge: ChallengeRecord,
  options: { refresh?: boolean } = {},
): Promise<ChallengeStanding[]> => {
  const members = await listChallengeMembers(hostUser, challenge.id)
  const now = new Date()

  const standings = await Promise.all(
    // eslint-disable-next-line complexity -- one branch per member kind/cache state
    members.map(async (member, joinOrder): Promise<ChallengeStanding | null> => {
      const base: StandingBase = {
        display_name: member.display_name,
        identity_base_url: member.identity_base_url,
        join_order: joinOrder,
        status: member.status,
      }

      if (member.status === 'withdrawn') {
        return { ...base, buckets: [], last_updated: null, stale: false, total: 0 }
      }

      if (member.kind === 'local' && member.local_user) {
        return localStanding(hostUser, member.local_user, member, challenge, base, now)
      }

      // Remote member: use the TTL cache unless refresh requested. We short-circuit
      // on freshness alone (not on cached_buckets) so a *failed* fetch is also cached
      // for the TTL — otherwise a member whose endpoint hangs (cached_buckets stays
      // null) would be re-fetched on every unauthenticated standings call.
      const fresh =
        member.last_fetched_at !== null && now.getTime() - member.last_fetched_at.getTime() < CACHE_TTL_MS
      if (!options.refresh && fresh) {
        return cachedStanding(member, challenge, base, member.last_error !== null)
      }

      if (!member.data_endpoint_url) return cachedStanding(member, challenge, base, true)

      try {
        const data = await fetchMemberData(member.data_endpoint_url, challenge)
        const buckets = data.buckets ?? []
        const breakdown = knownBreakdown(challenge.spec, data.breakdown)
        const total = data.total ?? scoreBuckets(buckets, challenge.spec.aggregation)
        // The member reports when *their* data last changed; keep it as-is (null
        // if they have none) rather than stamping our fetch time. Guard against a
        // malformed value so it can't poison the timestamptz cache column.
        const parsed = data.last_updated ? new Date(data.last_updated) : null
        const dataLastUpdated = parsed && !Number.isNaN(parsed.getTime()) ? parsed : null
        await updateChallengeMemberCache(hostUser, member.id, {
          baseline: data.baseline ?? null,
          breakdown: breakdown ?? null,
          buckets,
          current: data.current ?? null,
          dataLastUpdated,
          error: null,
          stamp: null,
          total,
        })
        return {
          ...base,
          buckets,
          last_updated: dataLastUpdated?.toISOString() ?? null,
          stale: false,
          total,
          ...startAndCurrent(challenge, data.baseline, data.current),
          ...(breakdown ? { breakdown } : {}),
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        await updateChallengeMemberCache(hostUser, member.id, {
          baseline: member.cached_baseline,
          breakdown: member.cached_breakdown,
          buckets: member.cached_buckets,
          current: member.cached_current,
          dataLastUpdated: member.data_last_updated,
          error: message,
          stamp: null,
          total: member.cached_total,
        })
        return cachedStanding(member, challenge, base, true)
      }
    }),
  )

  const score = (standing: ChallengeStanding) => standingScore(challenge.spec.aggregation, standing)
  return standings.filter((standing) => standing !== null).sort((a, b) => compareScores(score(a), score(b)))
}
