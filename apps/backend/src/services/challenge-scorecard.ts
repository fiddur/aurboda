/** The scorecard of an assessment challenge: what it may hold, and a member's own results on it. */
import type {
  ChallengeOwnTestArea,
  ChallengeSpec,
  StoredExerciseCatalog,
  StoredMetricCatalog,
} from '@aurboda/api-spec'

import { canonicalChallengeUrl } from '@aurboda/api-spec'

import { getChallengeBySlug } from '../db/index.ts'
import { findParticipation } from './challenge-federation.ts'
import { memberOwnTests, type ScoredChallenge } from './challenge-spec.ts'
import { parseChallengePageUrl } from './challenge-thread.ts'
import { loadExerciseCatalog } from './exercise-catalog.ts'
import { loadMetricCatalog } from './metric-catalog.ts'
import { definitionError } from './scorecard/index.ts'
import { isLocalOnly } from './scorecard/local-only.ts'

/** Why a challenge cannot be scored on its card on every server, naming the tests; null when it can. */
export const challengeCardError = (
  { scorecard }: Pick<ChallengeSpec, 'scorecard'>,
  catalogs: { exercises: () => StoredExerciseCatalog; metrics: () => StoredMetricCatalog } = {
    exercises: loadExerciseCatalog,
    metrics: loadMetricCatalog,
  },
): string | null => {
  if (!scorecard) return null
  const invalid = definitionError(scorecard, catalogs.exercises())
  if (invalid) return invalid
  const metrics = catalogs.metrics()
  const names = scorecard.areas
    .flatMap(({ rows }) => rows.filter((row) => isLocalOnly(row, metrics)))
    .map(({ name }) => name)
  return names.length === 0
    ? null
    : `A challenge can not include a test on a custom metric or an exercise given by name, which other members do not have: ${names.join(', ')}`
}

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
