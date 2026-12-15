import type { ChallengeStanding, PublicChallenge } from '@aurboda/api-spec'

import { canonicalChallengeUrl } from '@aurboda/api-spec'

import type { ChallengeMemberRecord, ChallengeParticipationRecord, ChallengeRecord } from '../db/index.ts'

import { auditError } from './audit-log.ts'
import {
  hasStaleMember,
  MAX_ANNOUNCE_AGE_MS,
  MAX_ANNOUNCEMENTS_PER_SWEEP,
  RESULT_GRACE_MS,
  STALE_ACCEPT_AFTER_MS,
} from './challenge-results.ts'
import { parseChallengePageUrl } from './challenge-thread.ts'
import { notifier, type Notifier, type RaiseNotificationInput } from './notifications.ts'
import { buildProfileUrl, buildShareUrl } from './share-urls.ts'

type RaiseBestEffort = Notifier['raiseBestEffort']

const defaultRaise: RaiseBestEffort = (user, input) => notifier.raiseBestEffort(user, input)

const enc = encodeURIComponent

export interface ChallengePlacing {
  rank: number
  tied: boolean
  member_count: number
  total: number
}

/** Where `identity` placed among the active members, by competition ranking (1, 1, 3); null when not an active member. */
export const challengePlacing = (
  standings: ChallengeStanding[],
  identity: string,
): ChallengePlacing | null => {
  const active = standings.filter((s) => s.status === 'active')
  const mine = active.find((s) => s.identity_base_url === identity)
  if (mine == null) return null
  return {
    member_count: active.length,
    rank: 1 + active.filter((s) => s.total > mine.total).length,
    tied: active.some((s) => s !== mine && s.total === mine.total),
    total: mine.total,
  }
}

export const challengeJoinedNotice = (
  host: string,
  challenge: Pick<ChallengeRecord, 'id' | 'name' | 'slug'>,
  member: Pick<ChallengeMemberRecord, 'display_name' | 'id' | 'identity_base_url' | 'kind'>,
): RaiseNotificationInput => ({
  data: {
    challenge_id: challenge.id,
    identity_base_url: member.identity_base_url,
    kind: member.kind,
    member_id: member.id,
  },
  dedupe_key: `challenge_joined:${challenge.id}:${member.identity_base_url}`,
  link: `/u/${enc(host)}/${enc(challenge.slug)}`,
  title: `${member.display_name} joined ${challenge.name}`,
  type: 'challenge_joined',
})

/**
 * Tells the host that someone joined. Keyed on the challenge and the member's identity, so a
 * re-registration, or a leave and rejoin (a new row), raises nothing. Never throws.
 */
export const notifyChallengeJoined =
  (raise: RaiseBestEffort = defaultRaise) =>
  async (
    host: string,
    challenge: Pick<ChallengeRecord, 'id' | 'name' | 'slug'>,
    member: Pick<ChallengeMemberRecord, 'display_name' | 'id' | 'identity_base_url' | 'kind' | 'local_user'>,
  ): Promise<void> => {
    if (member.local_user === host) return
    await raise(host, challengeJoinedNotice(host, challenge, member))
  }

