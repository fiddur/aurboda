/**
 * Challenges - manage challenges you host and ones you've joined.
 *
 * The list is grouped by time status — Ongoing first and most prominent, then
 * Upcoming, with Ended tucked into a collapsed section — so what needs
 * attention right now is unmissable. Create a competition on a metric or
 * activity type over a date range (public or unlisted), copy its link, delete
 * it; join a challenge by URL (local or on another Aurboda instance). Open
 * challenges hosted by people you follow that you haven't joined are listed
 * for one-click joining. Federation happens server-side.
 */
import {
  type ActivityMeasure,
  type Challenge,
  type ChallengeAggregation,
  type ChallengeBucketSizeChoice,
  type ChallengeParticipation,
  challengeRangeLabel,
  challengeTimePhrase,
  challengeTimeStatus,
  type CreateChallengeBody,
  type DiscoveredChallenge,
  type ShareVisibility,
} from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { ActivityTypePicker } from '../../components/ActivityTypePicker'
import { CreatePanel } from '../../components/CreatePanel'
import { MetricPicker } from '../../components/MetricPicker'
import { ShareChallengeDialog } from '../../components/ShareChallengeDialog'
import { SHARE_VISIBILITY_OPTIONS, VisibilitySelector } from '../../components/VisibilitySelector'
import {
  type ActivityTypeDefinition,
  createChallenge,
  deleteChallenge,
  deleteChallengeBanner,
  discoverChallenges,
  fetchActivityFieldValues,
  fetchActivityTypeDefinitions,
  joinChallengeByUrl,
  leaveChallenge,
  listChallenges,
  listMyChallengeParticipations,
  updateChallenge,
  uploadChallengeBanner,
} from '../../state/api'
import { measurableTypes, measureFilter, measureOptions } from '../../utils/measures'
import {
  type ChallengeItem,
  challengeItemKey,
  discoveredHostLabel,
  groupChallengeItems,
} from './challenge-status'
import {
  browserTz,
  dateToEndIso,
  dateToStartIso,
  defaultWeekRange,
  thisMonthRange,
  thisWeekRange,
} from './date-range'
import { joinedChallengeHref } from './joined-link'
import {
  aggregationOptions,
  buildSpec,
  emptySpecForm,
  type SpecChange,
  type SpecForm,
  specPatch,
} from './spec-form'
import { describeSpec } from './spec-label'
import './style.css'

const selectValue = (e: Event): string => (e.target as HTMLSelectElement).value

