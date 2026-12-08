import { useNow } from '../useNow'
import { DiscardButton } from './DiscardButton'
import { elapsedLabel, sinceLabel } from './runningModel'
import './style.css'

/** The detail page's banner for a running timer: since when, a ticking time, Stop and Discard. */
export const RunningBanner = ({
  start,
  pending,
  error,
  onStop,
  onDiscard,
}: {
  start: Date
  pending?: 'discard' | 'stop'
  error?: string
  onStop: () => void
  onDiscard: () => void
}) => {
  const now = useNow(1000)
  return (
    <div class="running-banner" role="status">
      <span class="running-banner-text">Running {sinceLabel(start, new Date(now))}</span>
      <span class="running-activity-elapsed">{elapsedLabel(start, now)}</span>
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
      {error && <p class="running-activities-error">{error}</p>}
    </div>
  )
}
