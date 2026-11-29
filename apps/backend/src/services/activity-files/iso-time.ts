const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(Z|[+-]\d{2}:?\d{2})?$/i

const isCalendarDate = (year: number, month: number, day: number): boolean => {
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

/** ISO 8601, also with a space for `T` and an offset without a colon (`+0000`); no offset reads as UTC. */
export const parseIsoTime = (raw: string): Date | undefined => {
  const match = ISO_TIME.exec(raw.trim())
  if (!match) return undefined
  const [, year, month, day, clock, zone] = match
  if (!isCalendarDate(Number(year), Number(month), Number(day))) return undefined
  const offset = !zone || zone.toUpperCase() === 'Z' ? 'Z' : `${zone.slice(0, 3)}:${zone.slice(-2)}`
  const time = new Date(`${year}-${month}-${day}T${clock}${offset}`)
  return Number.isFinite(time.getTime()) ? time : undefined
}