/** For an activity type with list items: score a measure of them, optionally for one item value (exercise). */
function MeasureFields({
  form,
  typeDef,
  onChange,
}: {
  form: SpecForm
  typeDef: ActivityTypeDefinition
  onChange: (change: SpecChange) => void
}) {
  const filter = measureFilter(typeDef)
  const filterPath = filter?.path ?? ''
  const { data: fieldValues } = useQuery({
    enabled: Boolean(form.measure && filterPath),
    queryFn: () => fetchActivityFieldValues(form.pattern, filterPath),
    queryKey: ['activity-field-values', form.pattern, filterPath],
    staleTime: 5 * 60 * 1000,
  })
  const valueKnown = !form.filter_value || fieldValues?.values.some((v) => v.value === form.filter_value)

  return (
    <div class="challenge-create-row">
      <label>
        Measure
        <select
          value={form.measure ?? ''}
          onChange={(e) =>
            onChange({
              kind: 'measure',
              measure: (selectValue(e) || undefined) as ActivityMeasure | undefined,
            })
          }
        >
          <option value="">Duration / count</option>
          {measureOptions().map(({ label, value }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {form.measure && filter && (
        <label>
          {filter.label}
          <select
            value={form.filter_value ?? ''}
            onChange={(e) => onChange({ kind: 'filter', path: filter.path, value: selectValue(e) })}
          >
            <option value="">All</option>
            {!valueKnown && <option value={form.filter_value}>{form.filter_value}</option>}
            {fieldValues?.values.map((v) => (
              <option key={v.value} value={v.value}>
                {v.value}
              </option>
            ))}
          </select>
        </label>
      )}
    </div>
  )
}

function CreateChallengeForm({
  onCancel,
  onCreated,
}: {
  onCancel: () => void
  onCreated: (challenge: Challenge) => void
}) {
  const initialRange = defaultWeekRange()
  const [name, setName] = useState('')
  const [form, setForm] = useState<SpecForm>(emptySpecForm)
  const [startDate, setStartDate] = useState(initialRange.start)
  const [endDate, setEndDate] = useState(initialRange.end)
  const [bucketSize, setBucketSize] = useState<ChallengeBucketSizeChoice>('auto')
  const [visibility, setVisibility] = useState<ShareVisibility>('unlisted')
  const [announceWinner, setAnnounceWinner] = useState(true)

  const { data: activityTypes = [] } = useQuery({
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 5 * 60 * 1000,
  })
  const measurableTypeDef =
    form.source_type === 'activity_type' && form.pattern
      ? measurableTypes(activityTypes).find((d) => d.name === form.pattern)
      : undefined

  const change = (c: SpecChange) => setForm((f) => ({ ...f, ...specPatch(f, c) }))

  const createMutation = useMutation({
    mutationFn: (body: CreateChallengeBody) => createChallenge(body),
    onError: () => alert('Failed to create the challenge. Please try again.'),
    onSuccess: (challenge) => {
      setName('')
      setForm((f) => ({ ...f, ...specPatch(f, { kind: 'pattern', pattern: '' }), unit: '' }))
      onCreated(challenge)
    },
  })

  const applyRange = ({ start, end }: { start: string; end: string }) => {
    setStartDate(start)
    setEndDate(end)
  }

  const canSubmit = name.trim() && form.pattern.trim() && form.unit.trim() && !createMutation.isPending

  const handleSubmit = (e: Event) => {
    e.preventDefault()
    if (!canSubmit) return
    createMutation.mutate({
      announce_winner: announceWinner,
      end_ts: dateToEndIso(endDate),
      name: name.trim(),
      spec: buildSpec(form, bucketSize),
      start_ts: dateToStartIso(startDate),
      timezone: browserTz(),
      visibility,
    })
  }

  return (
    <form class="challenge-create" onSubmit={handleSubmit}>
      <h2>New challenge</h2>
      <label>
        Name
        <input type="text" value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} />
      </label>

      <label>
        Measures
        <select
          value={form.source_type}
          onChange={(e) =>
            change({ kind: 'source_type', source_type: selectValue(e) as 'metric' | 'activity_type' })
          }
        >
          <option value="metric">Metric</option>
          <option value="activity_type">Activity type</option>
        </select>
      </label>

      <label>
        {form.source_type === 'metric' ? 'Metric' : 'Activity type'}
        {form.source_type === 'metric' ? (
          <MetricPicker value={form.pattern} onChange={(pattern) => change({ kind: 'pattern', pattern })} />
        ) : (
          <ActivityTypePicker
            value={form.pattern}
            onChange={(pattern) => change({ kind: 'pattern', pattern })}
          />
        )}
      </label>

      {measurableTypeDef && <MeasureFields form={form} typeDef={measurableTypeDef} onChange={change} />}

      <div class="challenge-create-row">
        <label>
          Aggregation
          <select
            value={form.aggregation}
            onChange={(e) => setForm((f) => ({ ...f, aggregation: selectValue(e) as ChallengeAggregation }))}
          >
            {aggregationOptions(form.measure).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Unit
          <input
            type="text"
            value={form.unit}
            placeholder={form.source_type === 'metric' ? 'e.g. steps' : 'e.g. hours'}
            onInput={(e) => setForm((f) => ({ ...f, unit: (e.target as HTMLInputElement).value }))}
          />
        </label>
      </div>

      <div class="challenge-create-row">
        <label>
          From
          <input
            type="date"
            value={startDate}
            onInput={(e) => setStartDate((e.target as HTMLInputElement).value)}
          />
        </label>
        <label>
          To
          <input
            type="date"
            value={endDate}
            onInput={(e) => setEndDate((e.target as HTMLInputElement).value)}
          />
        </label>
      </div>
      <div class="challenge-quick-spans">
        <button type="button" class="btn-secondary" onClick={() => applyRange(thisWeekRange())}>
          This week
        </button>
        <button type="button" class="btn-secondary" onClick={() => applyRange(thisMonthRange())}>
          This month
        </button>
      </div>

      <label>
        Chart detail
        <select
          value={bucketSize}
          onChange={(e) => setBucketSize((e.target as HTMLSelectElement).value as ChallengeBucketSizeChoice)}
        >
          <option value="auto">Auto (adapts to the date range)</option>
          <option value="1d">Daily</option>
          <option value="1w">Weekly</option>
          <option value="1M">Monthly</option>
        </select>
      </label>

      <VisibilitySelector
        name="challenge-visibility"
        options={SHARE_VISIBILITY_OPTIONS}
        value={visibility}
        onChange={setVisibility}
      />

      <label class="challenge-checkbox">
        <input
          type="checkbox"
          checked={announceWinner}
          onChange={(e) => setAnnounceWinner((e.target as HTMLInputElement).checked)}
        />
        <span>
          Announce the winner to my feed when it ends
          <small>Posts the final standings, tagging the winner. You can change this later.</small>
        </span>
      </label>

      <div class="create-panel-actions">
        <button type="submit" class="btn-primary" disabled={!canSubmit}>
          Create challenge
        </button>
        <button type="button" class="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}

const ROLE_LABELS = { hosted: 'Hosted by you', joined: 'Joined', open: 'Open to join' } as const

function RowMain({
  endTs,
  meta,
  name,
  now,
  role,
  startTs,
  timezone,
  url,
}: {
  endTs: string
  meta: string
  name: string
  now: Date
  role: 'hosted' | 'joined' | 'open'
  startTs: string
  timezone: string
  url: string
}) {
  const status = challengeTimeStatus(startTs, endTs, now)
  return (
    <div class="challenge-row-main">
      <div class="challenge-row-title">
        <a class="challenge-row-name" href={url}>
          {name}
        </a>
        <span class={`challenge-row-badge challenge-row-badge-${role}`}>{ROLE_LABELS[role]}</span>
      </div>
      <span class="challenge-row-meta">{meta}</span>
      <span class="challenge-row-dates">
        <span class={`challenge-row-phrase challenge-row-phrase-${status}`}>
          {challengeTimePhrase(startTs, endTs, timezone, now)}
        </span>
        {' · '}
        {challengeRangeLabel(startTs, endTs, timezone)}
      </span>
    </div>
  )
}

function HostedRow({ challenge, now }: { challenge: Challenge; now: Date }) {
  const queryClient = useQueryClient()
  const [copied, setCopied] = useState(false)
  const [sharing, setSharing] = useState(false)
  const del = useMutation({
    mutationFn: () => deleteChallenge(challenge.id),
    onError: () => alert('Failed to delete the challenge.'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['challenges'] }),
  })
  const announce = useMutation({
    mutationFn: (announce_winner: boolean) => updateChallenge(challenge.id, { announce_winner }),
    onError: () => alert('Failed to update the challenge.'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['challenges'] }),
  })
  const uploadBanner = useMutation({
    mutationFn: (file: File) => uploadChallengeBanner(challenge.id, file),
    onError: () => alert('Failed to upload the banner. Use a PNG, JPEG, WebP or GIF image up to 10 MB.'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['challenges'] }),
  })
  const removeBanner = useMutation({
    mutationFn: () => deleteChallengeBanner(challenge.id),
    onError: () => alert('Failed to remove the banner.'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['challenges'] }),
  })
  const canToggleAnnounce = challenge.announcement_pending

  const onBannerChange = (e: Event) => {
    const input = e.target as HTMLInputElement
    const file = input.files?.[0]
    if (file) uploadBanner.mutate(file)
    // Reset so re-picking the same file (e.g. retry after a failure) re-fires onChange.
    input.value = ''
  }

  const copy = async () => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(challenge.share_url)
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      } else window.prompt('Copy this link:', challenge.share_url)
    } catch {
      window.prompt('Copy this link:', challenge.share_url)
    }
  }

  return (
    <li class="challenge-row">
      <RowMain
        endTs={challenge.end_ts}
        meta={`${describeSpec(challenge.spec)} · ${challenge.visibility}`}
        name={challenge.name}
        now={now}
        role="hosted"
        startTs={challenge.start_ts}
        timezone={challenge.timezone}
        url={challenge.share_url}
      />
      <div class="challenge-row-actions">
        {challenge.banner_url && <img class="challenge-row-banner" src={challenge.banner_url} alt="" />}
        <a class="btn-secondary" href={challenge.share_url}>
          View
        </a>
        <button class="btn-secondary" onClick={copy}>
          {copied ? 'Copied!' : 'Copy link'}
        </button>
        <button class="btn-secondary" onClick={() => setSharing(true)}>
          Share to feed
        </button>
        <label class="btn-secondary challenge-row-upload">
          {uploadBanner.isPending ? 'Uploading…' : challenge.banner_url ? 'Replace banner' : 'Set banner'}
          <input
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif"
            onChange={onBannerChange}
            disabled={uploadBanner.isPending}
          />
        </label>
        {challenge.banner_url && (
          <button
            class="btn-secondary"
            disabled={removeBanner.isPending}
            onClick={() => removeBanner.mutate()}
          >
            Remove banner
          </button>
        )}
        <button class="btn-danger" onClick={() => confirm(`Delete "${challenge.name}"?`) && del.mutate()}>
          Delete
        </button>
        {canToggleAnnounce && (
          <label
            class="challenge-row-toggle"
            title="Post the final standings to your feed when the challenge ends"
          >
            <input
              type="checkbox"
              checked={challenge.announce_winner}
              disabled={announce.isPending}
              onChange={(e) => announce.mutate((e.target as HTMLInputElement).checked)}
            />
            Announce winner
          </label>
        )}
      </div>
      {sharing && (
        <ShareChallengeDialog
          challengeId={challenge.id}
          challengeName={challenge.name}
          challengeUrl={challenge.share_url}
          onClose={() => setSharing(false)}
        />
      )}
    </li>
  )
}

