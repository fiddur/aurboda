import type { Goal } from '@aurboda/api-spec'
import type { RefObject } from 'preact'

import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { type GoalHistoryRange, goalsUrl, parseRange } from '../../components/goal-history-range'
import { type EditedGoal, withEditedGoals } from '../../components/goalEditing'
import { goalLabel } from '../../components/goalFormat'
import { GoalHistoryPanel } from '../../components/GoalHistoryPanel'
import { useGoalStreaks } from '../../components/useGoalStreaks'
import { setLeaveGuard } from '../../leaveGuard'
import { fetchGoalsProgress } from '../../state/api'
import {
  type CardReorder,
  editButtonId,
  GoalCard,
  goalCardId,
  moveButtonId,
  type MoveDirection,
} from './GoalCard'
import { GoalEditor } from './GoalEditor'
import { useGoalOrder } from './useGoalOrder'

type WindowedGoal = Exclude<Goal, { goal_type: 'trend' }>

const isWindowed = (goal: Goal): goal is WindowedGoal => goal.goal_type !== 'trend'

const focusEdit = (goalId: string) => document.getElementById(editButtonId(goalId))?.focus()

/** Whether the focus is on the card, or nowhere, so that moving it takes it from nothing else. */
const hasFocusToGive = (card: HTMLElement): boolean => {
  const active = document.activeElement
  return !active || active === document.body || card.contains(active)
}

/** Asks before the page is left while an editor holds changes that are not saved. */
const useUnsavedGuard = () => {
  const [unsaved, setUnsaved] = useState<string[]>([])
  const some = unsaved.length > 0
  useEffect(() => {
    if (!some) return
    setLeaveGuard({
      allow: (path) => path === '/goals',
      message: 'Your changes to a goal are not saved. Leave anyway?',
      unsaved: () => true,
    })
    return () => setLeaveGuard(undefined)
  }, [some])
  return (goalId: string, isUnsaved: boolean) =>
    setUnsaved((ids) => [...ids.filter((id) => id !== goalId), ...(isUnsaved ? [goalId] : [])])
}

/** Dragging one card onto another gives it that card's place. */
const useGoalDrag = (moveTo: (goalId: string, targetId: string) => void) => {
  const [dragged, setDragged] = useState<string>()
  const [over, setOver] = useState<string>()
  const end = () => {
    setDragged(undefined)
    setOver(undefined)
  }
  return (goalId: string) => ({
    isDragOver: over === goalId,
    isDragged: dragged === goalId,
    onDragEnd: end,
    onDragLeave: () => setOver(undefined),
    onDragOver: (e: DragEvent) => {
      e.preventDefault()
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
      if (dragged && dragged !== goalId) setOver(goalId)
    },
    onDragStart: (e: DragEvent) => {
      setDragged(goalId)
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('text/plain', goalId)
      }
    },
    onDrop: (e: DragEvent) => {
      e.preventDefault()
      if (dragged && dragged !== goalId) moveTo(dragged, goalId)
      end()
    },
  })
}

/** Moving a card in the page takes the focus from its buttons: this gives it back after a press on one. */
const useMoveFocus = () => {
  const pressed = useRef<{ direction: MoveDirection; goalId: string }>()
  useLayoutEffect(() => {
    if (!pressed.current) return
    const { direction, goalId } = pressed.current
    pressed.current = undefined
    const buttons = [direction, direction === 'up' ? 'down' : 'up'] as const
    buttons
      .map((d) => document.getElementById(moveButtonId(goalId, d)) as HTMLButtonElement | null)
      .find((button) => button && !button.disabled)
      ?.focus()
  })
  return (goalId: string, direction: MoveDirection) => {
    pressed.current = { direction, goalId }
  }
}

/** Brings the goal that the page was opened on into view: a link to a new goal leads to the end of the list. */
const useScrollToLinked = (openGoalId: string | undefined, isShown: boolean) => {
  const linked = useRef(openGoalId)
  useEffect(() => {
    if (!isShown || !linked.current) return
    document.getElementById(goalCardId(linked.current))?.scrollIntoView?.({ block: 'start' })
    linked.current = undefined
  }, [isShown])
}

interface GoalCardsProps {
  goals: Goal[]
  reordering: boolean
  newGoalButton: RefObject<HTMLButtonElement>
  onStatus: (status: string) => void
}

