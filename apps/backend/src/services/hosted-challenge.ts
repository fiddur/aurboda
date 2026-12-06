import type {
  ChallengeEffectiveBucketSize,
  ChallengeMembersResponse,
  ChallengeStanding,
} from '@aurboda/api-spec'

import { getChallengeById, listChallengeMembers } from '../db/index.ts'
import { effectiveBucketSize } from './challenge-spec.ts'
import { getChallengeStandings } from './challenge-standings.ts'

export type HostedChallengeMember = ChallengeMembersResponse['members'][number]

export interface HostedChallengeStandings {
  effective_bucket_size: ChallengeEffectiveBucketSize
  members: ChallengeStanding[]
}

/** The members of a challenge the user hosts; null when they host none with that id. */
export const getHostedChallengeMembers = async (
  user: string,
  challengeId: string,
): Promise<HostedChallengeMember[] | null> => {
  if (!(await getChallengeById(user, challengeId))) return null
  const members = await listChallengeMembers(user, challengeId)
  return members.map((m) => ({
    display_name: m.display_name,
    id: m.id,
    identity_base_url: m.identity_base_url,
    status: m.status,
  }))
}

/** The standings of a challenge the user hosts; null when they host none with that id. */
export const getHostedChallengeStandings = async (
  user: string,
  challengeId: string,
  options: { refresh?: boolean } = {},
): Promise<HostedChallengeStandings | null> => {
  const record = await getChallengeById(user, challengeId)
  if (!record) return null
  return {
    effective_bucket_size: effectiveBucketSize(record.spec.bucket_size, record.start_ts, record.end_ts),
    members: await getChallengeStandings(user, record, options),
  }
}
