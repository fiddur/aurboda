import { format } from 'date-fns'

export type WhenMode = 'now' | 'earlier' | 'moment'

export interface WhenTimes {
  start: string
  end: string
  moment: string
}

const LOCAL_FORMAT = "yyyy-MM-dd'T'HH:mm"
const DEFAULT_LENGTH_MS = 60 * 60 * 1000

const toLocal = (date: Date): string => format(date, LOCAL_FORMAT)

const parse = (value: string | undefined): Date | undefined => {
  if (!value) return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

export const initialWhen = (prefill: string | undefined): WhenMode => (parse(prefill) ? 'earlier' : 'now')

export const initialTimes = (prefill: string | undefined, now: Date): WhenTimes => {
  const at = parse(prefill)
  if (!at) {
    return {
      end: toLocal(now),
      moment: toLocal(now),
      start: toLocal(new Date(now.getTime() - DEFAULT_LENGTH_MS)),
    }
  }
  const hourLater = at.getTime() + DEFAULT_LENGTH_MS
  const endMs = at.getTime() <= now.getTime() ? Math.min(hourLater, now.getTime()) : hourLater
  return {
    end: toLocal(new Date(Math.max(endMs, at.getTime()))),
    moment: toLocal(at),
    start: toLocal(at),
  }
}

const minutesBetween = (start: string, end: string): number | undefined => {
  const from = parse(start)
  const to = parse(end)
  if (!from || !to) return undefined
  return Math.round((to.getTime() - from.getTime()) / 60_000)
}

export const lengthLabel = (start: string, end: string): string | undefined => {
  const minutes = minutesBetween(start, end)
  if (minutes === undefined || minutes < 0) return undefined
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest} min`
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`
}

export const endsBeforeStart = (start: string, end: string): boolean => {
  const minutes = minutesBetween(start, end)
  return minutes !== undefined && minutes < 0
}

export const missingTime = (mode: WhenMode, times: WhenTimes): boolean => {
  if (mode === 'now') return false
  if (mode === 'moment') return !parse(times.moment)
  return !parse(times.start) || !parse(times.end)
}

export const startForLength = (end: string, minutes: number): string => {
  const to = parse(end)
  return to ? toLocal(new Date(to.getTime() - minutes * 60_000)) : ''
}

export const activityTimes = (
  mode: Exclude<WhenMode, 'now'>,
  times: WhenTimes,
): { start_time: string; end_time?: string } =>
  mode === 'moment'
    ? { start_time: new Date(times.moment).toISOString() }
    : { end_time: new Date(times.end).toISOString(), start_time: new Date(times.start).toISOString() }

export const submitLabel = (mode: WhenMode, pending: boolean): string => {
  if (mode === 'now') return pending ? 'Starting...' : 'Start timer'
  return pending ? 'Adding...' : 'Add activity'
}
