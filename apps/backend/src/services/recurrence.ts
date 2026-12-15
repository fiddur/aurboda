import type { Schedule } from '@aurboda/api-spec'

import { RRuleTemporal } from 'rrule-temporal'

export type RecurringSchedule = Pick<Schedule, 'end_date'> & { recurrence: string; start_date: string }

const HORIZON_YEARS = 20
const CACHE_SIZE = 256

const rules = new Map<string, RRuleTemporal>()

const midnightUtc = (date: string): Temporal.ZonedDateTime =>
  Temporal.PlainDate.from(date).toZonedDateTime({ timeZone: 'UTC' })

const instantOf = (date: string): Date => new Date(midnightUtc(date).epochMilliseconds)

const ruleFor = (startDate: string, recurrence: string): RRuleTemporal => {
  const key = `${startDate}|${recurrence}`
  const cached = rules.get(key)
  if (cached) return cached
  const rule = new RRuleTemporal({ dtstart: midnightUtc(startDate), rruleString: recurrence })
  if (rules.size >= CACHE_SIZE) rules.delete(rules.keys().next().value!)
  rules.set(key, rule)
  return rule
}

/** The last day the schedule's rule may have an occurrence on: its `end_date`, capped at 20 years. */
const lastDay = (schedule: RecurringSchedule): string => {
  const horizon = Temporal.PlainDate.from(schedule.start_date).add({ years: HORIZON_YEARS }).toString()
  return schedule.end_date !== undefined && schedule.end_date < horizon ? schedule.end_date : horizon
}

const dateOf = (occurrence: Temporal.ZonedDateTime): string => occurrence.toPlainDate().toString()

const SEARCH_EXHAUSTED = /^Maximum iterations \(\d+\) exceeded/

/** `rrule-temporal` throws, rather than answering none, when a rule that never occurs (Feb 30) is searched. */
const unlessExhausted = <T>(search: () => T, none: T): T => {
  try {
    return search()
  } catch (error) {
    if (error instanceof Error && SEARCH_EXHAUSTED.test(error.message)) return none
    throw error
  }
}

/**
 * The days (YYYY-MM-DD) from `from` to `to`, both included, that the schedule's rule falls on. The
 * rule starts on `start_date` and ends with its own COUNT or UNTIL or the schedule's `end_date`,
 * whichever comes first.
 */
export const occurrenceDates = (schedule: RecurringSchedule, from: string, to: string): string[] => {
  const first = from < schedule.start_date ? schedule.start_date : from
  const last = lastDay(schedule)
  const end = to > last ? last : to
  if (first > end) return []
  const rule = ruleFor(schedule.start_date, schedule.recurrence)
  return unlessExhausted(() => rule.between(instantOf(first), instantOf(end), true), []).map(dateOf)
}

export const isOccurrenceDate = (schedule: RecurringSchedule, date: string): boolean =>
  occurrenceDates(schedule, date, date).length > 0

export const firstOccurrence = (schedule: RecurringSchedule): string | null =>
  nextOccurrenceAfter(schedule, Temporal.PlainDate.from(schedule.start_date).subtract({ days: 1 }).toString())

/** The first occurrence after `date`, or null when the rule has none. */
export const nextOccurrenceAfter = (schedule: RecurringSchedule, date: string): string | null => {
  const after = date < schedule.start_date ? undefined : date
  const rule = ruleFor(schedule.start_date, schedule.recurrence)
  const next = unlessExhausted(
    () =>
      after === undefined ? rule.next(instantOf(schedule.start_date), true) : rule.next(instantOf(after)),
    null,
  )
  if (!next) return null
  const day = dateOf(next)
  return day <= lastDay(schedule) ? day : null
}

/** The last occurrence on or before `date`, or null when the rule has none by then. */
export const occurrenceOnOrBefore = (schedule: RecurringSchedule, date: string): string | null => {
  if (date < schedule.start_date) return null
  const last = lastDay(schedule)
  const before = date > last ? last : date
  const rule = ruleFor(schedule.start_date, schedule.recurrence)
  const previous = unlessExhausted(() => rule.previous(instantOf(before), true), null)
  return previous ? dateOf(previous) : null
}
