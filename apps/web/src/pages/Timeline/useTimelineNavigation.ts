import { signal } from '@preact/signals'
import { addDays, differenceInCalendarDays, endOfDay, format, formatISO, subDays } from 'date-fns'
import { useCallback, useMemo } from 'preact/hooks'

import {
  collapseDepthForPixelsPerHour,
  computePixelsPerHour,
  mergeGapForZoom,
  splitsAbuttingForZoom,
} from './collapseTier'
import { fetchRangeFor, fetchWindowFromRange, nextFetchRange } from './fetchRange'
import {
  isReachable,
  presetRange,
  type RangePreset,
  rangePresetOf,
  stepRange,
  type ViewRange,
} from './rangePreset'
import {
  getDefaultViewEnd,
  getDefaultViewStart,
  isTodayEntry,
  parseViewHash,
  replaceViewHash,
  type ViewHash,
} from './viewHash'

const fromDate = signal(formatISO(subDays(new Date(), 1), { representation: 'date' }))
const toDate = signal(formatISO(new Date(), { representation: 'date' }))
const viewStart = signal<Date | null>(null)
const viewEnd = signal<Date | null>(null)
/** Bumped whenever the view is set by a button rather than by zooming, so the chart moves to it. */
const navigationSeq = signal(0)

const showToday = () => {
  viewStart.value = null
  viewEnd.value = null
  fromDate.value = formatISO(subDays(new Date(), 1), { representation: 'date' })
  toDate.value = formatISO(new Date(), { representation: 'date' })
}

let firstHash: ViewHash | undefined

/**
 * Sets the range the address asks for, before the first draw, and returns what else its hash says.
 * Without a range in it the last view stays, unless this is a step back to an entry that showed today.
 */
export const openViewFromHash = (): ViewHash => {
  const hash = parseViewHash()
  firstHash ??= hash
  if (hash.from) {
    viewStart.value = hash.from
    viewEnd.value = hash.to
    const fetchRange = fetchRangeFor(hash.from, hash.to ?? hash.from, new Date())
    fromDate.value = fetchRange.from
    toDate.value = fetchRange.to
  } else if (isTodayEntry()) showToday()
  return window.location.hash || isTodayEntry() ? hash : firstHash
}

/**
 * Moves the open Timeline at `path` to the view its address asks for, and returns what else the hash says.
 * Null when the address asks for no view, or for the one whose hash is `shown`.
 */
export const followViewHash = (path: string, shown: string): ViewHash | null => {
  const { hash, pathname } = window.location
  if (pathname !== path || hash === shown || !(hash || isTodayEntry())) return null
  const asked = openViewFromHash()
  navigationSeq.value += 1
  return asked
}

/**
 * Keeps the open Timeline's view on its address: the menu's plain /timeline link takes the hash off without the
 * router seeing another `url`. The timeout lets the router's own click handler go first. Returns the cleanup.
 */
export const keepViewHash = (path: string, shown: () => string): (() => void) => {
  const restore = () =>
    setTimeout(() => {
      if (!window.location.hash && !isTodayEntry()) replaceViewHash(path, shown())
    })
  window.addEventListener('click', restore)
  return () => window.removeEventListener('click', restore)
}

const currentView = (): ViewRange => ({
  end: viewEnd.value ?? getDefaultViewEnd(),
  start: viewStart.value ?? getDefaultViewStart(),
})

export interface TimelineNavigation {
  effectiveViewStart: Date
  effectiveViewEnd: Date
  fetchStart: Date
  fetchEnd: Date
  fromDate: typeof fromDate
  toDate: typeof toDate
  viewStart: typeof viewStart
  viewEnd: typeof viewEnd
  navigationSeq: number
  rangePreset: RangePreset | null
  handlePreset: (preset: RangePreset) => void
  handleStep: (direction: 1 | -1) => void
  handleZoom: (start: Date, end: Date) => void
  handleJumpDays: (days: number) => void
  handleResetToToday: () => void
  viewLabel: string
  bucketSize: string
  barBucketSize: '1h' | '1d' | '1w'
  /** Gap (ms) below which adjacent same-key activities merge in the timeline. */
  mergeGapMs: number
  /** Whether the Activity lane keeps exactly abutting activities apart — see `splitsAbuttingForZoom`. */
  splitAbutting: boolean
  /**
   * How many parent_type hops to walk during hierarchy collapse. 0 = no
   * walk (max-zoom). 1 = one hop (moderate zoom-out).
   * Number.POSITIVE_INFINITY = walk to root (deep zoom-out).
   */
  collapseDepth: number
}

export interface TimelineNavigationOptions {
  /**
   * Chart pixel dimension along the time axis — chartHeight in vertical
   * orientation, chartWidth in horizontal. The caller measures the container
   * and subtracts margins; we just need a single resolved number here.
   * Pass 0 (or omit) before mount / before first measurement; collapseDepth
   * will fall back to 0 (no walk) until a real value arrives.
   */
  timeAxisPixels?: number
}

