import { isPinLimitReached, MAX_PINNED_PAGES } from './nav-links'
import './PinButton.css'

export function PinButton(props: {
  path: string
  label: string
  pinned: readonly string[]
  loaded: boolean
  onToggle: (path: string) => void
}) {
  const { path, label, pinned } = props
  const isPinned = pinned.includes(path)
  const full = !isPinned && isPinLimitReached(pinned)
  const action = isPinned ? `Unpin ${label}` : `Pin ${label} to the top of the menu`
  return (
    <button
      type="button"
      class={`pin-button${isPinned ? ' pinned' : ''}`}
      aria-label={action}
      disabled={full || !props.loaded}
      title={full ? `${MAX_PINNED_PAGES} pages are pinned. Unpin one first.` : action}
      onClick={() => props.onToggle(path)}
    >
      {isPinned ? '★' : '☆'}
    </button>
  )
}
