import type { ActivityTimerConfig, DashboardConfig, DueSlot } from '@aurboda/api-spec'

import { fillHref } from '../pages/CheckIns/check-in-view'
import { isPageHidden, NAV_SECTIONS, type NavLink } from './nav-links'

export const MAX_QUICK_TIMERS = 8

/** A type to start from the sheet, with the dashboard card that says how. */
export interface QuickTimer {
  card: ActivityTimerConfig
  type: string
}

/** The types on the dashboard's activity timer cards, each once with the first card that has it. */
export const quickTimers = (dashboard: DashboardConfig): QuickTimer[] =>
  dashboard.sections
    .flatMap((section) => section.widgets)
    .flatMap((widget) => (widget.type === 'activity_timer' ? [widget.config] : []))
    .flatMap((card) => card.activity_types.map((type) => ({ card, type })))
    .filter(({ type }, i, all) => all.findIndex((other) => other.type === type) === i)

/** The link to the check-ins due now: straight to the form when there is one; undefined when none is due. */
export const dueLink = (slots: readonly DueSlot[]): { href: string; label: string } | undefined => {
  const due = slots.filter((slot) => slot.state === 'due')
  if (due.length === 0) return undefined
  if (due.length > 1) return { href: '/check-ins', label: `${due.length} check-ins due` }
  return { href: fillHref(due[0].form_id, due[0].scheduled_for), label: '1 check-in due' }
}

const TILES = [
  { href: '/meals', label: 'Meal', page: '/meals' },
  { href: '/strength/workouts', label: 'Strength', page: '/strength' },
  { href: '/journal/new', label: 'Journal', page: '/journal' },
  { href: '/check-ins', label: 'Check-in', page: '/check-ins' },
]

const MENU_LINKS: NavLink[] = NAV_SECTIONS.flatMap((section) => section.links)

/** The tiles whose page is in the menu, with its icon there. */
export const captureTiles = (hidden: readonly string[]): NavLink[] =>
  TILES.filter(({ page }) => !isPageHidden(page, hidden)).map(({ href, label, page }) => ({
    href,
    icon: MENU_LINKS.find((link) => link.href === page)?.icon,
    label,
  }))
