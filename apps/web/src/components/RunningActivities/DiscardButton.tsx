import { ConfirmButton } from '../ConfirmButton'
import { discardNeedsConfirm } from './runningModel'

/** Discards a timer: straight away when it is young, after a confirm once it has run half an hour. */
export const DiscardButton = ({
  start,
  now,
  onDiscard,
  discarding,
  disabled,
}: {
  start: Date
  now: number
  onDiscard: () => void
  discarding: boolean
  disabled: boolean
}) =>
  discardNeedsConfirm(start, now) ? (
    <ConfirmButton
      label="Discard"
      confirmMessage="Discard this timer?"
      onConfirm={onDiscard}
      isPending={discarding}
      pendingLabel="Discarding…"
      buttonClass="btn-secondary"
      disabled={disabled}
    />
  ) : (
    <button type="button" class="btn-secondary" onClick={onDiscard} disabled={disabled}>
      {discarding ? 'Discarding…' : 'Discard'}
    </button>
  )
