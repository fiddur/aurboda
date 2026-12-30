/** The switches for the posts in a challenge's thread when the member improves. */
import type { ChallengeSpec } from '@aurboda/api-spec'

import { canonicalChallengeUrl, challengeTimeStatus, isChangeAggregation } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import {
  apiErrorMessage,
  listChallenges,
  listMyChallengeParticipations,
  updateChallenge,
  updateChallengeParticipation,
} from '../../state/api'

export const UPDATES_LABEL = "Post in the challenge's thread when I improve"
export const UPDATES_HINT = 'The others in the challenge are notified, at most once a day.'

interface TimedChallenge {
  end_ts: string
  spec: Pick<ChallengeSpec, 'aggregation'>
  start_ts: string
}

/** Only an improvement can be posted, and only before the challenge ends. */
export const hasUpdates = ({ end_ts, spec, start_ts }: TimedChallenge): boolean =>
  isChangeAggregation(spec.aggregation) && challengeTimeStatus(start_ts, end_ts, new Date()) !== 'ended'

type UpdatesSwitchProps = { checked: boolean; id: string; kind: 'hosted' | 'joined'; label?: string }

export function UpdatesSwitch({ checked, id, kind, label = UPDATES_LABEL }: UpdatesSwitchProps) {
  const queryClient = useQueryClient()
  const save = useMutation({
    mutationFn: async (announce_updates: boolean) => {
      if (kind === 'hosted') await updateChallenge(id, { announce_updates })
      else await updateChallengeParticipation(id, { announce_updates })
    },
    onSuccess: () =>
      Promise.all(
        [['challenges'], ['challengeParticipations'], ['joinedChallenge', id]].map((queryKey) =>
          queryClient.invalidateQueries({ queryKey }),
        ),
      ),
  })
  return (
    <>
      <label class="challenge-row-toggle" title={UPDATES_HINT}>
        <input
          type="checkbox"
          checked={save.isPending ? save.variables : checked}
          disabled={save.isPending}
          onChange={(e) => save.mutate((e.target as HTMLInputElement).checked)}
        />
        {label}
      </label>
      {save.isError && (
        <span class="challenge-comment-error" role="alert">
          {apiErrorMessage(save.error, 'The choice could not be saved. Try again.')}
        </span>
      )}
    </>
  )
}

function OwnUpdatesSwitch({ challengeUrl, isOwner }: { challengeUrl: string; isOwner: boolean }) {
  const url = canonicalChallengeUrl(challengeUrl)
  const hosted = useQuery({
    enabled: isOwner,
    queryFn: listChallenges,
    queryKey: ['challenges'],
    staleTime: 60_000,
  })
  const joined = useQuery({
    enabled: !isOwner,
    queryFn: listMyChallengeParticipations,
    queryKey: ['challengeParticipations'],
    staleTime: 60_000,
  })
  const own = isOwner
    ? hosted.data?.find(({ share_url }) => canonicalChallengeUrl(share_url) === url)
    : joined.data?.find(({ challenge_url }) => canonicalChallengeUrl(challenge_url) === url)
  return own ? (
    <UpdatesSwitch checked={own.announce_updates} id={own.id} kind={isOwner ? 'hosted' : 'joined'} />
  ) : null
}

/** The switch of the viewer of a challenge's page; nothing for one who takes no part in it. */
export function ViewerUpdatesSwitch({
  challenge,
  isMember,
  isOwner,
}: {
  challenge: TimedChallenge & { share_url: string }
  isMember: boolean
  isOwner: boolean
}) {
  return isMember && hasUpdates(challenge) ? (
    <OwnUpdatesSwitch challengeUrl={challenge.share_url} isOwner={isOwner} />
  ) : null
}
