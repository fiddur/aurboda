import type { Timer } from '@aurboda/api-spec'

import { timerProgress } from '../TimerPlayer/timerLabels'
import { TimerProgressBar } from '../TimerPlayer/TimerPlayer'
import { useNow } from '../useNow'
import { DiscardButton } from './DiscardButton'
import { elapsedLabel, sinceLabel } from './runningModel'
import './style.css'

/**
 * The detail page's banner for a running timer: since when, a ticking time (with a timer with
 * sounds, "4:12 of 12:00" and the next bell), Stop and Discard.
 */
export const RunningBanner = ({
  start,
  timer,
  pending,
  error,
  onStop,
  onDiscard,
}: {
  start: Date
  timer?: Timer
  pending?: 'discard' | 'stop'
  error?: string
  onStop: () => void
  onDiscard: () => void
}) => {
  const now = useNow(1000)
  const progress = timer ? timerProgress(timer, start, now) : undefined
  return (
    <div class="running-banner" role="status">
      <span class="running-banner-text">
        Running {sinceLabel(start, new Date(now))}
        {progress?.next && <span class="running-activity-since"> · {progress.next}</span>}
      </span>
      <span class="running-activity-elapsed">{progress?.text ?? elapsedLabel(start, now)}</span>
      <span class="running-activity-actions">
        <button type="button" class="btn-primary" onClick={onStop} disabled={pending !== undefined}>
          {pending === 'stop' ? 'Stopping…' : 'Stop'}
        </button>
        <DiscardButton
          start={start}
          now={now}
          onDiscard={onDiscard}
          discarding={pending === 'discard'}
          disabled={pending !== undefined}
        />
      </span>
      {progress && <TimerProgressBar progress={progress} />}
      {error && <p class="running-activities-error">{error}</p>}
    </div>
  )
}
