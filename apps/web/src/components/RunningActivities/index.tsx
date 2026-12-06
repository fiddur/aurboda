import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'

import type { Activity, ActivityTypeDefinition } from '../../state/api'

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
import { useNow } from '../useNow'
import { DiscardButton } from './DiscardButton'
import { invalidateRunningViews } from './queries'
import { elapsedLabel, RUNNING_QUERY_KEY, runningAction, sinceLabel } from './runningModel'
import './style.css'

type Pending = { id: string; kind: 'discard' | 'stop' } | undefined

const RunningRow = ({
  activity,
  def,
  now,
  pending,
  onStop,
  onDiscard,
}: {
  activity: Activity
  def: ActivityTypeDefinition | undefined
  now: number
  pending: Pending
  onStop: () => void
  onDiscard: () => void
}) => {
  const id = activity.id ?? ''
  const action = runningAction(activity)
  const busy = pending !== undefined
  const discarding = pending?.id === id && pending.kind === 'discard'
  return (
    <li>
      <span class="running-activity-icon" aria-hidden="true">
        {def?.icon && <IconPreview icon={def.icon} size={20} />}
      </span>
      <span class="running-activity-main">
        <a href={detailUrl(id)}>
          <strong>{def?.display_name ?? toDisplayName(activity.activity_type)}</strong>
          {activity.title && <span class="running-activity-title"> · {activity.title}</span>}
        </a>
        <span class="running-activity-since">{sinceLabel(activity.start_time, new Date(now))}</span>
      </span>
      <span class="running-activity-elapsed">{elapsedLabel(activity.start_time, now)}</span>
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
              discarding={discarding}
              disabled={busy}
            />
          </>
        )}
      </span>
    </li>
  )
}

/** The activities running now, with a ticking time and Stop and Discard; nothing when none runs. */
export function RunningActivities() {
  const queryClient = useQueryClient()
  const loggedIn = Boolean(auth.value.token)
  const running = useQuery({
    enabled: loggedIn,
    queryFn: fetchRunningActivities,
    queryKey: [...RUNNING_QUERY_KEY],
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const activities = running.data ?? []
  const { data: typeDefs = [] } = useQuery({
    enabled: activities.length > 0,
    queryFn: fetchActivityTypeDefinitions,
    queryKey: ['activityTypeDefinitions'],
    staleTime: 30 * 60 * 1000,
  })
  const now = useNow(1000, activities.length > 0)

  const mutation = useMutation<unknown, Error, NonNullable<Pending>>({
    mutationFn: ({ id, kind }) => (kind === 'stop' ? stopActivity(id) : softDeleteActivity(id)),
    onSettled: () => invalidateRunningViews(queryClient),
  })
  const pending: Pending = mutation.isPending ? mutation.variables : undefined

  if (activities.length === 0) return null
  return (
    <section class="running-activities" aria-labelledby="running-activities-title">
      <h2 id="running-activities-title">Running</h2>
      {mutation.isError && (
        <p class="running-activities-error">
          {apiErrorMessage(mutation.error, 'Could not update the timer')}
        </p>
      )}
      <ul class="running-activities-list">
        {activities.map((activity) => (
          <RunningRow
            key={activity.id}
            activity={activity}
            def={typeDefs.find((d) => d.name === activity.activity_type)}
            now={now}
            pending={pending}
            onStop={() => activity.id && mutation.mutate({ id: activity.id, kind: 'stop' })}
            onDiscard={() => activity.id && mutation.mutate({ id: activity.id, kind: 'discard' })}
          />
        ))}
      </ul>
    </section>
  )
}
