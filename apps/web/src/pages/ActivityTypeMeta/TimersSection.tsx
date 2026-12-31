import { TIMER_MAX_PER_TYPE, type TimerInput, timerSummary } from '@aurboda/api-spec'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'preact/hooks'

import { ConfirmButton } from '../../components/ConfirmButton'
import { TimerEditor } from '../../components/TimerPlayer/TimerEditor'
import { type ActivityTypeDefinition, apiErrorMessage, updateActivityTypeDefinition } from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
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

/** The type's timers with sounds, to add, edit or delete. They are started on the overview. */
export function TimersSection({
  name,
  typeDef,
  onEditingChange,
}: {
  name: string
  typeDef: ActivityTypeDefinition
  onEditingChange: (editing: boolean) => void
}) {
  const queryClient = useQueryClient()
  const timers = typeDef.timers ?? []
  const [editing, setEditing] = useState<Editing>()
  const [error, setError] = useState('')
  const isEditing = editing !== undefined
  useHeldPage(isEditing)
  useEffect(() => onEditingChange(isEditing), [isEditing, onEditingChange])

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
      {timers.length === 0 && !editing && (
        <p class="activity-type-meta-merge-desc">
          A timer plays a count-in, a start sound, interval bells and an end sound, and logs the activity from
          the start sound. Add one to start it from the Overview tab, the Add page or the Activity timers
          card.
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
