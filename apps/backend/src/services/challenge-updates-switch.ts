/** Whether a user's improvements in a challenge are posted in its thread, whoever hosts it. */
import { canonicalChallengeUrl, type ChallengeParticipation, isChangeAggregation } from '@aurboda/api-spec'

import type { ChallengeSpecFields } from '../db/index.ts'

import {
  deleteChallenge,
  deleteChallengeUpdates,
  getChallengeById,
  getParticipationById,
  listEnabledChallengeUpdates,
  setChallengeUpdatesEnabled,
} from '../db/index.ts'
import { serializeParticipation } from './challenge-spec.ts'
import { buildShareUrl } from './share-urls.ts'

/** The address a hosted challenge goes by in `challenge_updates`, as in a member's participation. */
export const hostedChallengeUrl = (webHost: string, host: string, slug: string): string => {
  const url = buildShareUrl(webHost, host, slug)
  return canonicalChallengeUrl(url) ?? url
}

/** The addresses of the challenges whose thread the user's improvements are posted in. */
export const announcedChallengeUrls = async (user: string): Promise<ReadonlySet<string>> =>
  new Set((await listEnabledChallengeUpdates(user)).map(({ challenge_url }) => challenge_url))

/** Does what a body's `announce_updates` says: nothing when it is left out, or for another scoring than improvement. */
export const switchChallengeUpdates = async (
  user: string,
  challenge: { challenge_url: string; spec: Pick<ChallengeSpecFields, 'aggregation'> },
  announceUpdates: boolean | undefined,
): Promise<void> => {
  if (announceUpdates === undefined) return
  if (announceUpdates && !isChangeAggregation(challenge.spec.aggregation)) return
  await setChallengeUpdatesEnabled(user, challenge.challenge_url, announceUpdates, new Date())
}

/** Switches the posts of a member; answers the participation as it is then, or null when there is none. */
export const setParticipationUpdates = async (
  user: string,
  id: string,
  announceUpdates: boolean,
): Promise<ChallengeParticipation | null> => {
  const participation = await getParticipationById(user, id)
  if (!participation) return null
  await switchChallengeUpdates(user, participation, announceUpdates)
  return serializeParticipation(participation, await announcedChallengeUrls(user))
}

/** Deletes a hosted challenge with its members, and what is kept of the host's posts in it. */
export const deleteHostedChallenge = async (
  user: string,
  id: string,
  webHost: string | undefined,
): Promise<boolean> => {
  const challenge = webHost === undefined ? null : await getChallengeById(user, id)
  const deleted = await deleteChallenge(user, id)
  if (deleted && challenge && webHost !== undefined) {
    await deleteChallengeUpdates(user, hostedChallengeUrl(webHost, user, challenge.slug))
  }
  return deleted
}