export function GoalCards({ goals, reordering, newGoalButton, onStatus }: GoalCardsProps) {
  const { query, route } = useLocation()
  const openGoalId = query.history
  const range = parseRange(query.range)
  const embed = query.embed === '1'

  const changeRange = (r: GoalHistoryRange) => route(goalsUrl({ embed, history: openGoalId, range: r }), true)

  const { data: goalsProgress } = useQuery({
    queryFn: fetchGoalsProgress,
    queryKey: ['goalsProgress'],
    refetchInterval: 60000, // Refresh every minute
  })

  const { data: goalStreaks } = useGoalStreaks({ refetchInterval: 5 * 60_000 })

  const progressMap = new Map(goalsProgress?.map((p) => [p.id, p]) ?? [])
  const completedDays = new Map(goalStreaks?.map((s) => [s.id, s.completed_days]) ?? [])

  const labelOf = (goal: Goal) => goalLabel(goal, progressMap.get(goal.id))

  const [edited, setEdited] = useState<EditedGoal[]>([])
  const reportUnsaved = useUnsavedGuard()
  const { error: orderError, move, moved, ordered } = useGoalOrder(goals, labelOf)
  const dragOf = useGoalDrag((goalId, targetId) => move(goalId, (_, ids) => ids.indexOf(targetId)))
  const keepMoveFocus = useMoveFocus()

  useScrollToLinked(openGoalId, goalsProgress !== undefined)

  const windowedGoals = goals.filter(isWindowed)
  const firstWindow = windowedGoals[0]?.window
  const allSameWindow = firstWindow !== undefined && windowedGoals.every((g) => g.window === firstWindow)

  const closeEditor = (goalId: string) => setEdited((open) => open.filter(({ goal }) => goal.id !== goalId))

  const toggleEditor = (goal: Goal) => {
    onStatus('')
    if (edited.some((e) => e.goal.id === goal.id)) closeEditor(goal.id)
    else setEdited((open) => [...open, { goal, index: ordered.indexOf(goal) }])
  }

  const finishSave = (goalId: string) => {
    const card = document.getElementById(goalCardId(goalId))
    if (card && hasFocusToGive(card)) focusEdit(goalId)
    closeEditor(goalId)
    onStatus('Goal saved')
  }

  const finishDelete = (goalId: string) => {
    const card = document.getElementById(goalCardId(goalId))
    if (card && hasFocusToGive(card)) {
      const neighbour = card.nextElementSibling ?? card.previousElementSibling
      const target = neighbour?.querySelector<HTMLElement>('.goal-edit') ?? newGoalButton.current
      target?.focus()
    }
    closeEditor(goalId)
    onStatus('Goal deleted')
  }

  const reorderOf = (goal: Goal): CardReorder => ({
    ...dragOf(goal.id),
    isFirst: goal.id === ordered[0]?.id,
    isLast: goal.id === ordered.at(-1)?.id,
    onMove: (direction) => {
      keepMoveFocus(goal.id, direction)
      move(goal.id, (index) => (direction === 'up' ? index - 1 : index + 1))
    },
  })

  const shown = withEditedGoals(ordered, edited)
  if (shown.length === 0) {
    return <p class="goals-empty">No goals yet. Set your first one with + New goal.</p>
  }

  return (
    <>
      {orderError && (
        <p class="goals-order-error" role="alert">
          The order was not saved: {orderError}
        </p>
      )}
      <p class="goals-visually-hidden" aria-live="polite">
        {reordering ? moved : ''}
      </p>

      <div class="goals-list">
        {shown.map((goal) => {
          const isHistoryOpen = goal.id === openGoalId
          const edit = edited.find((e) => e.goal.id === goal.id)
          return (
            <GoalCard
              key={goal.id}
              goal={goal}
              progress={progressMap.get(goal.id)}
              completedDays={completedDays.get(goal.id)}
              showWindow={!allSameWindow}
              historyHref={goalsUrl({ embed, history: isHistoryOpen ? undefined : goal.id, range })}
              isHistoryOpen={isHistoryOpen}
              isEditing={edit !== undefined}
              onEdit={() => toggleEditor(goal)}
              reorder={reordering ? reorderOf(goal) : undefined}
              hidden={reordering && !ordered.includes(goal)}
            >
              {edit && (
                <GoalEditor
                  goal={edit.goal}
                  label={labelOf(goal)}
                  onCancel={() => {
                    focusEdit(goal.id)
                    closeEditor(goal.id)
                  }}
                  onSaved={() => finishSave(goal.id)}
                  onDeleted={() => finishDelete(goal.id)}
                  onLateOutcome={onStatus}
                  onUnsavedChange={(unsaved) => reportUnsaved(goal.id, unsaved)}
                />
              )}
              {isHistoryOpen && progressMap.has(goal.id) && (
                <GoalHistoryPanel goal={goal} range={range} onRangeChange={changeRange} />
              )}
            </GoalCard>
          )
        })}
      </div>

      <p class="goals-footer">
        {allSameWindow ? (
          <>Rolling {firstWindow} window from today.</>
        ) : windowedGoals.length > 0 ? (
          <>Rolling windows from today.</>
        ) : null}
      </p>
    </>
  )
}