function JoinedRow({ now, participation }: { now: Date; participation: ChallengeParticipation }) {
  const queryClient = useQueryClient()
  const [sharing, setSharing] = useState(false)
  const leave = useMutation({
    mutationFn: () => leaveChallenge(participation.id),
    onError: () => alert('Failed to leave the challenge.'),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['challengeParticipations'] }),
  })
  const href = joinedChallengeHref(participation.challenge_url, participation.id, window.location.origin)

  return (
    <li class="challenge-row">
      <RowMain
        endTs={participation.end_ts}
        meta={participation.host_identity}
        name={participation.name}
        now={now}
        role="joined"
        startTs={participation.start_ts}
        timezone={participation.timezone}
        url={href}
      />
      <div class="challenge-row-actions">
        <a class="btn-secondary" href={href}>
          View
        </a>
        <button class="btn-secondary" onClick={() => setSharing(true)}>
          Share to feed
        </button>
        <button
          class="btn-danger"
          onClick={() => confirm(`Leave "${participation.name}"?`) && leave.mutate()}
        >
          Leave
        </button>
      </div>
      {sharing && (
        <ShareChallengeDialog
          participationId={participation.id}
          challengeName={participation.name}
          challengeUrl={participation.challenge_url}
          onClose={() => setSharing(false)}
        />
      )}
    </li>
  )
}

