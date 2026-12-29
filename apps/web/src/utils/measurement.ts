import { format } from 'date-fns'

import { relativeDay } from '../pages/People/people-view'

export const measurementHref = (id: string): string => `/detail/metric/${encodeURIComponent(id)}`

export const localDay = (time: Date): string => format(time, 'yyyy-MM-dd')

/** The metric's page with its measurements from this time and back: the whole day, or with `toTheMinute` up to it. */
export const metricMeasurementsHref = (
  metric: string,
  time: Date,
  { toTheMinute = false }: { toTheMinute?: boolean } = {},
): string => {
  const params = new URLSearchParams({ date: localDay(time) })
  if (toTheMinute) params.set('time', format(time, 'HH:mm'))
  return `/metric/${encodeURIComponent(metric)}?${params.toString()}`
}

/** Two decimals at most, and two significant digits for a value that would round to nothing. */
export const formatMeasurementValue = (value: number): string =>
  String(Number(Math.abs(value) < 0.1 ? value.toPrecision(2) : value.toFixed(2)))

export const measurementText = (value: number, unit: string): string =>
  `${formatMeasurementValue(value)}${unit && unit !== 'count' ? ` ${unit}` : ''}`

/** Seconds only when there are some. */
export const formatMeasurementTime = (time: Date): string =>
  format(time, time.getSeconds() === 0 ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd HH:mm:ss')

const RECENT_DAYS = 7

/** "today", "3 days ago"; the date when it is longer ago than a week, or ahead. */
export const measurementDay = (time: Date, now: Date = new Date()): string => {
  const day = localDay(time)
  const daysAgo = (Date.parse(localDay(now)) - Date.parse(day)) / 86_400_000
  return daysAgo >= 0 && daysAgo <= RECENT_DAYS ? relativeDay(day, localDay(now)) : day
}
