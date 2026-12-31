import type { Timer } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useState } from 'preact/hooks'

import type { Activity } from '../../state/api'

import { apiErrorMessage } from '../../state/api'
import { useHeldPage } from '../../state/page-hold'
import { DiscardButton } from '../RunningActivities/DiscardButton'
import { useNow } from '../useNow'
import { timerRunner } from './runner'
import { ringText, type TimerProgress, timerProgress } from './timerLabels'
import './style.scss'

const RING_R = 44
const RING_LENGTH = 2 * Math.PI * RING_R

/** The ring around the time: how far through its length the run is. */
export const TimerRing = ({
  fraction,
  children,
}: {
  fraction: number | undefined
  children: ComponentChildren
}) => (
  <div class="timer-ring">
    <svg viewBox="0 0 100 100" aria-hidden="true">
      <circle class="timer-ring-track" cx="50" cy="50" r={RING_R} />
      <circle
        class={fraction === 1 ? 'timer-ring-arc timer-ring-arc--full' : 'timer-ring-arc'}
        cx="50"
        cy="50"
        r={RING_R}
        stroke-dasharray={RING_LENGTH.toFixed(2)}
        stroke-dashoffset={(RING_LENGTH * (1 - (fraction ?? 0))).toFixed(2)}
      />
    </svg>
    <div class="timer-ring-text">{children}</div>
  </div>
)

/** A thin bar of the share of the length, for a strip row or a tile. */
export const TimerProgressBar = ({ progress }: { progress: TimerProgress }) =>
  progress.fraction === undefined ? null : (
    <span
      class={
        progress.phase.phase === 'over' ? 'timer-progress-bar timer-progress-bar--over' : 'timer-progress-bar'
      }
      aria-hidden="true"
    >
      <i style={{ width: `${(progress.fraction * 100).toFixed(1)}%` }} />
    </span>
  )

/** " · Sounds paused · Resume" for a running timer with sounds this page is not playing; nothing otherwise. */
export const ResumeSoundsLink = ({
  activity,
  timer,
  linkClass,
}: {
  activity: Pick<Activity, 'activity_type' | 'id' | 'start_time'>
  timer: Timer | undefined
  linkClass: string
}) => {
  const id = activity.id
  if (!timer || !id) return null
  return (
    <>
      {' · Sounds paused · '}
      <button
        type="button"
        class={linkClass}
        onClick={() =>
          timerRunner.resume({
            activity_id: id,
            activity_type: activity.activity_type,
            start_time: activity.start_time,
            timer,
          })
        }
      >
        Resume
      </button>
    </>
  )
}

/** The live player of the page's active run: the ring, the phase, the next bell and its buttons. */
export const ActiveTimerPlayer = ({ label }: { label?: string }) => {
  const run = timerRunner.run.value
  const now = useNow(250, run !== null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<'discard' | 'stop'>()
  const failure = timerRunner.failure.value
  useHeldPage(run !== null)
  if (!run) {
    const shown = error || (failure ? `Not saved: ${failure}` : '')
    return shown ? <p class="timer-player-error">{shown}</p> : null
  }

  const progress = timerProgress(run.timer, new Date(run.start_sound_at), now)
  const ring = ringText(progress.phase)
  const counting = progress.phase.phase === 'count_in'
  const act = (kind: 'discard' | 'stop') => {
    setPending(kind)
    setError('')
    const done = kind === 'stop' ? timerRunner.stop() : timerRunner.discard()
    done
      .catch((err: unknown) => setError(apiErrorMessage(err, 'Could not update the timer')))
      .finally(() => setPending(undefined))
  }

  return (
    <div class="timer-player">
      <TimerRing fraction={progress.fraction}>
        <span class="timer-ring-big">{ring.big}</span>
        <span class="timer-ring-sub">{ring.sub}</span>
      </TimerRing>
      <div class="timer-player-side">
        {label && <p class="timer-player-label">{label}</p>}
        <p class="timer-player-phase">{ring.title}</p>
        {progress.next && <p class="timer-player-next">{progress.next}</p>}
        {run.error && <p class="timer-player-error">Not saved yet, retrying: {run.error}</p>}
        <div class="timer-player-actions">
          {counting ? (
            <button type="button" class="btn-secondary" onClick={() => timerRunner.cancel()}>
              Cancel
            </button>
          ) : (
            <>
              <button
                type="button"
                class="btn-primary"
                onClick={() => act('stop')}
                disabled={pending !== undefined}
              >
                {pending === 'stop' ? 'Stopping…' : 'Stop'}
              </button>
              <DiscardButton
                start={new Date(run.start_sound_at)}
                now={now}
                onDiscard={() => act('discard')}
                discarding={pending === 'discard'}
                disabled={pending !== undefined}
              />
            </>
          )}
        </div>
        {!run.native && (
          <p class="timer-player-hint">
            Keep this page open: a browser may stop the sounds when the screen locks.
          </p>
        )}
      </div>
    </div>
  )
}