function DiscoveredRow({
  challenge,
  joining,
  now,
  onJoin,
}: {
  challenge: DiscoveredChallenge
  joining: boolean
  now: Date
  onJoin: (url: string) => void
}) {
  return (
    <li class="challenge-row">
      <RowMain
        endTs={challenge.end_ts}
        meta={`${discoveredHostLabel(challenge)} · ${describeSpec(challenge.spec)}`}
        name={challenge.name}
        now={now}
        role="open"
        startTs={challenge.start_ts}
        timezone={challenge.timezone}
        url={challenge.share_url}
      />
      <div class="challenge-row-actions">
        <a class="btn-secondary" href={challenge.share_url}>
          View
        </a>
        <button class="btn-primary" disabled={joining} onClick={() => onJoin(challenge.share_url)}>
          Join
        </button>
      </div>
    </li>
  )
}

/**
 * Open challenges hosted by people the user follows (on any Aurboda instance)
 * that they haven't joined. Hidden while empty; a note says when some followed
 * instance couldn't be asked, so an empty list isn't mistaken for "nothing on".
 */
function DiscoverSection({
  joining,
  now,
  onJoin,
}: {
  joining: boolean
  now: Date
  onJoin: (url: string) => void
}) {
  const query = useQuery({ queryFn: discoverChallenges, queryKey: ['challengeDiscover'], staleTime: 300_000 })
  const challenges = query.data?.challenges ?? []
  const unreachable = query.data?.peers_unreachable ?? 0
  if (challenges.length === 0 && unreachable === 0) return null
  return (
    <section class="challenge-group challenge-group-discover">
      <h2>From people you follow</h2>
      {challenges.length > 0 && (
        <ul class="challenge-list">
          {challenges.map((c) => (
            <DiscoveredRow key={c.share_url} challenge={c} joining={joining} now={now} onJoin={onJoin} />
          ))}
        </ul>
      )}
      {unreachable > 0 && (
        <p class="challenge-discover-note">
          {unreachable === 1
            ? "One instance you follow people on couldn't be reached — its challenges may be missing."
            : `${unreachable} instances you follow people on couldn't be reached — their challenges may be missing.`}
        </p>
      )}
    </section>
  )
}

