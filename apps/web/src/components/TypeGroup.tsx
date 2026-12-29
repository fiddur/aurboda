import type { ComponentChildren } from 'preact'

import { useState } from 'preact/hooks'

import './TypeList.scss'

interface TypeGroupProps {
  name: string
  count: number
  startCollapsed?: boolean
  /** Shows the rows whatever the header was last set to, as while a search is typed. */
  forceOpen?: boolean
  note?: string
  children: ComponentChildren
}

export function TypeGroup({
  name,
  count,
  startCollapsed = false,
  forceOpen = false,
  note,
  children,
}: TypeGroupProps) {
  const [collapsed, setCollapsed] = useState(startCollapsed)
  const open = forceOpen || !collapsed

  return (
    <div class="at-group">
      <button
        type="button"
        class="at-group-header"
        aria-expanded={open}
        disabled={forceOpen}
        onClick={() => setCollapsed(!collapsed)}
      >
        <span class={`at-group-chevron ${open ? '' : 'collapsed'}`}>&#9660;</span>
        <span class="at-group-label">{name}</span>
        <span class="at-group-count">{count}</span>
      </button>
      {open && (
        <div class="at-group-list">
          {note && <p class="at-group-note">{note}</p>}
          {children}
        </div>
      )}
    </div>
  )
}
