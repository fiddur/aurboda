import type { ChallengeTimeStatus } from '@aurboda/api-spec'

import { canonicalChallengeUrl } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { useEffect, useMemo } from 'preact/hooks'

import { listChallenges, listMyChallengeParticipations } from '../../state/api'
import { type ChallengeCardPick, challengeCardPicks, defaultChallengeUrl } from '../widgets/challengeCard'
import { type ConfigValues, withConfigValue } from './configValues'
import './ChallengeCardConfigForm.css'

type SetConfigValues = (update: (prev: ConfigValues) => ConfigValues) => void

const STALE_TIME = 60 * 1000

const groups: { label: string; status: ChallengeTimeStatus }[] = [
  { label: 'Ongoing', status: 'ongoing' },
  { label: 'Upcoming', status: 'upcoming' },
  { label: 'Ended', status: 'ended' },
]

function PickGroup({ label, picks }: { label: string; picks: ChallengeCardPick[] }) {
  if (picks.length === 0) return null
  return (
    <optgroup label={label}>
      {picks.map((pick) => (
        <option key={pick.url} value={pick.url}>
          {pick.name} — {pick.detail}
        </option>
      ))}
    </optgroup>
  )
}

function ChallengeSelect({
  picks,
  stored,
  title,
  onChange,
}: {
  picks: ChallengeCardPick[]
  stored: string
  title: string | undefined
  onChange: (url: string) => void
}) {
  const storedCanonical = stored ? (canonicalChallengeUrl(stored) ?? stored) : ''
  const leftover = stored !== '' && !picks.some((pick) => pick.url === storedCanonical)
  if (picks.length === 0 && !leftover) {
    return (
      <p class="challenge-card-form-hint">
        You’re not in any challenge yet. <a href="/challenges">Your challenges</a>
      </p>
    )
  }
  return (
    <select
      value={leftover ? stored : storedCanonical}
      onChange={(e) => onChange((e.target as HTMLSelectElement).value)}
    >
      {!stored && (
        <option value="" disabled>
          Pick a challenge
        </option>
      )}
      {leftover && <option value={stored}>{title ?? stored} (no longer in this challenge)</option>}
      {groups.map((group) => (
        <PickGroup
          key={group.status}
          label={group.label}
          picks={picks.filter((pick) => pick.status === group.status)}
        />
      ))}
    </select>
  )
}

function ChallengeField({
  configValues,
  setConfigValues,
  isNew,
}: {
  configValues: ConfigValues
  setConfigValues: SetConfigValues
  isNew: boolean
}) {
  const hosted = useQuery({ queryFn: listChallenges, queryKey: ['challenges'], staleTime: STALE_TIME })
  const joined = useQuery({
    queryFn: listMyChallengeParticipations,
    queryKey: ['challengeParticipations'],
    staleTime: STALE_TIME,
  })
  const picks = useMemo(
    () => (hosted.data && joined.data ? challengeCardPicks(hosted.data, joined.data, new Date()) : null),
    [hosted.data, joined.data],
  )
  const stored = typeof configValues.challenge_url === 'string' ? configValues.challenge_url : ''

  useEffect(() => {
    if (!isNew || stored || !picks) return
    const url = defaultChallengeUrl(picks)
    if (url) setConfigValues((prev) => withConfigValue(prev, 'challenge_url', url))
  }, [isNew, stored, picks, setConfigValues])

  if (hosted.isError || joined.isError) {
    return <p class="challenge-card-form-hint">Couldn’t load your challenges.</p>
  }
  if (!picks) return <p class="challenge-card-form-hint">Loading your challenges…</p>
  return (
    <ChallengeSelect
      picks={picks}
      stored={stored}
      title={configValues.title as string | undefined}
      onChange={(url) => setConfigValues((prev) => withConfigValue(prev, 'challenge_url', url))}
    />
  )
}

export function ChallengeCardConfigForm({
  configValues,
  setConfigValues,
  sharedBoard,
  isNew,
}: {
  configValues: ConfigValues
  setConfigValues: SetConfigValues
  sharedBoard: boolean
  isNew: boolean
}) {
  return (
    <div class="config-form">
      <div class="form-group">
        <label>Challenge</label>
        <ChallengeField configValues={configValues} setConfigValues={setConfigValues} isNew={isNew} />
      </div>
      <div class="form-group">
        <label>Title</label>
        <input
          type="text"
          value={(configValues.title as string | undefined) ?? ''}
          onChange={(e) => {
            const value = (e.target as HTMLInputElement).value
            setConfigValues((prev) => withConfigValue(prev, 'title', value.trim() ? value : undefined))
          }}
          placeholder="The challenge's name"
        />
      </div>
      {sharedBoard && (
        <p class="challenge-card-form-hint">
          Only you see this card: it shows other members’ standings, so visitors never do.
        </p>
      )}
    </div>
  )
}