export const useTimelineNavigation = (options: TimelineNavigationOptions = {}): TimelineNavigation => {
  const { timeAxisPixels = 0 } = options
  const effectiveViewStart = viewStart.value ?? getDefaultViewStart()
  const effectiveViewEnd = viewEnd.value ?? getDefaultViewEnd()

  const { start: fetchStart, end: fetchEnd } = fetchWindowFromRange({
    from: fromDate.value,
    to: toDate.value,
  })

  const bucketSize = useMemo(() => {
    const days = differenceInCalendarDays(effectiveViewEnd, effectiveViewStart)
    if (days > 500) return '1w'
    if (days > 21) return '1d'
    if (days > 5) return '1h'
    if (days > 1) return '15m'
    return '5m'
  }, [effectiveViewStart, effectiveViewEnd])

  const barBucketSize = useMemo((): '1h' | '1d' | '1w' => {
    const days = differenceInCalendarDays(effectiveViewEnd, effectiveViewStart)
    if (days > 50) return '1w'
    if (days > 2) return '1d'
    return '1h'
  }, [effectiveViewStart, effectiveViewEnd])

  // Zoom-graded merge gap: as the user zooms out we bridge larger gaps so that
  // a long string of small same-type activities reads as one bar. At views
  // crossing <= 2 calendar-day boundaries the gap follows pixels-per-hour, so
  // back-to-back screentime spans still read as one bar while zooming in
  // separates genuinely distinct sessions — see `mergeGapForZoom`.
  const pixelsPerHour = useMemo(
    () => computePixelsPerHour(timeAxisPixels, effectiveViewStart, effectiveViewEnd),
    [timeAxisPixels, effectiveViewStart, effectiveViewEnd],
  )

  const viewDays = differenceInCalendarDays(effectiveViewEnd, effectiveViewStart)
  const mergeGapMs = useMemo(() => mergeGapForZoom(viewDays, pixelsPerHour), [viewDays, pixelsPerHour])
  const splitAbutting = splitsAbuttingForZoom(viewDays)

  // Multi-tier collapse depth (#656/#658): at max zoom (high pixels-per-hour)
  // the user wants to see (and click to edit) sibling sub-types like
  // warmup_run vs strength_training distinctly. Moderate zoom collapses one
  // hop (warmup_run → exercise); deep zoom walks to root so a multi-week view
  // reads as fewer, broader bars.
  //
  // #658 switched from absolute days to pixels-per-hour so the threshold
  // adapts to container width: a 7-day view on a 360px mobile collapses
  // as if it were ~14 days at desktop width. `timeAxisPixels` ≤ 0 (pre-mount,
  // pre-measure) yields depth 0, which keeps the existing data visible
  // until the first measurement.
  const collapseDepth = useMemo(() => collapseDepthForPixelsPerHour(pixelsPerHour), [pixelsPerHour])

  const handleZoom = useCallback((zoomStart: Date, zoomEnd: Date) => {
    viewStart.value = zoomStart
    viewEnd.value = zoomEnd

    const current = { from: fromDate.value, to: toDate.value }
    const next = nextFetchRange({ end: zoomEnd, start: zoomStart }, current, new Date())
    if (next !== current) {
      fromDate.value = next.from
      toDate.value = next.to
    }
  }, [])

  const setViewRange = useCallback(
    (range: ViewRange) => {
      handleZoom(range.start, range.end)
      navigationSeq.value += 1
    },
    [handleZoom],
  )

  const handleJumpDays = useCallback(
    (days: number) => {
      const { start, end } = currentView()
      const newEnd = addDays(end, days)
      if (newEnd > endOfDay(new Date())) return
      setViewRange({ end: newEnd, start: addDays(start, days) })
    },
    [setViewRange],
  )

  const handleStep = useCallback(
    (direction: 1 | -1) => {
      const view = currentView()
      const next = stepRange(view, direction)
      const now = new Date()
      const allowed = rangePresetOf(view.start, view.end) ? isReachable(next, now) : next.end <= endOfDay(now)
      if (allowed) setViewRange(next)
    },
    [setViewRange],
  )

  const handlePreset = useCallback(
    (preset: RangePreset) => {
      const { start, end } = currentView()
      setViewRange(presetRange(preset, new Date((start.getTime() + end.getTime()) / 2)))
    },
    [setViewRange],
  )

  const handleResetToToday = useCallback(() => {
    const view = currentView()
    const preset = rangePresetOf(view.start, view.end)
    if (preset === 'week' || preset === 'month') {
      setViewRange(presetRange(preset, new Date()))
      return
    }
    showToday()
    navigationSeq.value += 1
  }, [setViewRange])

  const rangePreset = rangePresetOf(effectiveViewStart, effectiveViewEnd)
  const viewLabel =
    rangePreset === 'month'
      ? format(effectiveViewStart, 'MMMM yyyy')
      : format(effectiveViewStart, 'MMM d') === format(effectiveViewEnd, 'MMM d')
        ? format(effectiveViewStart, 'MMM d, yyyy')
        : `${format(effectiveViewStart, 'MMM d')} – ${format(effectiveViewEnd, 'MMM d, yyyy')}`

  return {
    barBucketSize,
    bucketSize,
    collapseDepth,
    effectiveViewEnd,
    effectiveViewStart,
    fetchEnd,
    fetchStart,
    fromDate,
    handleJumpDays,
    handlePreset,
    handleResetToToday,
    handleStep,
    handleZoom,
    mergeGapMs,
    navigationSeq: navigationSeq.value,
    rangePreset,
    splitAbutting,
    toDate,
    viewEnd,
    viewLabel,
    viewStart,
  }
}
