import type { DashboardWidget, Goal } from '@aurboda/api-spec'

import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks'

import { newId } from '../../utils/uuid'
import { AddToDashboardModal } from '../AddToDashboardModal'
import { goalFromHref } from '../goalPrefill'
import { SetGoalModal } from '../SetGoalModal'
import './ChartMenu.css'

type WidgetBuilder = (title: string, masked: string[]) => DashboardWidget

export interface ChartMenuProps {
  exploreHref?: string
  /** Builds the widget to add; `title` is what the user typed (may be ''), `masked` the masked breakdown fields. */
  widget?: WidgetBuilder
  /** Breakdown fields the Add-to-dashboard dialog offers to mask (defaults to none). */
  breakdownFields?: string[]
  /** The Goals page with the chart's goal prefilled (`goalsHref`); a plain click sets it in a dialog instead. */
  goalHref?: string
  /** Further Add-to-dashboard entries, listed after the chart's own. */
  extraWidgets?: { label: string; widget: WidgetBuilder }[]
  /** Further goals, handled as `goalHref` and listed before the further links. */
  extraGoals?: { label: string; href: string }[]
  /** Further links, listed last. */
  extraLinks?: { label: string; href: string }[]
}

const SCREEN_EDGE_GAP = 8

const NO_FIELDS: string[] = []
const NO_WIDGETS: NonNullable<ChartMenuProps['extraWidgets']> = []
const NO_GOALS: NonNullable<ChartMenuProps['extraGoals']> = []
const NO_LINKS: NonNullable<ChartMenuProps['extraLinks']> = []

const VerticalDots = () => (
  <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <circle cx="8" cy="3" r="1.5" />
    <circle cx="8" cy="8" r="1.5" />
    <circle cx="8" cy="13" r="1.5" />
  </svg>
)

const isPlainClick = (e: MouseEvent): boolean =>
  e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey

/** A ⋮ button with a chart's actions: open it in the Chart Explorer, add it to a dashboard, set a goal on it. */
export function ChartMenu({
  exploreHref,
  widget,
  breakdownFields = NO_FIELDS,
  goalHref,
  extraWidgets = NO_WIDGETS,
  extraGoals = NO_GOALS,
  extraLinks = NO_LINKS,
}: ChartMenuProps) {
  const [open, setOpen] = useState(false)
  const [adding, setAdding] = useState<WidgetBuilder | undefined>(undefined)
  const [newGoal, setNewGoal] = useState<Goal>()
  const rootRef = useRef<HTMLDivElement>(null)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  // The menu opens leftwards from its button, which on a phone can be too close to the left edge for it.
  useLayoutEffect(() => {
    const menu = menuRef.current
    if (!open || !menu) return
    const { left } = menu.getBoundingClientRect()
    if (left < SCREEN_EDGE_GAP) menu.style.right = `${left - SCREEN_EDGE_GAP}px`
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      setOpen(false)
      buttonRef.current?.focus()
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  const extras = extraWidgets.length + extraGoals.length + extraLinks.length
  if (!exploreHref && !widget && !goalHref && extras === 0) return null

  const close = () => setOpen(false)
  const startAdding = (builder: WidgetBuilder) => {
    close()
    setAdding(() => builder)
  }
  const goalLink = (label: string, href: string) => (
    <a
      key={label}
      role="menuitem"
      class="chart-menu-item"
      href={href}
      onClick={(e) => {
        close()
        const goal = isPlainClick(e) ? goalFromHref(href, newId()) : undefined
        if (!goal) return
        e.preventDefault()
        // The router listens on window and follows a link even when its default is prevented.
        e.stopPropagation()
        setNewGoal(goal)
      }}
    >
      {label}
    </a>
  )

  return (
    <div class="chart-menu-root" ref={rootRef}>
      <button
        ref={buttonRef}
        type="button"
        class="chart-menu-button"
        aria-label="Chart actions"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <VerticalDots />
      </button>
      {open && (
        <div role="menu" class="chart-menu" ref={menuRef}>
          {exploreHref && (
            <a role="menuitem" class="chart-menu-item" href={exploreHref} onClick={close}>
              Open in Chart Explorer
            </a>
          )}
          {widget && (
            <button type="button" role="menuitem" class="chart-menu-item" onClick={() => startAdding(widget)}>
              Add to dashboard
            </button>
          )}
          {goalHref && goalLink('Set a goal', goalHref)}
          {extraWidgets.map((w) => (
            <button
              key={w.label}
              type="button"
              role="menuitem"
              class="chart-menu-item"
              onClick={() => startAdding(w.widget)}
            >
              {w.label}
            </button>
          ))}
          {extraGoals.map((g) => goalLink(g.label, g.href))}
          {extraLinks.map((l) => (
            <a key={l.label} role="menuitem" class="chart-menu-item" href={l.href} onClick={close}>
              {l.label}
            </a>
          ))}
        </div>
      )}
      {adding && (
        <AddToDashboardModal
          widget={adding}
          breakdownFields={breakdownFields}
          onClose={() => setAdding(undefined)}
        />
      )}
      {newGoal && (
        <SetGoalModal
          goal={newGoal}
          onClose={() => {
            setNewGoal(undefined)
            buttonRef.current?.focus()
          }}
        />
      )}
    </div>
  )
}
