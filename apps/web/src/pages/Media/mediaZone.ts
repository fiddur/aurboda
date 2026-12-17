import { isKnownTimezone } from '@aurboda/api-spec'
import { parse } from 'date-fns'

import { dateInZone, startOfDateInZone } from '../../utils/zonedDay'
import { ALL_TIME_START, DATE_FORMAT, type MediaWindow, toLocalDate } from './mediaPeriod'

/** The zone the summary counts days in: the user's, else UTC, as the backend resolves it. */
export const summaryZone = (tz: string | null | undefined): string => (tz && isKnownTimezone(tz) ? tz : 'UTC')

/** `now`'s date in `timeZone`, as the browser's midnight of that date: the `now` the period math takes. */
export const todayIn = (now: Date, timeZone: string): Date =>
  parse(dateInZone(now, timeZone), DATE_FORMAT, new Date(0))

/** The window's days as the instants they start at in `timeZone`; all time still starts at the epoch. */
export const zonedWindow = (window: MediaWindow, timeZone: string): { start: string; end: string } => ({
  end: startOfDateInZone(toLocalDate(window.end), timeZone).toISOString(),
  start:
    window.start.getTime() === ALL_TIME_START.getTime()
      ? ALL_TIME_START.toISOString()
      : startOfDateInZone(toLocalDate(window.start), timeZone).toISOString(),
})
