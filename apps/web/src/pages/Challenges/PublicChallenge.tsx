/**
 * PublicChallenge - read-only challenge view at /u/:username/:slug when the slug
 * resolves to a challenge. Shows a cumulative "race" chart (one line per member)
 * and a leaderboard, plus join actions. Rendered without app chrome for
 * anonymous visitors; logged-in viewers keep their nav (see AppShell).
 */
import type { ChallengeStanding, PublicChallenge as PublicChallengeData } from '@aurboda/api-spec'

import { isChangeAggregation } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { fetchChallengeThread, fetchPublicChallengeStandings, joinChallengeByUrl } from '../../state/api'
import { auth } from '../../state/auth'
import { usePageTitle } from '../../utils/pageTitle'
import { ChallengeThread, challengeThreadKey } from './ChallengeThread'
import { ViewerUpdatesSwitch } from './ChallengeUpdates'
import { ChallengeView } from './ChallengeView'
import { joinPagePath } from './join-query'
import { ownProfileUrl } from './own-tests'
import { OwnTests } from './OwnTests'
import { sharingNote } from './spec-label'
import './style.css'

const signedInProfileUrl = (): string | undefined =>
  auth.value.token ? ownProfileUrl(window.location.origin, auth.value.user) : undefined

const isActiveMember = (
  standings: ChallengeStanding[] | undefined,
  profileUrl: string | undefined,
): boolean => (standings ?? []).some((s) => s.status === 'active' && s.identity_base_url === profileUrl)

/** Joins in one click, or for an improvement on the page that has its tests and what to post in its thread. */
function JoinAction({
  challenge,
  onJoined,
  slug,
  username,
}: {
  challenge: PublicChallengeData
  onJoined: () => void
  slug: string
  username: string
}) {
  const queryClient = useQueryClient()
  const joinMutation = useMutation({
    mutationFn: () => joinChallengeByUrl(challenge.share_url),
    onError: (e) => alert(e instanceof Error ? e.message : 'Failed to join.'),
    onSuccess: async () => {
      onJoined()
      void queryClient.invalidateQueries({ queryKey: challengeThreadKey(username, slug) })
      // Refetch with the cache buster so the just-joined member shows up immediately
      // (a plain refetch can be served the pre-join list from the endpoint's 60s HTTP
      // cache), and seed the query cache with the fresh result so no stale refetch races.
      const fresh = await fetchPublicChallengeStandings(username, slug, { bustCache: true })
      queryClient.setQueryData(['challengeStandings', username, slug], fresh)
    },
  })
  const note = sharingNote(challenge.spec)

  return (
    <>
      {note && <p class="challenge-sharing-note">{note}</p>}
      {isChangeAggregation(challenge.spec.aggregation) ? (
        <a class="btn-primary" href={joinPagePath(challenge.share_url)}>
          Join
        </a>
      ) : (
        <button class="btn-primary" disabled={joinMutation.isPending} onClick={() => joinMutation.mutate()}>
          Join
        </button>
      )}
    </>
  )
}

export function PublicChallenge({
  username,
  slug,
  challenge,
}: {
  username: string
  slug: string
  challenge: PublicChallengeData
}) {
  const isLoggedIn = Boolean(auth.value.token)
  const isOwner = isLoggedIn && auth.value.user === username
  const [joined, setJoined] = useState(false)
  usePageTitle(challenge.name, isOwner ? '/challenges' : undefined)

  const standingsQuery = useQuery({
    // Past the endpoint's 60 s HTTP cache for a member back from the join page or from logging a test.
    queryFn: () =>
      fetchPublicChallengeStandings(username, slug, {
        bustCache: isLoggedIn && isChangeAggregation(challenge.spec.aggregation),
      }),
    queryKey: ['challengeStandings', username, slug],
    staleTime: 60 * 1000,
  })

  const you = signedInProfileUrl()
  const isMember = joined || isActiveMember(standingsQuery.data, you)
  const canJoin = isLoggedIn && !isOwner && !isMember && !standingsQuery.isLoading

  const joinFromOtherHost = () => {
    const host = window.prompt('Enter your Aurboda host (e.g. https://aurboda.net):')?.trim()
    if (!host) return
    const base = host.startsWith('http') ? host : `https://${host}`
    window.location.href = `${base.replace(/\/+$/, '')}${joinPagePath(challenge.share_url)}`
  }

  return (
    <div class="dashboard public-dashboard public-challenge">
      <ChallengeView
        challenge={challenge}
        standings={standingsQuery.data}
        loading={standingsQuery.isLoading}
        failed={standingsQuery.isLoadingError || (standingsQuery.isPending && standingsQuery.isPaused)}
        attribution={
          <a class="public-attribution" href={`/u/${encodeURIComponent(username)}`}>
            @{username}
          </a>
        }
        actions={
          <>
            {canJoin && (
              <JoinAction
                challenge={challenge}
                onJoined={() => setJoined(true)}
                slug={slug}
                username={username}
              />
            )}
            {isMember && !isOwner && <span class="challenge-joined">✓ Joined</span>}
            <button class="btn-secondary" onClick={joinFromOtherHost}>
              Join from another instance
            </button>
            {isOwner && (
              <a class="btn-secondary" href="/challenges">
                Manage
              </a>
            )}
          </>
        }
        ownTests={
          isMember && (
            <OwnTests challengeUrl={challenge.share_url} endTs={challenge.end_ts} spec={challenge.spec} />
          )
        }
        you={you}
      />

      <ChallengeThread
        challengeUrl={challenge.share_url}
        queryKey={[...challengeThreadKey(username, slug), isLoggedIn ? 'viewer' : 'public']}
        fetchPage={(cursor) => fetchChallengeThread(username, slug, challenge.share_url, cursor)}
        updates={<ViewerUpdatesSwitch challenge={challenge} isMember={isMember} isOwner={isOwner} />}
      />
    </div>
  )
}
