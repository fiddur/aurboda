/**
 * ChallengeJoin - /challenges/join?challenge=<url>. Shows the challenge, joins it on this (the
 * user's own) instance on the Join click, and stays here (see `confirmedJoinTarget`). Both "Join
 * from another instance" on a host's page and the Android widget's suggestion land here. Never
 * joins on load: any site can link here.
 */
import type { ChallengePreview } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useMutation, useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'

import { apiErrorMessage, joinChallengeByUrl, previewChallenge } from '../../state/api'
import { auth } from '../../state/auth'
import { confirmedJoinTarget, hostProfileUrl, joinPagePath, parseJoinQuery } from './join-query'
import { formatChallengeWindow } from './race-series'
import { describeSpecWithUnit, sharingNote } from './spec-label'
import './style.css'

const errorText = (error: unknown, fallback: string): string =>
  apiErrorMessage(error, error instanceof Error ? error.message : fallback)

export function ChallengeJoin() {
  const { query } = useLocation()
  const { challengeUrl, safeChallengeUrl } = parseJoinQuery(query)
  const isLoggedIn = Boolean(auth.value.token)

  const previewQuery = useQuery({
    enabled: isLoggedIn && Boolean(challengeUrl),
    queryFn: () => previewChallenge(challengeUrl),
    queryKey: ['challengePreview', challengeUrl],
    retry: false,
  })

  const joinMutation = useMutation({
    mutationFn: () => joinChallengeByUrl(challengeUrl),
    onSuccess: () => {
      window.location.href = confirmedJoinTarget(
        previewQuery.data?.share_url ?? challengeUrl,
        window.location.origin,
      )
    },
  })

  if (!challengeUrl) {
    return (
      <div class="page challenges-page">
        <h1>Join a challenge</h1>
        <p class="public-muted">No challenge URL was provided.</p>
      </div>
    )
  }

  if (!isLoggedIn) {
    return (
      <div class="page challenges-page">
        <h1>Join a challenge</h1>
        <p>
          Please <a href={`/login?next=${encodeURIComponent(joinPagePath(challengeUrl))}`}>log in</a> to join
          this challenge on your instance.
        </p>
      </div>
    )
  }

  const joinError = joinMutation.isError && (
    <p class="challenges-empty">
      {errorText(joinMutation.error, 'Failed to join.')}{' '}
      {safeChallengeUrl && <a href={safeChallengeUrl}>Open the challenge</a>}
    </p>
  )

  if (!previewQuery.data) {
    return (
      <div class="page challenges-page">
        <h1>Join a challenge</h1>
        {previewQuery.isError ? (
          <p class="challenges-empty">
            {errorText(previewQuery.error, 'Could not read this challenge.')}{' '}
            {safeChallengeUrl && <a href={safeChallengeUrl}>Open the challenge</a>}
          </p>
        ) : (
          <p class="public-muted">Loading the challenge…</p>
        )}
      </div>
    )
  }

  return (
    <ChallengeJoinConfirm
      challenge={previewQuery.data}
      joinError={joinError}
      joining={joinMutation.isPending || joinMutation.isSuccess}
      onJoin={() => joinMutation.mutate()}
      safeChallengeUrl={safeChallengeUrl}
    />
  )
}

function ChallengeJoinConfirm({
  challenge,
  joinError,
  joining,
  onJoin,
  safeChallengeUrl,
}: {
  challenge: ChallengePreview
  joinError: ComponentChildren
  joining: boolean
  onJoin: () => void
  safeChallengeUrl: string | null
}) {
  const hostUrl = hostProfileUrl(challenge.share_url)
  const note = sharingNote(challenge.spec)
  return (
    <div class="page challenges-page challenge-join-confirm">
      <h1>{challenge.name}</h1>
      <p>Hosted by {hostUrl ? <a href={hostUrl}>{challenge.host_handle}</a> : challenge.host_handle}</p>
      <p class="challenge-view-meta">
        {describeSpecWithUnit(challenge.spec)} ·{' '}
        {formatChallengeWindow(challenge.start_ts, challenge.end_ts, challenge.timezone)}
      </p>
      {note && <p class="challenge-sharing-note">{note}</p>}
      <div class="challenge-view-actions">
        <button class="btn-primary" disabled={joining} onClick={onJoin}>
          {joining ? 'Joining…' : 'Join'}
        </button>
        {safeChallengeUrl && (
          <a class="btn-secondary" href={safeChallengeUrl}>
            View challenge
          </a>
        )}
      </div>
      {joinError}
    </div>
  )
}
