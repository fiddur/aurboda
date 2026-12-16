import type { Timer } from '@aurboda/api-spec'

import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { type TimerDraft, timerFromDraft } from '../../pages/ActivityTypeMeta/timerEditor'
import { apiErrorMessage, clearExerciseTimer, saveExerciseTimer } from '../../state/api'
import { TimerEditor } from '../TimerPlayer/TimerEditor'
import { holdTimerDraft } from './holdModel'
import { invalidateExerciseTimers } from './queries'
import './style.scss'

/** Edits the sounds of an exercise's hold timer; "Use my default" clears its own. */
export const HoldSoundsEditor = ({
  exercise,
  own,
  timer,
  onClose,
}: {
  exercise: string
  own: Timer | undefined
  timer: Timer
  onClose: () => void
}) => {
  const queryClient = useQueryClient()
  const [error, setError] = useState('')
  const save = useMutation<unknown, Error, TimerDraft>({
    mutationFn: async (draft) => {
      const checked = timerFromDraft(draft)
      if ('error' in checked) throw new Error(checked.error)
      return saveExerciseTimer(exercise, checked.timer)
    },
    onError: (err) => setError(apiErrorMessage(err, 'Could not save the timer')),
    onSuccess: async () => {
      await invalidateExerciseTimers(queryClient)
      onClose()
    },
  })
  const useDefault = useMutation<unknown, Error, void>({
    mutationFn: () => clearExerciseTimer(exercise),
    onError: (err) => setError(apiErrorMessage(err, 'Could not clear the timer')),
    onSuccess: async () => {
      await invalidateExerciseTimers(queryClient)
      onClose()
    },
  })
  return (
    <div class="hold-sounds-editor">
      <p class="timer-editor-hint">
        {own
          ? `The sounds of ${exercise}.`
          : `${exercise} uses your default hold timer; saving gives it its own.`}{' '}
        The goal comes from the set.
      </p>
      <TimerEditor
        initial={holdTimerDraft(timer, own !== undefined)}
        saving={save.isPending}
        error={error}
        withLength={false}
        onSave={(draft) => save.mutate(draft)}
        onCancel={onClose}
      >
        {own && (
          <button
            type="button"
            class="btn-secondary"
            disabled={useDefault.isPending}
            onClick={() => useDefault.mutate()}
          >
            {useDefault.isPending ? 'Clearing…' : 'Use my default'}
          </button>
        )}
      </TimerEditor>
    </div>
  )
}
