import { canonicalChallengeUrl, type ChallengeOwnTestArea } from '@aurboda/api-spec'

import { getChallengeBySlug } from '../db/index.ts'
import { findParticipation } from './challenge-federation.ts'
import { memberOwnTests, type ScoredChallenge } from './challenge-spec.ts'
import { parseChallengePageUrl } from './challenge-thread.ts'

export type OwnTestsResult =
  | { areas: ChallengeOwnTestArea[]; ok: true }
  | { error: string; ok: false; status: 400 | 404 }

/** The challenge when the user hosts it, else their participation in it; null when it is neither. */
const ownChallenge = async (
  user: string,
  challengeUrl: string,
  webHost: string,
): Promise<ScoredChallenge | null> => {
  const local = parseChallengePageUrl(webHost, challengeUrl)
  if (local?.username === user) return getChallengeBySlug(user, local.slug)
  const participation = await findParticipation(user, challengeUrl)
  return participation?.status === 'active' ? participation : null
}

/** The caller's own results on the tests of an assessment challenge they host or have joined. */
export const getOwnChallengeTests = async ({
  challengeUrl,
  now,
  user,
  webHost,
}: {
  challengeUrl: string
  now: Date
  user: string
  webHost: string
}): Promise<OwnTestsResult> => {
  const canonical = canonicalChallengeUrl(challengeUrl)
  if (canonical === null) return { error: 'Not a valid challenge URL', ok: false, status: 400 }
  const challenge = await ownChallenge(user, canonical, webHost)
  if (!challenge) {
    return { error: 'You neither host nor have joined that challenge', ok: false, status: 404 }
  }
  const areas = await memberOwnTests(user, challenge, now)
  return areas
    ? { areas, ok: true }
    : { error: 'That challenge has no tests: it is not an assessment', ok: false, status: 400 }
}
