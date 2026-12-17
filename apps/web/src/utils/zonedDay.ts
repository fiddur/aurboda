const DAY_MS = 24 * 60 * 60 * 1000

const partsFormatter = (timeZone: string) =>
  new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    hour: 'numeric',
    hourCycle: 'h23',
    minute: 'numeric',
    month: 'numeric',
    second: 'numeric',
    timeZone,
    year: 'numeric',
  })

const zonedParts = (instant: number, timeZone: string) => {
  const parts = partsFormatter(timeZone).formatToParts(new Date(instant))
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value)
  return {
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    month: get('month'),
    second: get('second'),
    year: get('year'),
  }
}

const offsetMs = (instant: number, timeZone: string): number => {
  const p = zonedParts(instant, timeZone)
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second)
  return wall - Math.floor(instant / 1000) * 1000
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0')

/** The calendar date (`yyyy-MM-dd`) of `instant` in `timeZone`. */
export const dateInZone = (instant: Date, timeZone: string): string => {
  const p = zonedParts(instant.getTime(), timeZone)
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`
}

/**
 * The first instant of `date` (`yyyy-MM-dd`) in `timeZone`: its midnight, or the moment the clocks
 * jump to where a change of offset skips midnight. Assumes at most one change within a day either side.
 */
export const startOfDateInZone = (date: string, timeZone: string): Date => {
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number)
  const wall = Date.UTC(year, month - 1, day)
  const candidates = [offsetMs(wall - DAY_MS, timeZone), offsetMs(wall + DAY_MS, timeZone)]
    .map((offset) => wall - offset)
    .filter((instant) => dateInZone(new Date(instant), timeZone) === date)
  return new Date(candidates.length > 0 ? Math.min(...candidates) : wall - offsetMs(wall, timeZone))
}
