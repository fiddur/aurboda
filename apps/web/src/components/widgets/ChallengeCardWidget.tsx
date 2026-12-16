import type {
  ChallengeCardConfig,
  ChallengeParticipation,
  ChallengeStanding,
  PublicChallenge,
} from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useQuery } from '@tanstack/react-query'
import { useMemo } from 'preact/hooks'

import { hostPageLink } from '../../pages/Challenges/joined-link'
import { formatChallengeWindow } from '../../pages/Challenges/race-series'
import { describeSpec } from '../../pages/Challenges/spec-label'
import { ChallengeRace } from '../../pages/Feed/ChallengeRace'
import {
  fetchJoinedChallenge,
  fetchPublicChallengeStandings,
  fetchPublicResource,
  listChallenges,
  listMyChallengeParticipations,
} from '../../state/api'
import { challengeCardTitle, challengeCardView, findChallengeCardTarget } from './challengeCard'
import './ChallengeCardWidget.css'

const STALE_TIME = 60 * 1000

function Shell({
  title,
  href,
  note,
  children,
}: {
  title: string
  href?: string
  note?: string
  children: ComponentChildren
}) {
  return (
    <div class="chart-widget challenge-card-widget">
      <div class="chart-widget-header">
        <h4>{href ? <a href={href}>{title}</a> : title}</h4>
      </div>
      {note && <p class="challenge-card-note">{note}</p>}
      {children}
    </div>
  )
}

function NoLongerIn({ config, note }: { config: ChallengeCardConfig; note?: string }) {
  return (
    <Shell title={challengeCardTitle(config)} note={note}>
      <p class="challenge-card-muted">You’re no longer in this challenge.</p>
      <a href="/challenges">Your challenges</a>
    </Shell>
  )
}

function RaceBody({ challenge, standings }: { challenge: PublicChallenge; standings: ChallengeStanding[] }) {
  const { view, finished } = useMemo(
    () => challengeCardView(challenge, standings, new Date()),
    [challenge, standings],
  )
  return (
    <>
      {finished && (
        <p class="challenge-final">🏁 Finished — standings settle once the host has announced the result</p>
      )}
      <ChallengeRace view={view} height={220} />
    </>
  )
}

function HostUnreadable({
  participation,
  hostPageUrl,
}: {
  participation: ChallengeParticipation
  hostPageUrl?: string
}) {
  const hostLink = hostPageLink(hostPageUrl)
  return (
    <>
      <p class="timeline-challenge-spec">
        {describeSpec(participation.spec)} ({participation.spec.unit}) ·{' '}
        {formatChallengeWindow(participation.start_ts, participation.end_ts, participation.timezone)}
      </p>
      <p class="challenge-card-muted">Standings are on the host’s page.</p>
      {hostLink && (
        <a href={hostLink.href} target="_blank" rel="noopener noreferrer">
          Open on {hostLink.host}
        </a>
      )}
    </>
  )
}

function JoinedBody({
  config,
  participation,
  href,
  note,
}: {
  config: ChallengeCardConfig
  participation: ChallengeParticipation
  href: string
  note?: string
}) {
  const query = useQuery({
    queryFn: () => fetchJoinedChallenge(participation.id),
    queryKey: ['joinedChallenge', participation.id],
    staleTime: STALE_TIME,
  })
  if (query.data === null) return <NoLongerIn config={config} note={note} />
  const title = challengeCardTitle(config, query.data?.challenge?.name ?? participation.name)
  return (
    <Shell title={title} href={href} note={note}>
      {query.isLoading ? (
        <div class="chart-loading">Loading...</div>
      ) : query.isError ? (
        <p class="challenge-card-muted">This challenge could not be loaded.</p>
      ) : query.data?.challenge && query.data.standings ? (
        <RaceBody challenge={query.data.challenge} standings={query.data.standings} />
      ) : (
        <HostUnreadable participation={participation} hostPageUrl={query.data?.host_page_url} />
      )}
    </Shell>
  )
}

function HostedBody({
  config,
  username,
  slug,
  href,
  note,
}: {
  config: ChallengeCardConfig
  username: string
  slug: string
  href: string
  note?: string
}) {
  const resource = useQuery({
    queryFn: () => fetchPublicResource(username, slug),
    queryKey: ['publicResource', username, slug],
    retry: false,
    staleTime: STALE_TIME,
  })
  const challenge = resource.data?.type === 'challenge' ? resource.data.challenge : undefined
  const standings = useQuery({
    enabled: challenge != null,
    queryFn: () => fetchPublicChallengeStandings(username, slug),
    queryKey: ['challengeStandings', username, slug],
    staleTime: STALE_TIME,
  })
  return (
    <Shell title={challengeCardTitle(config, challenge?.name)} href={href} note={note}>
      {resource.isLoading || (challenge && standings.isLoading) ? (
        <div class="chart-loading">Loading...</div>
      ) : challenge && standings.data ? (
        <RaceBody challenge={challenge} standings={standings.data} />
      ) : (
        <p class="challenge-card-muted">This challenge could not be loaded.</p>
      )}
    </Shell>
  )
}

export function ChallengeCardWidget({ config, note }: { config: ChallengeCardConfig; note?: string }) {
  const hosted = useQuery({ queryFn: listChallenges, queryKey: ['challenges'], staleTime: STALE_TIME })
  const joined = useQuery({
    queryFn: listMyChallengeParticipations,
    queryKey: ['challengeParticipations'],
    staleTime: STALE_TIME,
  })
  const target = useMemo(
    () =>
      hosted.data && joined.data
        ? findChallengeCardTarget(config.challenge_url, hosted.data, joined.data, window.location.origin)
        : null,
    [config.challenge_url, hosted.data, joined.data],
  )

  if (hosted.isLoading || joined.isLoading) {
    return (
      <Shell title={challengeCardTitle(config)} note={note}>
        <div class="chart-loading">Loading...</div>
      </Shell>
    )
  }
  if (hosted.isError || joined.isError) {
    return (
      <Shell title={challengeCardTitle(config)} note={note}>
        <p class="challenge-card-muted">Couldn’t load your challenges.</p>
      </Shell>
    )
  }
  if (!target) return <NoLongerIn config={config} note={note} />
  return target.kind === 'hosted' ? (
    <HostedBody
      config={config}
      username={target.username}
      slug={target.slug}
      href={target.href}
      note={note}
    />
  ) : (
    <JoinedBody config={config} participation={target.participation} href={target.href} note={note} />
  )
}
