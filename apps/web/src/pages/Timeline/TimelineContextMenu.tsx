import { format } from 'date-fns'
import { useEffect, useRef } from 'preact/hooks'

import './TimelineContextMenu.css'

interface TimelineContextMenuProps {
  /** Position inside the chart container, in px. */
  x: number
  y: number
  /** The moment every item in the menu acts on. */
  at: Date
  onAddComment: (at: Date) => void
  onClose: () => void
}

/** Right-click / long-press menu on the chart. */
export const TimelineContextMenu = ({ x, y, at, onAddComment, onClose }: TimelineContextMenuProps) => {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    const onPointerDown = (event: PointerEvent) => {
      const menu = menuRef.current
      if (menu && event.composedPath().includes(menu)) return
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('scroll', onClose, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('scroll', onClose, true)
    }
  }, [onClose])

  const addDataHref = (tab: 'activity' | 'metric') =>
    `/add?tab=${tab}&time=${encodeURIComponent(at.toISOString())}`
  // A task later: closing now would detach the link before the browser opens a ctrl- or middle-clicked one.
  const closeAfterFollow = () => setTimeout(onClose)

  return (
    <div class="timeline-context-menu" ref={menuRef} style={{ left: `${x}px`, top: `${y}px` }}>
      <div class="timeline-context-menu-time">{format(at, 'yyyy-MM-dd HH:mm')}</div>
      <button
        type="button"
        class="timeline-context-menu-item"
        onClick={() => {
          onClose()
          onAddComment(at)
        }}
      >
        💬 Add comment
      </button>
      <a
        class="timeline-context-menu-item"
        href={addDataHref('activity')}
        onClick={closeAfterFollow}
        onAuxClick={(e) => {
          if (e.button === 1) closeAfterFollow()
        }}
      >
        Add activity
      </a>
      <a
        class="timeline-context-menu-item"
        href={addDataHref('metric')}
        onClick={closeAfterFollow}
        onAuxClick={(e) => {
          if (e.button === 1) closeAfterFollow()
        }}
      >
        Add metric
      </a>
    </div>
  )
}
