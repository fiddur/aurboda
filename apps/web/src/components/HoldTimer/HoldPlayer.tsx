import type { ComponentChildren } from 'preact'

import type { HoldHandle, HoldResult } from './holdRun'

import { progressFraction } from '../TimerPlayer/timerLabels'
import { TimerRing } from '../TimerPlayer/TimerPlayer'
import { useNow } from '../useNow'
import { holdPhase, holdText } from './holdModel'
import './style.scss'

/** The live player of a hold: the ring, the held time against the goal, Done and Cancel. */
export const HoldPlayer = ({
  hold,
  label,
  doneLabel = 'Done',
  busy = false,
  onDone,
  onCancel,
  children,
}: {
  hold: HoldHandle
  label?: string
  doneLabel?: string
  busy?: boolean
  onDone: (result: HoldResult) => void
  onCancel: () => void
  children?: ComponentChildren
}) => {
  const now = useNow(250)
  const phase = holdPhase(hold.run, now)
  const text = holdText(phase)
  const counting = phase.phase === 'count_in'
  const cancel = () => {
    hold.cancel()
    onCancel()
  }
  const done = () => {
    const result = hold.done()
    if (result) onDone(result)
    else onCancel()
  }
  return (
    <div class="timer-player hold-player" role="timer">
      <TimerRing fraction={progressFraction(phase)}>
        <span class="timer-ring-big">{text.big}</span>
        <span class="timer-ring-sub">{text.sub}</span>
      </TimerRing>
      <div class="timer-player-side">
        {label && <p class="timer-player-label">{label}</p>}
        <p class="timer-player-phase">{text.title}</p>
        <div class="timer-player-actions">
          {!counting && (
            <button type="button" class="btn-primary" onClick={done} disabled={busy}>
              {doneLabel}
            </button>
          )}
          <button type="button" class="btn-secondary" onClick={cancel} disabled={busy}>
            Cancel
          </button>
        </div>
        {!hold.native && (
          <p class="timer-player-hint">
            Keep this page open: a browser may stop the sounds when the screen locks.
          </p>
        )}
        {children}
      </div>
    </div>
  )
}
