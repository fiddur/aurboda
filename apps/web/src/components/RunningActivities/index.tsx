import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef } from 'preact/hooks'

import type { Activity, ActivityTypeDefinition } from '../../state/api'
import type { TimerRun } from '../TimerPlayer/timerRun'

import { detailUrl } from '../../pages/Strength/constants'
import {
  apiErrorMessage,
  fetchActivityTypeDefinitions,
  fetchRunningActivities,
  softDeleteActivity,
  stopActivity,
} from '../../state/api'
import { auth } from '../../state/auth'
import { toDisplayName } from '../../utils/displayName'
import { IconPreview } from '../IconPreview'
import { timerRunner } from '../TimerPlayer/runner'
import { activityTimerProgress, resumableTimer, timerProgress } from '../TimerPlayer/timerLabels'
import { ResumeSoundsLink, TimerProgressBar } from '../TimerPlayer/TimerPlayer'
import { useNow } from '../useNow'
import { DiscardButton } from './DiscardButton'
import { invalidateRunningViews } from './queries'
import { elapsedLabel, RUNNING_QUERY_KEY, runningAction, runListState, sinceLabel } from './runningModel'
import './style.css'

type Pending = { id: string; kind: 'discard' | 'stop' } | undefined

const RowActions = ({
  activity,
  now,
  pending,
  onStop,
  onDiscard,
}: {
  activity: Activity
  now: number
  pending: Pending
  onStop: () => void
  onDiscard: () => void
}) => {
  const id = activity.id ?? ''
  const action = runningAction(activity)
  const busy = pending !== undefined
  return (
    <span class="running-activity-actions">
      {action.kind === 'continue' ? (
        <a class="btn-primary" href={action.href}>
          Continue
        </a>
      ) : (
        <>
          <button type="button" class="btn-primary" onClick={onStop} disabled={busy}>
            {pending?.id === id && pending.kind === 'stop' ? 'Stopping…' : 'Stop'}
          </button>
          <DiscardButton
            start={activity.start_time}
            now={now}
            onDiscard={onDiscard}
            discarding={pending?.id === id && pending.kind === 'discard'}
            disabled={busy}
          />
        </>
      )}
    </span>
  )
}

const RunningRow = ({
  activity,
  def,
  now,
  pending,
  playing,
  onStop,
  onDiscard,
}: {
  activity: Activity
  def: ActivityTypeDefinition | undefined
  now: number
  pending: Pending
  playing: TimerRun | null
  onStop: () => void
  onDiscard: () => void
}) => {
  const defs = def ? [def] : []
  const progress = activityTimerProgress(activity, defs, now)
  const paused = playing === null ? resumableTimer(activity, defs, undefined) : undefined
  return (
    <li>
      <span class="running-activity-icon" aria-hidden="true">
        {def?.icon && <IconPreview icon={def.icon} size={20} />}
      </span>
      <span class="running-activity-main">
        <a href={detailUrl(activity.id ?? '')}>
          <strong>{def?.display_name ?? toDisplayName(activity.activity_type)}</strong>
          {activity.title && <span class="running-activity-title"> · {activity.title}</span>}
        </a>
        <span class="running-activity-since">
          {progress?.next ?? sinceLabel(activity.start_time, new Date(now))}
          <ResumeSoundsLink activity={activity} timer={paused} linkClass="running-activity-link" />
        </span>
      </span>
      <span class="running-activity-elapsed">{progress?.text ?? elapsedLabel(activity.start_time, now)}</span>
      <RowActions activity={activity} now={now} pending={pending} onStop={onStop} onDiscard={onDiscard} />
      {progress && <TimerProgressBar progress={progress} />}
    </li>
  )
}

/** The page's own run before the running list has it: the count-in, or a start still on its way. */
const RunRow = ({
  run,
  def,
  now,
}: {
  run: TimerRun
  def: ActivityTypeDefinition | undefined
  now: number
}) => {
  const progress = timerProgress(run.timer, new Date(run.start_sound_at), now)
  const counting = progress.phase.phase === 'count_in'
  return (
    <li>
      <span class="running-activity-icon" aria-hidden="true">
        {def?.icon && <IconPreview icon={def.icon} size={20} />}
      </span>
      <span class="running-activity-main">
        <strong>{def?.display_name ?? toDisplayName(run.activity_type)}</strong>
        <span class="running-activity-since">
          {counting ? 'Not logged until the start sound' : (run.error ?? 'Starting…')}
        </span>
      </span>
      <span class="running-activity-elapsed">{progress.text}</span>
      <span class="running-activity-actions">
        {counting ? (
          <button type="button" class="btn-secondary" onClick={() => timerRunner.cancel()}>
            Cancel
          </button>
        ) : (
          <button
            type="button"
            class="btn-primary"
            onClick={() => void timerRunner.stop().catch(() => undefined)}
          >
            Stop
          </button>
        )}
      </span>
    </li>
  )
}

/** The activities running now, with a ticking time and Stop and Discard; nothing when none runs. */
export function RunningActivities() {
  const queryClient = useQueryClient()
  const loggedIn = Boolean(auth.value.token)
  const run = timerRunner.run.value
  const running = useQuery({
    enabled: loggedIn,
    queryFn: fetchRunningActivities,
    queryKey: [...RUNNING_QUERY_KEY],
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const activities = running.data ?? []
  const listedIds = activities.map((a) => a.id)
  const seenRun = useRef<string | null>(null)
  if (run && listedIds.includes(run.activity_id)) seenRun.current = run.activity_id
  const runState = runListState(run, listedIds, seenRun.current === run?.activity_id)
  const ownRun = runState === 'own' ? run : null
  const goneId = runState === 'gone' ? run?.activity_id : undefined
  useEffect(() => {
    if (goneId) timerRunner.release(goneId)
  }, [goneId])
  const shown = activities.length > 0 || ownRun !== null
  const { data: typeDefs = [] } = useQuery({
    enabled: shown,
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 30 * 60 * 1000,
  })
  const now = useNow(1000, shown)

  const mutation = useMutation<unknown, Error, NonNullable<Pending>>({
    mutationFn: ({ id, kind }) => (kind === 'stop' ? stopActivity(id) : softDeleteActivity(id)),
    onMutate: ({ id }) => timerRunner.release(id),
    onSettled: () => invalidateRunningViews(queryClient),
  })
  const pending: Pending = mutation.isPending ? mutation.variables : undefined

  if (!shown) return null
  return (
    <section class="running-activities" aria-labelledby="running-activities-title">
      <h2 id="running-activities-title">Running</h2>
      {mutation.isError && (
        <p class="running-activities-error">
          {apiErrorMessage(mutation.error, 'Could not update the timer')}
        </p>
      )}
      <ul class="running-activities-list">
        {ownRun && (
          <RunRow run={ownRun} def={typeDefs.find((d) => d.name === ownRun.activity_type)} now={now} />
        )}
        {activities.map((activity) => (
          <RunningRow
            key={activity.id}
            activity={activity}
            def={typeDefs.find((d) => d.name === activity.activity_type)}
            now={now}
            pending={pending}
            playing={run}
            onStop={() => activity.id && mutation.mutate({ id: activity.id, kind: 'stop' })}
            onDiscard={() => activity.id && mutation.mutate({ id: activity.id, kind: 'discard' })}
          />
        ))}
      </ul>
    </section>
  )
}
