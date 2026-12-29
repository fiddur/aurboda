export interface MeasurementFilters {
  /** Local day, YYYY-MM-DD: only measurements up to its end, or up to `time` in it. */
  date?: string
  /** Local HH:mm; means nothing without a date. */
  time?: string
  source?: string
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

const isDay = (value: string): boolean =>
  DAY_RE.test(value) && !Number.isNaN(new Date(`${value}T00:00:00`).getTime())

export const measurementFiltersOf = (query: Record<string, string | undefined>): MeasurementFilters => {
  const date = query.date && isDay(query.date) ? query.date : undefined
  const time = date && query.time && TIME_RE.test(query.time) ? query.time : undefined
  return {
    ...(date ? { date } : {}),
    ...(time ? { time } : {}),
    ...(query.source ? { source: query.source } : {}),
  }
}

/** `url` (path and query) with these filters, every other parameter kept. */
export const withMeasurementFilters = (url: string, { date, source, time }: MeasurementFilters): string => {
  const [path = '', query] = url.split('#')[0]!.split('?')
  const params = new URLSearchParams(query)
  for (const [key, value] of Object.entries({ date, source, time: date ? time : undefined })) {
    if (value) params.set(key, value)
    else params.delete(key)
  }
  const search = params.toString()
  return search ? `${path}?${search}` : path
}

/** The last moment the filters include: a whole minute or day, so what is in it is shown. */
export const untilOf = ({ date, time }: MeasurementFilters): string | undefined =>
  date ? new Date(`${date}T${time ?? '23:59'}:59.999`).toISOString() : undefined

export const noMeasurementsText = (
  { date, source, time }: MeasurementFilters,
  sourceLabel: (source: string) => string,
): string => {
  const upTo = date ? ` up to ${date}${time ? ` ${time}` : ''}` : ''
  const from = source ? ` from ${sourceLabel(source)}` : ''
  return upTo || from ? `No measurements${from}${upTo}.` : 'No measurements yet.'
}
