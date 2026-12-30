import type { ComponentChildren } from 'preact'

import { useLayoutEffect, useRef } from 'preact/hooks'

import { CloseIcon } from './CloseIcon'
import './BottomSheet.css'

/** A modal sheet over the bottom of the page, open for as long as it is rendered. */
export function BottomSheet({
  label,
  onClose,
  children,
}: {
  label: string
  onClose: () => void
  children: ComponentChildren
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const pressedBackdrop = useRef(false)

  // Before the content's own effects, which may measure it: a closed dialog has no width.
  useLayoutEffect(() => {
    const dialog = dialogRef.current
    if (dialog && !dialog.open) dialog.showModal()
  }, [])

  return (
    <dialog
      ref={dialogRef}
      class="bottom-sheet"
      aria-label={label}
      onClose={onClose}
      onMouseDown={(e) => (pressedBackdrop.current = e.target === e.currentTarget)}
      onClick={(e) => {
        // A press that starts inside and ends above the sheet also clicks the dialog itself.
        if (e.target === e.currentTarget && pressedBackdrop.current) e.currentTarget.close()
      }}
    >
      <div class="bottom-sheet-scroll">
        <div class="bottom-sheet-header">
          <span class="bottom-sheet-label">{label}</span>
          <button
            type="button"
            class="bottom-sheet-close"
            aria-label="Close"
            onClick={() => dialogRef.current?.close()}
          >
            <CloseIcon />
          </button>
        </div>
        <div class="bottom-sheet-body">{children}</div>
      </div>
    </dialog>
  )
}