export const ordinal = (n: number): string => {
  const lastTwo = n % 100
  if (lastTwo >= 11 && lastTwo <= 13) return `${n}th`
  const suffix = { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'
  return `${n}${suffix}`
}

const roundTotal = (total: number): number => Math.round(total * 10) / 10

export const challengeFinishedNotice = ({
  challengeUrl,
  link,
  name,
  placing,
  unit,
}: {
  challengeUrl: string
  link: string
  name: string
  placing: ChallengePlacing | null
  unit: string
}): RaiseNotificationInput => ({
  body:
    placing == null
      ? 'The final standings are on the challenge page.'
      : `You placed ${placing.tied ? 'tied ' : ''}${ordinal(placing.rank)} of ${placing.member_count} with ${roundTotal(placing.total)} ${unit}.`,
  data: {
    challenge_url: challengeUrl,
    member_count: placing?.member_count ?? null,
    rank: placing?.rank ?? null,
    total: placing?.total ?? null,
    unit,
  },
  dedupe_key: `challenge_finished:${challengeUrl}`,
  link,
  title: `${name} has ended`,
  type: 'challenge_finished',
})

export interface HostedChallengeFinishedDeps {
  listMembers: (user: string, challengeId: string) => Promise<ChallengeMemberRecord[]>
  raiseBestEffort: RaiseBestEffort
  webHost: string
}

/** The host and every active local member hear that a challenge hosted here ended, each with their own placing. */
export const notifyHostedChallengeFinished =
  (deps: HostedChallengeFinishedDeps) =>
  async (host: string, challenge: ChallengeRecord, standings: ChallengeStanding[]): Promise<void> => {
    const members = await deps.listMembers(host, challenge.id)
    const recipients = new Set([
      host,
      ...members.flatMap((m) =>
        m.kind === 'local' && m.status === 'active' && m.local_user ? [m.local_user] : [],
      ),
    ])
    const shareUrl = buildShareUrl(deps.webHost, host, challenge.slug)
    const challengeUrl = canonicalChallengeUrl(shareUrl) ?? shareUrl
    await Promise.all(
      [...recipients].map((recipient) =>
        deps.raiseBestEffort(
          recipient,
          challengeFinishedNotice({
            challengeUrl,
            link: `/u/${enc(host)}/${enc(challenge.slug)}`,
            name: challenge.name,
            placing: challengePlacing(standings, buildProfileUrl(deps.webHost, recipient)),
            unit: challenge.spec.unit,
          }),
        ),
      ),
    )
  }

export interface HostChallengeSnapshot {
  challenge: Pick<PublicChallenge, 'end_ts' | 'name'>
  standings: ChallengeStanding[] | undefined
}

export interface FinishedParticipationsDeps {
  listUsers: () => Promise<string[]>
  listAwaiting: (
    user: string,
    window: { endedAfter: Date; endedBefore: Date },
  ) => Promise<ChallengeParticipationRecord[]>
  /** False when another sweep already claimed the participation's notice. */
  claim: (user: string, participationId: string) => Promise<boolean>
  /** The host's public page and standings; null when it is not an Aurboda server or cannot be read. */
  readHost: (participation: ChallengeParticipationRecord) => Promise<HostChallengeSnapshot | null>
  updateEnd: (user: string, participationId: string, endTs: Date) => Promise<unknown>
  raiseBestEffort: RaiseBestEffort
  webHost: string
  now?: () => Date
}

const listAwaitingParticipations = async (
  deps: FinishedParticipationsDeps,
  user: string,
  window: { endedAfter: Date; endedBefore: Date },
): Promise<ChallengeParticipationRecord[]> => {
  try {
    return await deps.listAwaiting(user, window)
  } catch (error) {
    auditError(user, 'data', 'Challenge finish sweep could not list participations', { error: String(error) })
    return []
  }
}

const finishParticipation = async (
  deps: FinishedParticipationsDeps,
  user: string,
  participation: ChallengeParticipationRecord,
  { hostedHere, now }: { hostedHere: boolean; now: Date },
): Promise<void> => {
  if (hostedHere) {
    await deps.claim(user, participation.id)
    return
  }
  const view = await deps.readHost(participation)
  const hostEnd = view == null ? Number.NaN : Date.parse(view.challenge.end_ts)
  if (hostEnd > now.getTime() - RESULT_GRACE_MS) {
    await deps.updateEnd(user, participation.id, new Date(hostEnd))
    return
  }
  const staleAcceptable = now.getTime() - participation.end_ts.getTime() >= STALE_ACCEPT_AFTER_MS
  const standings = view?.standings
  const ready = standings != null && !hasStaleMember(standings)
  if (!ready && !staleAcceptable) return
  if (!(await deps.claim(user, participation.id))) return
  await deps.raiseBestEffort(
    user,
    challengeFinishedNotice({
      challengeUrl: canonicalChallengeUrl(participation.challenge_url) ?? participation.challenge_url,
      link: `/challenges/joined/${enc(participation.id)}`,
      name: view?.challenge.name ?? participation.name,
      placing: standings == null ? null : challengePlacing(standings, buildProfileUrl(deps.webHost, user)),
      unit: participation.spec.unit,
    }),
  )
}

/**
 * The member side of `challenge_finished`, for challenges hosted on another server: after the same
 * grace as the result sweep, each active participation is told the challenge ended, with the
 * placing the host's public standings give. A host that cannot be read, or whose standings are
 * stale, is retried until `STALE_ACCEPT_AFTER_MS` after the end; then the notice goes without a
 * placing. A host that moved the end is followed. Challenges hosted here are only claimed: the
 * host side tells their local members.
 */
export const notifyFinishedParticipations = async (deps: FinishedParticipationsDeps): Promise<void> => {
  const now = deps.now?.() ?? new Date()
  const window = {
    endedAfter: new Date(now.getTime() - MAX_ANNOUNCE_AGE_MS),
    endedBefore: new Date(now.getTime() - RESULT_GRACE_MS),
  }
  let reads = 0
  for (const user of await deps.listUsers()) {
    if (reads >= MAX_ANNOUNCEMENTS_PER_SWEEP) return
    for (const participation of await listAwaitingParticipations(deps, user, window)) {
      const hostedHere = parseChallengePageUrl(deps.webHost, participation.challenge_url) != null
      if (!hostedHere) {
        if (reads >= MAX_ANNOUNCEMENTS_PER_SWEEP) return
        reads++
      }
      await finishParticipation(deps, user, participation, { hostedHere, now }).catch((error: unknown) =>
        auditError(user, 'data', 'Challenge finish notice failed', {
          error: String(error),
          participation_id: participation.id,
        }),
      )
    }
  }
}
