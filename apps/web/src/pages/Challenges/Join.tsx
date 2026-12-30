/**
 * ChallengeJoin - /challenges/join?challenge=<url>. Shows the challenge, joins it on this (the
 * user's own) instance on the Join click, and stays here (see `confirmedJoinTarget`). Both "Join
 * from another instance" on a host's page and the Android widget's suggestion land here. Never
 * joins on load: any site can link here.
 */
import type { ChallengePreview, ScorecardDefinition } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useMutation, useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'

import { apiErrorMessage, joinChallengeByUrl, previewChallenge } from '../../state/api'
import { auth } from '../../state/auth'
import { exerciseKeysOf, sourceUnit, testReads } from '../Fitness/editModel'
import {
  useExerciseNames,
  useMetricCatalogEntries,
  useMetricName,
  useScorecard,
  useSetScorecard,
} from '../Fitness/queries'
import { cardSize, scoredAreas } from './assessment-card'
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

  const target = confirmedJoinTarget(previewQuery.data?.share_url ?? challengeUrl, window.location.origin)
  const saveScorecard = useSetScorecard()
  const joinMutation = useMutation({
    mutationFn: async (card?: ScorecardDefinition) => {
      await joinChallengeByUrl(challengeUrl)
      if (card) await saveScorecard.mutateAsync(card)
    },
    onSuccess: () => {
      window.location.href = target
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

  const joinError = saveScorecard.isError ? (
    <p class="challenges-empty" role="alert">
      You have joined, but the scorecard could not be saved: {errorText(saveScorecard.error, 'try again.')}{' '}
      <a href={target}>Go to the challenge</a>
    </p>
  ) : joinMutation.isError ? (
    <p class="challenges-empty">
      {errorText(joinMutation.error, 'Failed to join.')}{' '}
      {safeChallengeUrl && <a href={safeChallengeUrl}>Open the challenge</a>}
    </p>
  ) : null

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
      onJoin={joinMutation.mutate}
      safeChallengeUrl={safeChallengeUrl}
    />
  )
}

/** Joining an assessment challenge, and taking its scorecard along for someone who has none. */
function UseScorecardButton({
  card,
  disabled,
  onJoin,
}: {
  card: ScorecardDefinition
  disabled: boolean
  onJoin: (card: ScorecardDefinition) => void
}) {
  const { data } = useScorecard()
  if (data?.scorecard !== null) return null
  return (
    <button class="btn-secondary" disabled={disabled} onClick={() => onJoin(card)}>
      Join and use this as my scorecard
    </button>
  )
}

/** The names are the host's, so each test is shown with all that its points can give away. */
const CardTests = ({ card }: { card: ScorecardDefinition }) => {
  const names = { exerciseNames: useExerciseNames(exerciseKeysOf(card)), metricName: useMetricName() }
  const entries = useMetricCatalogEntries()
  return (
    <section class="challenge-card-tests">
      <h2>{cardSize(card)}</h2>
      <ul>
        {scoredAreas(card.areas).map((area) => (
          <li key={area.id}>
            <strong>{area.name}</strong>
            <ul>
              {area.rows.map((row) => (
                <li key={row.id}>
                  {row.name}{' '}
                  <span class="challenge-card-test-reads">
                    reads {testReads(row, { ...names, unit: sourceUnit(row.source, entries) })}
                  </span>
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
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
  onJoin: (card?: ScorecardDefinition) => void
  safeChallengeUrl: string | null
}) {
  const hostUrl = hostProfileUrl(challenge.share_url)
  const note = sharingNote(challenge.spec)
  const card = challenge.spec.scorecard
  return (
    <div class="page challenges-page challenge-join-confirm">
      <h1>{challenge.name}</h1>
      <p>Hosted by {hostUrl ? <a href={hostUrl}>{challenge.host_handle}</a> : challenge.host_handle}</p>
      <p class="challenge-view-meta">
        {describeSpecWithUnit(challenge.spec)} ·{' '}
        {formatChallengeWindow(challenge.start_ts, challenge.end_ts, challenge.timezone)}
      </p>
      {card && <CardTests card={card} />}
      {note && <p class="challenge-sharing-note">{note}</p>}
      <div class="challenge-view-actions">
        <button class="btn-primary" disabled={joining} onClick={() => onJoin()}>
          {joining ? 'Joining…' : 'Join'}
        </button>
        {card && <UseScorecardButton card={card} disabled={joining} onJoin={onJoin} />}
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
