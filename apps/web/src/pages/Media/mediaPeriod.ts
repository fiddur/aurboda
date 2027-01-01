import { addDays, differenceInCalendarDays, format, isValid, parse, startOfDay, subYears } from 'date-fns'

export const MEDIA_PRESETS = [
  { label: '7 days', value: '7d' },
  { label: '30 days', value: '30d' },
  { label: '90 days', value: '90d' },
  { label: '12 months', value: '12m' },
  { label: 'All time', value: 'all' },
] as const

export type MediaPreset = (typeof MEDIA_PRESETS)[number]['value']

export const DEFAULT_MEDIA_PRESET: MediaPreset = '12m'

/** `from` and `to` are local dates (`yyyy-MM-dd`), `to` inclusive. */
export type MediaPeriod = { preset: MediaPreset } | { from: string; to: string }

export interface MediaWindow {
  start: Date
  /** Exclusive: local midnight after the last day. */
  end: Date
}

export type MediaPeriodQuery = Record<string, string | undefined>

export const ALL_TIME_START = new Date('1970-01-01T00:00:00Z')
const PRESET_DAYS: Partial<Record<MediaPreset, number>> = { '30d': 30, '7d': 7, '90d': 90 }
export const DATE_FORMAT = 'yyyy-MM-dd'

const parseLocalDate = (value: string | undefined): Date | null => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null
  const date = parse(value, DATE_FORMAT, new Date(0))
  return isValid(date) && format(date, DATE_FORMAT) === value ? date : null
}

const isPreset = (value: string | undefined): value is MediaPreset =>
  MEDIA_PRESETS.some((preset) => preset.value === value)

export const toLocalDate = (date: Date): string => format(date, DATE_FORMAT)

export const periodFromQuery = (query: MediaPeriodQuery): MediaPeriod => {
  if (parseLocalDate(query.from) && parseLocalDate(query.to)) {
    return { from: query.from as string, to: query.to as string }
  }
  return { preset: isPreset(query.period) ? query.period : DEFAULT_MEDIA_PRESET }
}

/** The period's URL parameters; `period`, `from` and `to` are always named, undefined to drop one. */
export const periodQuery = (period: MediaPeriod): MediaPeriodQuery =>
  'preset' in period
    ? {
        from: undefined,
        period: period.preset === DEFAULT_MEDIA_PRESET ? undefined : period.preset,
        to: undefined,
      }
    : { from: period.from, period: undefined, to: period.to }

const tomorrow = (now: Date): Date => startOfDay(addDays(now, 1))

/**
 * The days a period covers, as the browser's midnights of those dates, counted from `now`'s date (pass
 * `todayIn` from mediaZone for another zone's), or null for a range that ends before it starts.
 */
export const windowOf = (period: MediaPeriod, now: Date): MediaWindow | null => {
  if ('preset' in period) {
    const end = tomorrow(now)
    if (period.preset === 'all') return { end, start: ALL_TIME_START }
    if (period.preset === '12m') return { end, start: startOfDay(subYears(now, 1)) }
    const days = PRESET_DAYS[period.preset] ?? 1
    return { end, start: startOfDay(addDays(now, -(days - 1))) }
  }
  const from = parseLocalDate(period.from)
  const to = parseLocalDate(period.to)
  if (!from || !to || from > to) return null
  return { end: startOfDay(addDays(to, 1)), start: from }
}

export const isAllTime = (period: MediaPeriod): boolean => 'preset' in period && period.preset === 'all'

/** What a media query is kept as for when the server cannot be reached: a preset's window moves with today. */
export const keptMediaPeriod = (period: MediaPeriod, ...rest: readonly unknown[]): { kept_as?: unknown[] } =>
  'preset' in period ? { kept_as: ['media-summary', period.preset, ...rest] } : {}

/** Whether the window already reaches today, so there is nothing later to step to. */
export const reachesToday = (period: MediaPeriod, now: Date): boolean => {
  const window = windowOf(period, now)
  return window !== null && window.end >= tomorrow(now)
}

/**
 * The window of equal length just before (-1) or after (+1), as explicit dates. A later window never
 * runs past today: it is pulled back to end today.
 */
export const shiftPeriod = (period: MediaPeriod, direction: -1 | 1, now: Date): MediaPeriod => {
  if (isAllTime(period)) return period
  const window = windowOf(period, now)
  if (!window) return period
  const days = differenceInCalendarDays(window.end, window.start)
  const lastDay = addDays(window.end, -1)
  let from = addDays(window.start, direction * days)
  let to = addDays(lastDay, direction * days)
  const today = startOfDay(now)
  if (direction === 1 && to > today) {
    to = today
    from = addDays(today, -(days - 1))
  }
  return { from: toLocalDate(from), to: toLocalDate(to) }
}

export const periodLabel = (period: MediaPeriod, now: Date): string => {
  if (isAllTime(period)) return 'All time'
  const window = windowOf(period, now)
  if (!window) return ''
  return `${format(window.start, 'd MMM yyyy')} – ${format(addDays(window.end, -1), 'd MMM yyyy')}`
}
