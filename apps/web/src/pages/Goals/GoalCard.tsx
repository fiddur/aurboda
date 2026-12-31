import type { Goal, GoalProgress } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { goalLabel } from '../../components/goalFormat'
import { GoalStreakBar } from '../../components/GoalStreakBar'
import { trendGoalExploreHref } from '../../components/trendGoalExplore'

export type MoveDirection = 'up' | 'down'

export const goalCardId = (goalId: string): string => `goal-${goalId}`
export const editButtonId = (goalId: string): string => `goal-${goalId}-edit`
export const moveButtonId = (goalId: string, direction: MoveDirection): string =>
  `goal-${goalId}-${direction}`

export interface CardReorder {
  isFirst: boolean
  isLast: boolean
  isDragged: boolean
  isDragOver: boolean
  onMove: (direction: MoveDirection) => void
  onDragStart: (e: DragEvent) => void
  onDragOver: (e: DragEvent) => void
  onDragLeave: () => void
  onDrop: (e: DragEvent) => void
  onDragEnd: () => void
}

interface GoalBarProps {
  goal: Goal
  progress?: GoalProgress
  completedDays?: number
  showWindow: boolean
}

function GoalBar({ goal, progress, completedDays, showWindow }: GoalBarProps) {
  if (progress) {
    return <GoalStreakBar goal={progress} completedDays={completedDays} showWindow={showWindow} />
  }
  return (
    <div class="goal-progress loading">
      <div class="goal-header">
        <span class="goal-label">{goalLabel(goal)}</span>
      </div>
      <div class="progress-container">
        <div class="progress-bar loading" style={{ width: '0%' }} />
      </div>
    </div>
  )
}

const MOVES: { direction: MoveDirection; sign: string }[] = [
  { direction: 'up', sign: '↑' },
  { direction: 'down', sign: '↓' },
]

function ReorderRow({
  goalId,
  label,
  reorder,
  children,
}: {
  goalId: string
  label: string
  reorder: CardReorder
  children: ComponentChildren
}) {
  const state = `${reorder.isDragged ? ' dragging' : ''}${reorder.isDragOver ? ' drag-over' : ''}`
  return (
    <div
      class={`goal-card-row reordering${state}`}
      draggable
      onDragStart={reorder.onDragStart}
      onDragOver={reorder.onDragOver}
      onDragLeave={reorder.onDragLeave}
      onDrop={reorder.onDrop}
      onDragEnd={reorder.onDragEnd}
    >
      <span class="goal-drag-handle" title="Drag to reorder" aria-hidden="true">
        ⋮⋮
      </span>
      <div class="goal-card-main">{children}</div>
      <div class="goal-move-buttons">
        {MOVES.map(({ direction, sign }) => (
          <button
            key={direction}
            id={moveButtonId(goalId, direction)}
            type="button"
            class="btn-secondary"
            aria-label={`Move ${label} ${direction}`}
            disabled={direction === 'up' ? reorder.isFirst : reorder.isLast}
            onClick={() => reorder.onMove(direction)}
          >
            {sign}
          </button>
        ))}
      </div>
    </div>
  )
}

interface GoalCardProps extends GoalBarProps {
  /** Opens or closes the history. */
  historyHref: string
  isHistoryOpen: boolean
  isEditing: boolean
  onEdit: () => void
  /** Set in the reorder mode, where a card can only be moved. */
  reorder?: CardReorder
  hidden: boolean
  /** The editor and the history: hidden while reordering, but kept. */
  children: ComponentChildren
}

export function GoalCard({
  historyHref,
  isHistoryOpen,
  isEditing,
  onEdit,
  reorder,
  hidden,
  children,
  ...bar
}: GoalCardProps) {
  const { goal, progress } = bar
  const label = goalLabel(goal, progress)
  return (
    <div id={goalCardId(goal.id)} class="goal-item" hidden={hidden}>
      {reorder ? (
        <ReorderRow goalId={goal.id} label={label} reorder={reorder}>
          <GoalBar {...bar} />
        </ReorderRow>
      ) : (
        <div class="goal-card-row">
          <div class="goal-card-main">
            {progress ? (
              <a class="goal-card" href={historyHref} aria-expanded={isHistoryOpen}>
                <GoalBar {...bar} />
              </a>
            ) : (
              <GoalBar {...bar} />
            )}
          </div>
          {goal.goal_type === 'trend' && (
            <a class="goal-explore" href={trendGoalExploreHref(goal)}>
              Open in Chart Explorer
            </a>
          )}
          <button
            id={editButtonId(goal.id)}
            type="button"
            class="btn-secondary goal-edit"
            aria-label={`Edit ${label}`}
            aria-expanded={isEditing}
            onClick={onEdit}
          >
            Edit
          </button>
        </div>
      )}
      {/* The key keeps this element, and with it what is typed in the editor, when the row above changes. */}
      <div key="details" hidden={reorder !== undefined}>
        {children}
      </div>
    </div>
  )
}
