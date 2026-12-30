import type { ComponentChildren, RefObject } from 'preact'

import { useId, useLayoutEffect, useRef } from 'preact/hooks'

import './CreatePanel.css'

const FIRST_FIELD = [
  'input[type="radio"]:checked:not(:disabled)',
  'input:not([type="radio"]):not(:disabled)',
  'select:not(:disabled)',
  'textarea:not(:disabled)',
].join(', ')

interface CreatePanelProps {
  title: string
  /** What the panel creates, such as "New goal"; the button shows it after a plus sign. */
  action: string
  open: boolean
  onOpenChange: (open: boolean) => void
  status?: string
  /** Further header buttons, beside the one that opens the panel. */
  actions?: ComponentChildren
  /** The button that opens the panel, for a page that moves the focus to it. */
  buttonRef?: RefObject<HTMLButtonElement>
  children: ComponentChildren
}

/** A page's heading with a button that opens a form right under it. */
export function CreatePanel({
  title,
  action,
  open,
  onOpenChange,
  status,
  actions,
  buttonRef,
  children,
}: CreatePanelProps) {
  const panelId = useId()
  const ownButton = useRef<HTMLButtonElement>(null)
  const button = buttonRef ?? ownButton
  const panel = useRef<HTMLElement>(null)
  const wasOpen = useRef(false)

  useLayoutEffect(() => {
    const active = document.activeElement
    const focusIsElsewhere = active && active !== document.body && !panel.current?.contains(active)
    if (open) panel.current?.querySelector<HTMLElement>(FIRST_FIELD)?.focus()
    else if (wasOpen.current && !focusIsElsewhere) button.current?.focus()
    wasOpen.current = open
  }, [open])

  return (
    <div class="create-panel">
      <div class="create-panel-header">
        <h1>{title}</h1>
        <span class="create-panel-status" role="status">
          {status}
        </span>
        {actions}
        <button
          ref={button}
          type="button"
          class="btn-primary"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => onOpenChange(!open)}
        >
          + {action}
        </button>
      </div>
      <section
        ref={panel}
        id={panelId}
        aria-label={action}
        class="create-panel-body"
        hidden={!open}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !e.defaultPrevented) onOpenChange(false)
        }}
      >
        {children}
      </section>
    </div>
  )
}