function ChallengeRows({ items, now }: { items: ChallengeItem[]; now: Date }) {
  return (
    <ul class="challenge-list">
      {items.map((item) =>
        item.kind === 'hosted' ? (
          <HostedRow key={challengeItemKey(item)} challenge={item.challenge} now={now} />
        ) : (
          <JoinedRow key={challengeItemKey(item)} now={now} participation={item.participation} />
        ),
      )}
    </ul>
  )
}

export function Challenges() {
  const queryClient = useQueryClient()
  const [joinUrl, setJoinUrl] = useState('')
  const [creating, setCreating] = useState(false)
  const [createdName, setCreatedName] = useState<string>()

  const changeOpen = (open: boolean) => {
    if (open) setCreatedName(undefined)
    setCreating(open)
  }

  const handleCreated = ({ name }: Challenge) => {
    setCreating(false)
    setCreatedName(name)
    void queryClient.invalidateQueries({ queryKey: ['challenges'] })
  }

  const hostedQuery = useQuery({ queryFn: listChallenges, queryKey: ['challenges'], staleTime: 60_000 })
  const joinedQuery = useQuery({
    queryFn: listMyChallengeParticipations,
    queryKey: ['challengeParticipations'],
    staleTime: 60_000,
  })

  const joinMutation = useMutation({
    mutationFn: (url: string) => joinChallengeByUrl(url),
    onError: (e) => alert(e instanceof Error ? e.message : 'Failed to join the challenge.'),
    onSuccess: () => {
      setJoinUrl('')
      queryClient.invalidateQueries({ queryKey: ['challengeParticipations'] })
      queryClient.invalidateQueries({ queryKey: ['challengeDiscover'] })
    },
  })

  const hosted = hostedQuery.data ?? []
  const joined = joinedQuery.data ?? []
  const loading = hostedQuery.isLoading || joinedQuery.isLoading
  const now = new Date()
  const groups = groupChallengeItems(hosted, joined, now)

  return (
    <div class="page challenges-page">
      <CreatePanel
        title="Challenges"
        action="New challenge"
        open={creating}
        onOpenChange={changeOpen}
        status={createdName && `Created ${createdName}`}
      >
        <CreateChallengeForm onCancel={() => changeOpen(false)} onCreated={handleCreated} />
      </CreatePanel>

      <p class="challenges-intro">
        Compete with others on a metric or activity type over a date range — including people on other Aurboda
        instances. Public challenges are listed on your profile; unlisted ones are reachable only by their
        link.
      </p>

      <div class="challenges-join">
        <input
          type="text"
          value={joinUrl}
          placeholder="Paste a challenge URL to join…"
          onInput={(e) => setJoinUrl((e.target as HTMLInputElement).value)}
        />
        <button
          class="btn-primary"
          disabled={!joinUrl.trim() || joinMutation.isPending}
          onClick={() => joinMutation.mutate(joinUrl.trim())}
        >
          Join
        </button>
      </div>

      <section class="challenge-group challenge-group-ongoing">
        <h2>
          <span class="challenge-ongoing-dot" aria-hidden="true" />
          Ongoing
          {groups.ongoing.length > 0 && <span class="challenge-group-count">{groups.ongoing.length}</span>}
        </h2>
        {groups.ongoing.length > 0 ? (
          <ChallengeRows items={groups.ongoing} now={now} />
        ) : (
          <p class="challenges-empty">
            {loading ? (
              'Loading…'
            ) : (
              <>
                No ongoing challenges. Join one by link above or{' '}
                <button type="button" class="challenges-start" onClick={() => changeOpen(true)}>
                  start a new one
                </button>
                .
              </>
            )}
          </p>
        )}
      </section>

      {groups.upcoming.length > 0 && (
        <section class="challenge-group">
          <h2>Upcoming</h2>
          <ChallengeRows items={groups.upcoming} now={now} />
        </section>
      )}

      <DiscoverSection
        joining={joinMutation.isPending}
        now={now}
        onJoin={(url) => joinMutation.mutate(url)}
      />

      {groups.ended.length > 0 && (
        <details class="challenge-group challenge-group-ended">
          <summary>
            <h2>Ended ({groups.ended.length})</h2>
          </summary>
          <ChallengeRows items={groups.ended} now={now} />
        </details>
      )}
    </div>
  )
}
