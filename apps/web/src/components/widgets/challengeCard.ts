import {
  canonicalChallengeUrl,
  type Challenge,
  type ChallengeCardConfig,
  type ChallengeParticipation,
  type ChallengeStanding,
  type ChallengeTimeStatus,
  parseChallengeUrl,
  type PublicChallenge,
} from '@aurboda/api-spec'

import { type ChallengeItem, groupChallengeItems } from '../../pages/Challenges/challenge-status'
import { joinedChallengeHref } from '../../pages/Challenges/joined-link'
import { formatChallengeWindow } from '../../pages/Challenges/race-series'
import { describeSpec } from '../../pages/Challenges/spec-label'
import { type ChallengeRaceView, liveRaceView } from '../../pages/Feed/challenge-race-view'
import { podiumMedal } from '../../utils/podium'

export interface ChallengeCardPick {
  /** Canonical (`canonicalChallengeUrl`): what the card's config stores. */
  url: string
  name: string
  status: ChallengeTimeStatus
  detail: string
  source: ChallengeItem
}

const itemUrl = (item: ChallengeItem): string =>
  item.kind === 'hosted' ? item.challenge.share_url : item.participation.challenge_url

const itemSummary = (item: ChallengeItem): Challenge | ChallengeParticipation =>
  item.kind === 'hosted' ? item.challenge : item.participation

const statusOrder: ChallengeTimeStatus[] = ['ongoing', 'upcoming', 'ended']

const activeParticipations = (joined: ChallengeParticipation[]): ChallengeParticipation[] =>
  joined.filter((p) => p.status === 'active')

/**
 * What a challenge card can show: the challenges you host and the ones you are still in, ongoing
 * (ending soonest first), then upcoming (starting soonest), then ended (most recent first).
 */
export const challengeCardPicks = (
  hosted: Challenge[],
  joined: ChallengeParticipation[],
  now: Date,
): ChallengeCardPick[] => {
  const groups = groupChallengeItems(hosted, activeParticipations(joined), now)
  return statusOrder.flatMap((status) =>
    groups[status].flatMap((item): ChallengeCardPick[] => {
      const url = canonicalChallengeUrl(itemUrl(item))
      if (!url) return []
      const summary = itemSummary(item)
      return [
        {
          detail: `${describeSpec(summary.spec)} · ${formatChallengeWindow(summary.start_ts, summary.end_ts, summary.timezone)}`,
          name: summary.name,
          source: item,
          status,
          url,
        },
      ]
    }),
  )
}

export const defaultChallengeUrl = (picks: ChallengeCardPick[]): string | undefined => picks[0]?.url

export type ChallengeCardTarget =
  | { kind: 'hosted'; username: string; slug: string; href: string }
  | { kind: 'joined'; participation: ChallengeParticipation; href: string }

const sameChallenge = (canonical: string | null, url: string): boolean =>
  canonical !== null && canonicalChallengeUrl(url) === canonical

const hostedRef = (shareUrl: string): { username: string; slug: string } | null => {
  const canonical = canonicalChallengeUrl(shareUrl)
  const parsed = canonical ? parseChallengeUrl(canonical) : null
  if (!parsed) return null
  try {
    return { slug: decodeURIComponent(parsed.slug), username: decodeURIComponent(parsed.username) }
  } catch {
    return null
  }
}

/** Which of your challenges a card's URL names; `null` once you have left it or it was deleted. */
export const findChallengeCardTarget = (
  url: string,
  hosted: Challenge[],
  joined: ChallengeParticipation[],
  origin: string,
): ChallengeCardTarget | null => {
  const canonical = canonicalChallengeUrl(url)
  for (const challenge of hosted) {
    if (!sameChallenge(canonical, challenge.share_url)) continue
    const ref = hostedRef(challenge.share_url)
    if (ref) return { href: challenge.share_url, kind: 'hosted', ...ref }
  }
  const participation = activeParticipations(joined).find((p) => sameChallenge(canonical, p.challenge_url))
  return participation
    ? {
        href: joinedChallengeHref(participation.challenge_url, participation.id, origin),
        kind: 'joined',
        participation,
      }
    : null
}

/**
 * The race card for a challenge on a dashboard: the race view its page shows, with the window in
 * the spec line, the podium medalled once it has ended, and no join link (the card's title links).
 */
export const challengeCardView = (
  challenge: PublicChallenge,
  standings: ChallengeStanding[],
  now: Date,
): { view: ChallengeRaceView; finished: boolean } => {
  const race = liveRaceView(challenge, standings)
  const active = standings.filter((s) => s.status === 'active')
  const ended = now.getTime() >= new Date(challenge.end_ts).getTime()
  const { spec } = challenge
  const view: ChallengeRaceView = {
    ...race,
    link: null,
    rows: race.rows.map((row, i) => {
      const medal = ended && active[i].total > 0 ? podiumMedal(row.rank) : null
      return medal ? { ...row, medal } : row
    }),
    specLabel: `${describeSpec(spec)} (${spec.unit}) · ${formatChallengeWindow(challenge.start_ts, challenge.end_ts, challenge.timezone)}`,
  }
  return { finished: ended && active.some((s) => s.total > 0), view }
}

export const challengeCardTitle = (config: Pick<ChallengeCardConfig, 'title'>, name?: string): string =>
  config.title?.trim() || name || 'Challenge'
