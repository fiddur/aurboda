import type { Goal } from '@aurboda/api-spec'

import { useLayoutEffect, useRef } from 'preact/hooks'

import { isEmbedded } from '../embed'
import { requestErrorMessage } from '../state/api'
import { CloseIcon } from './CloseIcon'
import { goalsUrl } from './goal-history-range'
import { GoalCurrentValue } from './GoalCurrentValue'
import { withGoal } from './goalEditing'
import { DurationHelp, GoalFormErrors, GoalTargetFields, SavedFields } from './GoalFields'
import { goalDetail, goalLabel } from './goalFormat'
import { useGoalDraft } from './useGoalDraft'
import { useGoalPreview } from './useGoalPreview'
import { useSaveGoals } from './useSaveGoals'
import './AddToDashboardModal.css'
import './DashboardEditor/style.css'
import './SetGoalModal.css'

function NewGoalTarget({ goal: initial, onClose }: { goal: Goal; onClose: () => void }) {
  const draft = useGoalDraft(() => initial)
  const save = useSaveGoals()
  const { error, goal } = draft
  const { onEdit: _onEdit, ...target } = draft.fields
  const preview = useGoalPreview(goal)
  // Kept while a new window is typed, whose value is not there yet.
  const title = useRef<string>()
  if (preview.status === 'ready') title.current = preview.title

  if (save.isSuccess) return <GoalCreated goal={goal} onDone={onClose} />

  return (
    <form
      class="set-goal-form"
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        if (!error && !save.isPending) save.mutate((goals) => withGoal(goals, goal))
      }}
      onKeyDown={draft.onKeyDown}
    >
      <div class="set-goal-content">
        <div>
          <p class="set-goal-label">{title.current ?? goalLabel(goal)}</p>
          <p class="set-goal-detail">{goalDetail(goal)}</p>
        </div>
        <GoalCurrentValue goal={goal} />
        <SavedFields saving={save.isPending}>
          <div class="goal-fields">
            <GoalTargetFields {...target} />
          </div>
        </SavedFields>
        {draft.showWindowHelp && <DurationHelp />}
      </div>
      <div class="modal-footer set-goal-footer">
        <button type="button" class="btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" class="btn-primary" disabled={error !== null || save.isPending}>
          {save.isPending ? 'Creating…' : 'Create goal'}
        </button>
        <GoalFormErrors
          errors={[
            draft.shownError,
            save.error && requestErrorMessage(save.error, 'Failed to create the goal'),
          ]}
        />
      </div>
    </form>
  )
}

function GoalCreated({ goal, onDone }: { goal: Goal; onDone: () => void }) {
  const done = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => done.current?.focus(), [])

  return (
    <>
      <div class="set-goal-content set-goal-created">
        <p class="add-to-dash-success" role="status">
          Goal created
        </p>
        <a href={goalsUrl({ embed: isEmbedded(), history: goal.id, range: '30d' })}>View on Goals →</a>
      </div>
      <div class="modal-footer">
        <button ref={done} type="button" class="btn-primary" onClick={onDone}>
          Done
        </button>
      </div>
    </>
  )
}

/** Asks for the target of a goal whose definition is given, and creates it. */
export function SetGoalModal({ goal, onClose }: { goal: Goal; onClose: () => void }) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const pressedBackdrop = useRef(false)
  const close = () => dialogRef.current?.close()

  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (!dialog || dialog.open) return
    dialog.showModal()
    dialog.querySelector('input')?.focus()
  }, [])

  return (
    <dialog
      ref={dialogRef}
      class="set-goal-dialog"
      aria-label="Set a goal"
      onClose={onClose}
      onMouseDown={(e) => (pressedBackdrop.current = e.target === e.currentTarget)}
      onClick={(e) => {
        // A press that starts inside and ends outside also clicks the dialog itself.
        if (e.target === e.currentTarget && pressedBackdrop.current) close()
      }}
    >
      <div class="dashboard-editor-modal">
        <div class="modal-header">
          <h3>Set a goal</h3>
          <button type="button" class="close-btn" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        </div>
        <NewGoalTarget goal={goal} onClose={close} />
      </div>
    </dialog>
  )
}
