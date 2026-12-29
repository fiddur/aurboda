import type { Goal } from '@aurboda/api-spec'

import { useState } from 'preact/hooks'

import { requestErrorMessage } from '../state/api'
import {
  type GoalField,
  keepEdits,
  orderGoals,
  replaceGoal,
  sameGoal,
  validateGoal,
  withFieldValue,
} from './goalEditing'
import { DurationHelp, GoalFields } from './GoalFields'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'
import { SettingsSection } from './SettingsSection'
import { useSaveGoals } from './useSaveGoals'
import './GoalsSettings.css'

export function GoalsSettings({ goals }: { goals: Goal[] }) {
  const save = useSaveGoals()
  const [showDurationHelp, setShowDurationHelp] = useState(false)
  const [draggedId, setDraggedId] = useState<string | null>(null)
  const [dragOverId, setDragOverId] = useState<string | null>(null)
  const [typingIn, setTypingIn] = useState<string | null>(null)
  const [localGoals, setLocalGoals] = useState(goals)

  const [prevGoals, setPrevGoals] = useState(goals)
  if (goals !== prevGoals) {
    setPrevGoals(goals)
    setLocalGoals((local) => keepEdits(local, prevGoals, goals, typingIn))
  }

  const saveStatus = ((): SaveStatus => {
    if (save.isPending) return { status: 'saving' }
    return save.isSuccess ? { status: 'saved', time: new Date(save.submittedAt) } : { status: 'idle' }
  })()

  const saveIfChanged = (goal: Goal) => {
    if (validateGoal(goal) !== null) return
    const saved = goals.find((g) => g.id === goal.id)
    if (!save.isPending && saved && sameGoal(goal, saved)) return
    save.mutate((current) => replaceGoal(current, goal))
  }

  const handleFieldChange = (goalId: string, field: GoalField, value: string) => {
    setTypingIn(goalId)
    setLocalGoals((local) => local.map((g) => (g.id === goalId ? withFieldValue(g, field, value) : g)))
  }

  const handleLeave = (goal: Goal) => {
    setTypingIn(null)
    saveIfChanged(goal)
  }

  const handleEdit = (goal: Goal, edit: (goal: Goal) => Goal) => {
    const edited = edit(goal)
    setLocalGoals((local) => replaceGoal(local, edited))
    saveIfChanged(edited)
  }

  const handleDeleteGoal = (goalId: string) => {
    setLocalGoals((local) => local.filter((g) => g.id !== goalId))
    save.mutate((current) => current.filter((g) => g.id !== goalId))
  }

  const reorderGoals = (fromIndex: number, toIndex: number) => {
    const moved = localGoals.toSpliced(fromIndex, 1).toSpliced(toIndex, 0, localGoals[fromIndex])
    const ids = moved.map((g) => g.id)
    setLocalGoals(moved)
    save.mutate((current) => orderGoals(current, ids))
  }

  const handleDragStart = (e: DragEvent, goalId: string) => {
    setDraggedId(goalId)
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = 'move'
      e.dataTransfer.setData('text/plain', goalId)
    }
  }

  const handleDragOver = (e: DragEvent, goalId: string) => {
    e.preventDefault()
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'move'
    }
    if (draggedId && goalId !== draggedId) {
      setDragOverId(goalId)
    }
  }

  const handleDragLeave = () => {
    setDragOverId(null)
  }

  const handleDrop = (e: DragEvent, targetId: string) => {
    e.preventDefault()
    setDragOverId(null)

    if (!draggedId || draggedId === targetId) {
      setDraggedId(null)
      return
    }

    const fromIndex = localGoals.findIndex((g) => g.id === draggedId)
    const toIndex = localGoals.findIndex((g) => g.id === targetId)

    if (fromIndex !== -1 && toIndex !== -1) {
      reorderGoals(fromIndex, toIndex)
    }

    setDraggedId(null)
  }

  const handleDragEnd = () => {
    setDraggedId(null)
    setDragOverId(null)
  }

  return (
    <SettingsSection
      title="Edit goals"
      class="goals-section"
      description="Changes are saved automatically when valid. Drag goals to reorder them, here and in the widget."
    >
      <SaveStatusIndicator state={saveStatus} />
      {save.isError && (
        <p class="save-status error">Error: {requestErrorMessage(save.error, 'Failed to save')}</p>
      )}

      <div class="goals-list">
        {localGoals.map((goal) => {
          const validationError = validateGoal(goal)
          const isInvalid = validationError !== null

          return (
            <div
              class={`goal-row ${isInvalid ? 'invalid' : ''} ${draggedId === goal.id ? 'dragging' : ''} ${dragOverId === goal.id ? 'drag-over' : ''}`}
              key={goal.id}
              draggable
              onDragStart={(e) => handleDragStart(e, goal.id)}
              onDragOver={(e) => handleDragOver(e, goal.id)}
              onDragLeave={handleDragLeave}
              onDrop={(e) => handleDrop(e, goal.id)}
              onDragEnd={handleDragEnd}
            >
              <div class="drag-handle" title="Drag to reorder">
                ⋮⋮
              </div>

              <GoalFields
                goal={goal}
                showErrors
                onInput={(field, value) => handleFieldChange(goal.id, field, value)}
                onBlur={() => handleLeave(goal)}
                onEdit={(edit) => handleEdit(goal, edit)}
                onToggleWindowHelp={() => setShowDurationHelp((shown) => !shown)}
              />

              <button
                type="button"
                class="delete-goal-button"
                onClick={() => handleDeleteGoal(goal.id)}
                aria-label="Delete goal"
              >
                ×
              </button>

              {isInvalid && <div class="validation-error">{validationError}</div>}
            </div>
          )
        })}
      </div>

      {showDurationHelp && <DurationHelp />}
    </SettingsSection>
  )
}
