import { endOfDay, isValid, parseISO, startOfDay } from 'date-fns'

import type { Orientation } from './types'

import { LEGACY_CATEGORY_MAP, type LegendCategory } from './legendCategories'
import { presetRange } from './rangePreset'

export const getDefaultOrientation = (): Orientation =>
  typeof window !== 'undefined' && window.innerWidth >= window.innerHeight ? 'horizontal' : 'vertical'

export const getDefaultViewStart = (): Date => startOfDay(new Date())
export const getDefaultViewEnd = (): Date => endOfDay(new Date())

export interface ViewHash {
  from: Date | null
  to: Date | null
  hide: LegendCategory[]
  orientation: Orientation | null
}

/** Parse window.location.hash into view state. */
export const parseViewHash = (): ViewHash => {
  const hash = window.location.hash.slice(1)
  if (!hash) return { from: null, hide: [], orientation: null, to: null }
  const params = new URLSearchParams(hash)
  const fromStr = params.get('from')
  const toStr = params.get('to')
  const hideStr = params.get('hide')
  const oStr = params.get('o')
  const from = fromStr ? new Date(fromStr) : null
  const to = toStr ? new Date(toStr) : null
  const hide = hideStr
    ? ([
        ...new Set(
          hideStr
            .split(',')
            .filter(Boolean)
            .map((c) => LEGACY_CATEGORY_MAP[c] ?? c),
        ),
      ] as LegendCategory[])
    : []
  const orientation: Orientation | null = oStr === 'h' ? 'horizontal' : oStr === 'v' ? 'vertical' : null
  return {
    from: from && !isNaN(from.getTime()) ? from : null,
    hide,
    orientation,
    to: to && !isNaN(to.getTime()) ? to : null,
  }
}

export const buildViewHash = (
  start: Date | null,
  end: Date | null,
  hidden: ReadonlySet<string>,
  orientation: Orientation,
): string => {
  const params = new URLSearchParams()
  if (start) params.set('from', start.toISOString())
  if (end) params.set('to', end.toISOString())
  if (hidden.size > 0) params.set('hide', [...hidden].join(','))
  // Only write orientation when it differs from the viewport default
  const defaultO = getDefaultOrientation()
  if (orientation !== defaultO) params.set('o', orientation === 'horizontal' ? 'h' : 'v')
  const str = params.toString()
  return str ? `#${str}` : ''
}

const TODAY_STATE = { timelineView: 'today' }

/** Whether the history entry was left showing today, the one range that is not in the hash. */
export const isTodayEntry = (): boolean =>
  (history.state as { timelineView?: unknown } | null)?.timelineView === TODAY_STATE.timelineView

/**
 * Put the view hash on the address while it is still the Timeline's `path`. A view change can land
 * after a tap navigated away (the next page loads lazily while the Timeline is still mounted), and
 * must not carry the Timeline's hash onto that page.
 */
export const replaceViewHash = (path: string, hash: string): void => {
  if (window.location.pathname !== path) return
  history.replaceState(
    hash.includes('from=') ? null : TODAY_STATE,
    '',
    `${path}${window.location.search}${hash}`,
  )
}

const LINKED_SPAN_MS = 24 * 3_600_000

export const timelineHref = (start: Date, end?: Date): string => {
  const mid = end ? (start.getTime() + end.getTime()) / 2 : start.getTime()
  const params = new URLSearchParams({
    from: new Date(mid - LINKED_SPAN_MS / 2).toISOString(),
    to: new Date(mid + LINKED_SPAN_MS / 2).toISOString(),
  })
  return `/timeline#${params.toString()}`
}

/** The Timeline with the whole local day `date` (yyyy-MM-dd) in view, as its Day button shows it. */
export const timelineDayHref = (date: string): string => {
  const day = parseISO(date)
  if (!isValid(day)) return '/timeline'
  const { start, end } = presetRange('day', day)
  return `/timeline${buildViewHash(start, end, new Set(), getDefaultOrientation())}`
}
