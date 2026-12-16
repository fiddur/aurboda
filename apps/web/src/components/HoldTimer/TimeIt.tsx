import { useState } from 'preact/hooks'

import { parseNumber } from '../../pages/Strength/formModel'
import { formatClock } from '../../pages/Strength/restTimer'
import { holdGoal } from './holdModel'
import { HoldPlayer } from './HoldPlayer'
import { HoldSoundsEditor } from './HoldSoundsEditor'
import { useHoldTimer } from './queries'
import { useHold } from './useHold'
import './style.scss'

/**
 * Time it for a timed set: plays the exercise's hold timer against the goal (the planned time, else the Seconds
 * typed, else the last hold) and puts the whole seconds held in Seconds on Done; the set is logged as usual.
 */
export const TimeIt = ({
  exercise,
  planned,
  last,
  typed,
  keepAwake,
  onHeld,
}: {
  exercise: string
  planned?: unknown
  last?: unknown
  typed: string
  keepAwake: boolean
  onHeld: (seconds: number) => void
}) => {
  const { own, timer } = useHoldTimer(exercise)
  const { clear, hold, start } = useHold({ keepAwake })
  const [editing, setEditing] = useState(false)
  const goal = holdGoal({ last, planned, typed: parseNumber(typed) })

  if (!hold) {
    return (
      <button
        type="button"
        class="btn-secondary strength-wide-btn hold-time-it"
        onClick={() => start(timer, goal)}
      >
        Time it{goal !== null ? ` (goal ${formatClock(goal)})` : ''}
      </button>
    )
  }
  return (
    <HoldPlayer
      hold={hold}
      label={hold.run.goal_s !== null ? `${exercise} · goal ${formatClock(hold.run.goal_s)}` : exercise}
      onDone={(result) => {
        onHeld(result.held_s)
        clear()
      }}
      onCancel={clear}
    >
      {editing ? (
        <HoldSoundsEditor exercise={exercise} own={own} timer={timer} onClose={() => setEditing(false)} />
      ) : (
        <button type="button" class="btn-secondary hold-edit-sounds" onClick={() => setEditing(true)}>
          Edit sounds
        </button>
      )}
    </HoldPlayer>
  )
}
