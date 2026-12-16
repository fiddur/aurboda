import { TIMER_MAX_PER_TYPE, type TimerInput, timerSummary } from '@aurboda/api-spec'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { ConfirmButton } from '../../components/ConfirmButton'
import { RUNNING_QUERY_KEY } from '../../components/RunningActivities/runningModel'
import { timerRunner } from '../../components/TimerPlayer/runner'
import { TimerEditor } from '../../components/TimerPlayer/TimerEditor'
import { resumableTimer } from '../../components/TimerPlayer/timerLabels'
import { ActiveTimerPlayer } from '../../components/TimerPlayer/TimerPlayer'
import {
  type ActivityTypeDefinition,
  apiErrorMessage,
  fetchRunningActivities,
  updateActivityTypeDefinition,
} from '../../state/api'
import {
  canAddTimer,
  draftFromTimer,
  newTimerDraft,
  type TimerDraft,
  timerFromDraft,
  timersWith,
  timersWithout,
} from './timerEditor'

type Editing = { draft: TimerDraft; key: string } | undefined

/** The type's timers with sounds: start one, add, edit or delete them, and the live player while one runs. */
export function TimersSection({ name, typeDef }: { name: string; typeDef: ActivityTypeDefinition }) {
  const queryClient = useQueryClient()
  const timers = typeDef.timers ?? []
  const [editing, setEditing] = useState<Editing>()
  const [error, setError] = useState('')
  const run = timerRunner.run.value
  const { data: running = [] } = useQuery({
    queryFn: fetchRunningActivities,
    queryKey: [...RUNNING_QUERY_KEY],
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const paused = running
    .filter((a) => a.activity_type === name)
    .flatMap((a) => {
      const timer = resumableTimer(a, [typeDef], run?.activity_id)
      return timer && a.id ? [{ id: a.id, start: a.start_time, timer }] : []
    })[0]

  const save = useMutation<unknown, Error, TimerInput[]>({
    mutationFn: (next) => updateActivityTypeDefinition(name, { timers: next }),
    onError: (err) => setError(apiErrorMessage(err, 'Could not save the timers')),
    onSuccess: () => {
      setEditing(undefined)
      setError('')
      void queryClient.invalidateQueries({ queryKey: ['activityTypeDefinitions'] })
    },
  })

  const saveDraft = (draft: TimerDraft) => {
    const checked = timerFromDraft(draft)
    if ('timer' in checked) save.mutate(timersWith(timers, checked.timer))
  }

  return (
    <section class="activity-type-meta-section timers-section">
      <h2>Timers</h2>
      {run?.activity_type === name && <ActiveTimerPlayer label={run.timer.name ?? timerSummary(run.timer)} />}
      {!run && paused && (
        <p class="timers-paused">
          A timer of this type is running with its sounds paused.{' '}
          <button
            type="button"
            class="btn-secondary"
            onClick={() =>
              timerRunner.resume({
                activity_id: paused.id,
                activity_type: name,
                start_time: paused.start,
                timer: paused.timer,
              })
            }
          >
            Resume sounds
          </button>
        </p>
      )}
      {timers.length === 0 && !editing && (
        <p class="activity-type-meta-merge-desc">
          A timer plays a count-in, a start sound, interval bells and an end sound, and logs the activity from
          the start sound. Add one to start it here, from the Add page or from the Activity timers card.
        </p>
      )}
      {timers.length > 0 && (
        <ul class="timers-list">
          {timers.map((timer) => (
            <li key={timer.id}>
              <span class="timers-list-label">{timerSummary(timer)}</span>
              <span class="timers-list-actions">
                <button
                  type="button"
                  class="btn-primary"
                  disabled={run !== null}
                  onClick={() => timerRunner.start({ activity_type: name, timer })}
                >
                  Start
                </button>
                <button
                  type="button"
                  class="btn-secondary"
                  onClick={() => setEditing({ draft: draftFromTimer(timer), key: timer.id })}
                >
                  Edit
                </button>
                <ConfirmButton
                  label="Delete"
                  confirmMessage={`Delete the timer "${timerSummary(timer)}"?`}
                  onConfirm={() => save.mutate(timersWithout(timers, timer.id))}
                  isPending={save.isPending && editing === undefined}
                  pendingLabel="Deleting…"
                  buttonClass="btn-secondary"
                  disabled={save.isPending}
                />
              </span>
            </li>
          ))}
        </ul>
      )}
      {editing ? (
        <TimerEditor
          key={editing.key}
          initial={editing.draft}
          saving={save.isPending}
          error={error}
          onSave={saveDraft}
          onCancel={() => {
            setEditing(undefined)
            setError('')
          }}
        />
      ) : (
        <>
          {error && <p class="error">{error}</p>}
          {canAddTimer(timers) ? (
            <button
              type="button"
              class="btn-secondary"
              onClick={() => setEditing({ draft: newTimerDraft(), key: 'new' })}
            >
              + Add a timer
            </button>
          ) : (
            <p class="activity-type-meta-merge-desc">A type holds at most {TIMER_MAX_PER_TYPE} timers.</p>
          )}
        </>
      )}
    </section>
  )
}
