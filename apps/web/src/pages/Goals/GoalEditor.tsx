import type { Goal } from '@aurboda/api-spec'

import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { ConfirmButton } from '../../components/ConfirmButton'
import { GoalCurrentValue } from '../../components/GoalCurrentValue'
import { replaceSaved, sameGoal } from '../../components/goalEditing'
import { DurationHelp, GoalFields, GoalFormErrors, SavedFields } from '../../components/GoalFields'
import { useGoalDraft } from '../../components/useGoalDraft'
import { useSaveGoals } from '../../components/useSaveGoals'
import { requestErrorMessage } from '../../state/api'

const CHANGED_SINCE =
  'This goal has been changed somewhere else since it was loaded here. Save anyway? That undoes the newer changes. Cancel leaves everything as it is.'

interface GoalEditorProps {
  goal: Goal
  label: string
  onCancel: () => void
  onSaved: () => void
  onDeleted: () => void
  /** How a save or delete ended after the editor was closed: the goal's card may have a new one open. */
  onLateOutcome: (message: string) => void
  onUnsavedChange: (unsaved: boolean) => void
}

export function GoalEditor({
  goal: saved,
  label,
  onCancel,
  onSaved,
  onDeleted,
  onLateOutcome,
  onUnsavedChange,
}: GoalEditorProps) {
  const queryClient = useQueryClient()
  const [original] = useState(saved)
  const draft = useGoalDraft(() => original)
  const save = useSaveGoals()
  const remove = useSaveGoals()
  const [failure, setFailure] = useState<string>()
  const form = useRef<HTMLFormElement>(null)
  const { error, goal } = draft
  const busy = save.isPending || remove.isPending
  const unsaved = !sameGoal(goal, original)

  useLayoutEffect(() => {
    form.current?.querySelector<HTMLElement>('select, input')?.focus()
  }, [])

  useEffect(() => {
    onUnsavedChange(unsaved)
    return () => onUnsavedChange(false)
  }, [unsaved])

  const run = async (change: () => Promise<unknown>, onDone: () => void, lateMessage: string) => {
    setFailure(undefined)
    try {
      await change()
    } catch (cause) {
      const message = requestErrorMessage(cause, 'Failed to save the goal')
      if (form.current) setFailure(message)
      else onLateOutcome(message)
      return
    }
    if (form.current) onDone()
    else onLateOutcome(lateMessage)
  }

  const saveGoal = () =>
    run(
      async () => {
        await save.mutateAsync((goals) =>
          replaceSaved(goals, goal, original, () => window.confirm(CHANGED_SINCE)),
        )
        void queryClient.invalidateQueries({ queryKey: ['goalHistory', goal.id] })
        void queryClient.invalidateQueries({ queryKey: ['goalBest', goal.id] })
        void queryClient.invalidateQueries({ queryKey: ['goalStreaks'] })
      },
      onSaved,
      'Goal saved',
    )

  const deleteGoal = () =>
    run(() => remove.mutateAsync((goals) => goals.filter((g) => g.id !== goal.id)), onDeleted, 'Goal deleted')

  return (
    <form
      ref={form}
      class="goal-editor"
      aria-label={`Edit ${label}`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (!error && !busy) void saveGoal()
      }}
      onKeyDown={(e) => {
        draft.onKeyDown(e)
        if (e.key === 'Escape' && !e.defaultPrevented) onCancel()
      }}
    >
      <SavedFields saving={busy}>
        <div class="goal-fields">
          <GoalFields {...draft.fields} />
        </div>
      </SavedFields>
      {draft.showWindowHelp && <DurationHelp />}
      <GoalCurrentValue goal={goal} />
      <div class="goal-editor-actions">
        <button type="submit" class="btn-primary" disabled={error !== null || busy}>
          {save.isPending ? 'Saving…' : 'Save'}
        </button>
        <button type="button" class="btn-secondary" onClick={onCancel}>
          Cancel
        </button>
        <div class="goal-editor-delete">
          <ConfirmButton
            label="Delete"
            confirmMessage="Delete this goal?"
            onConfirm={() => void deleteGoal()}
            isPending={remove.isPending}
            pendingLabel="Deleting…"
            disabled={busy}
          />
        </div>
      </div>
      <GoalFormErrors errors={[draft.shownError, failure]} />
    </form>
  )
}
