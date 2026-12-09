import type { CheckInStatus, DueSlotState, Schedule } from '@aurboda/api-spec'

import { DEFAULT_DAY_STARTS_AT, isSparseRecurrence, parseRecurrence } from '@aurboda/api-spec'

import {
  nextOccurrenceAfter,
  occurrenceDates,
  occurrenceOnOrBefore,
  type RecurringSchedule,
} from './recurrence.ts'
import { occurrenceAt } from './reminders.ts'

/** How many days the last slot of a sparse rule with no further occurrence stays open. */
export const SPARSE_LAST_WINDOW_DAYS = 31

export interface ScheduleSlot {
  /** The day (YYYY-MM-DD) the slot belongs to, by `day_starts_at`. */
  date: string
  time: string
  at: Date
  /** When the slot's day starts. */
  day_start: Date
  /**
   * When the slot stops being open: the end of its day, or for a sparse schedule (see
   * `isSparseSchedule`) the start of the next occurrence's day, or 31 days after its own day started
   * when the rule has no further occurrence. A check-in without `scheduled_for` answered from
   * `day_start` up to here can take the slot, and the slot is missed from here on.
   */
  day_end: Date
}

export interface SlotCheckIn {
  id: string
  status: CheckInStatus
  answered_at: Date
  scheduled_for: Date | null
}

export interface SlotWithState {
  slot: ScheduleSlot
  state: DueSlotState
  check_in_id: string | null
}

type DaySchedule = Pick<Schedule, 'end_date' | 'recurrence' | 'start_date' | 'times' | 'weekdays'> & {
  day_starts_at?: string
}

const dayStartsAt = (schedule: Pick<DaySchedule, 'day_starts_at'>): string =>
  schedule.day_starts_at ?? DEFAULT_DAY_STARTS_AT

const addDays = (date: string, days: number): string => Temporal.PlainDate.from(date).add({ days }).toString()

const nextDate = (date: string): string => addDays(date, 1)

/** The schedule's rule with its start, or null without a rule; a rule always has a start once saved. */
const recurringOf = (schedule: DaySchedule): RecurringSchedule | null =>
  schedule.recurrence !== undefined && schedule.start_date !== undefined
    ? { end_date: schedule.end_date, recurrence: schedule.recurrence, start_date: schedule.start_date }
    : null

/**
 * Whether an open slot of the schedule stays open until the next occurrence's day starts rather than
 * to the end of its own day: a rule with an INTERVAL above 1, or a monthly or yearly one.
 */
export const isSparseSchedule = (schedule: Pick<DaySchedule, 'recurrence'>): boolean => {
  if (schedule.recurrence === undefined) return false
  const parsed = parseRecurrence(schedule.recurrence)
  return parsed.ok && isSparseRecurrence(parsed.parts)
}

export const dayWindow = (date: string, startsAt: string, timezone: string): { start: Date; end: Date } => ({
  end: occurrenceAt(nextDate(date), startsAt, timezone),
  start: occurrenceAt(date, startsAt, timezone),
})

/** The day `now` falls in when days start at `startsAt`: before that time it is still the day before. */
export const currentDay = (now: Date, startsAt: string, timezone: string): string => {
  const calendar = Temporal.Instant.fromEpochMilliseconds(now.getTime())
    .toZonedDateTimeISO(timezone)
    .toPlainDate()
  return now.getTime() >= occurrenceAt(calendar.toString(), startsAt, timezone).getTime()
    ? calendar.toString()
    : calendar.subtract({ days: 1 }).toString()
}

/** When the open slots of `date` (a day with slots) stop being open; see `ScheduleSlot.day_end`. */
const slotsEnd = (schedule: DaySchedule, date: string, timezone: string): Date => {
  const startsAt = dayStartsAt(schedule)
  const recurring = recurringOf(schedule)
  if (!recurring || !isSparseSchedule(schedule)) return dayWindow(date, startsAt, timezone).end
  const next = nextOccurrenceAfter(recurring, date) ?? addDays(date, SPARSE_LAST_WINDOW_DAYS)
  return occurrenceAt(next, startsAt, timezone)
}

const hasSlotsOn = (schedule: DaySchedule, date: string): boolean => {
  if (schedule.start_date !== undefined && date < schedule.start_date) return false
  if (schedule.end_date !== undefined && date > schedule.end_date) return false
  if (schedule.recurrence !== undefined) {
    const recurring = recurringOf(schedule)
    return recurring !== null && occurrenceDates(recurring, date, date).length > 0
  }
  const weekdays = schedule.weekdays ?? [1, 2, 3, 4, 5, 6, 7]
  return weekdays.includes(Temporal.PlainDate.from(date).dayOfWeek)
}

const daySlots = (schedule: DaySchedule, date: string, timezone: string): ScheduleSlot[] => {
  const startsAt = dayStartsAt(schedule)
  const start = dayWindow(date, startsAt, timezone).start
  const end = slotsEnd(schedule, date, timezone)
  return schedule.times
    .map((time) => ({
      at: occurrenceAt(time < startsAt ? nextDate(date) : date, time, timezone),
      date,
      day_end: end,
      day_start: start,
      time,
    }))
    .sort((a, b) => a.at.getTime() - b.at.getTime())
}

/**
 * The slots of `date` in `timezone`, in time order. A time before `day_starts_at` falls on the next
 * calendar date; the weekday, the `recurrence` and the start and end dates are those of `date`.
 */
export const slotsForDay = (schedule: DaySchedule, date: string, timezone: string): ScheduleSlot[] =>
  hasSlotsOn(schedule, date) ? daySlots(schedule, date, timezone) : []

/**
 * The day whose slots `instant` falls in the window of: for a sparse schedule the latest occurrence
 * on or before the instant's day while its slots are still open then, else the instant's own day.
 */
export const openDay = (schedule: DaySchedule, instant: Date, timezone: string): string => {
  const today = currentDay(instant, dayStartsAt(schedule), timezone)
  const recurring = recurringOf(schedule)
  if (!recurring || !isSparseSchedule(schedule)) return today
  const occurrence = occurrenceOnOrBefore(recurring, today)
  if (occurrence === null || occurrence === today) return today
  return instant.getTime() < slotsEnd(schedule, occurrence, timezone).getTime() ? occurrence : today
}

const stateAt = (slot: ScheduleSlot, now: Date): DueSlotState => {
  if (now.getTime() < slot.at.getTime()) return 'upcoming'
  return now.getTime() >= slot.day_end.getTime() ? 'missed' : 'due'
}

const answeredFirst = (a: SlotCheckIn, b: SlotCheckIn): number =>
  (a.status === 'skipped' ? 1 : 0) - (b.status === 'skipped' ? 1 : 0)

/**
 * Each slot's state at `now`. A slot is done by an answered check-in whose `scheduled_for` is the
 * slot, and skipped by a skip of it (an answer to the same slot wins); a check-in without
 * `scheduled_for` counts, in the order answered, for the earliest open slot whose `day_start` to
 * `day_end` it was answered in.
 */
export const slotStates = (
  slots: readonly ScheduleSlot[],
  checkIns: readonly SlotCheckIn[],
  now: Date,
): SlotWithState[] => {
  const takenBy = new Map<ScheduleSlot, SlotCheckIn>()
  for (const checkIn of [...checkIns].sort(answeredFirst)) {
    if (!checkIn.scheduled_for) continue
    const slot = slots.find((s) => s.at.getTime() === checkIn.scheduled_for!.getTime() && !takenBy.has(s))
    if (slot) takenBy.set(slot, checkIn)
  }
  const unscheduled = checkIns
    .filter((checkIn) => !checkIn.scheduled_for)
    .sort((a, b) => a.answered_at.getTime() - b.answered_at.getTime())
  for (const checkIn of unscheduled) {
    const at = checkIn.answered_at.getTime()
    const slot = slots.find((s) => !takenBy.has(s) && at >= s.day_start.getTime() && at < s.day_end.getTime())
    if (slot) takenBy.set(slot, checkIn)
  }
  return slots.map((slot) => {
    const checkIn = takenBy.get(slot)
    if (!checkIn) return { check_in_id: null, slot, state: stateAt(slot, now) }
    return { check_in_id: checkIn.id, slot, state: checkIn.status === 'skipped' ? 'skipped' : 'done' }
  })
}

/** The slots of each day from `from` to `to` (YYYY-MM-DD, both included), in time order. */
export const slotsBetween = (
  schedule: DaySchedule,
  from: string,
  to: string,
  timezone: string,
): { date: string; slots: ScheduleSlot[] }[] => {
  const recurring = recurringOf(schedule)
  const occurrences = recurring ? new Set(occurrenceDates(recurring, from, to)) : null
  const hasSlots = (date: string): boolean =>
    occurrences ? occurrences.has(date) : hasSlotsOn(schedule, date)
  const days: { date: string; slots: ScheduleSlot[] }[] = []
  for (let date = from; date <= to; date = nextDate(date)) {
    days.push({ date, slots: hasSlots(date) ? daySlots(schedule, date, timezone) : [] })
  }
  return days
}

/** The first `count` days with slots from `from` (YYYY-MM-DD, included) on; fewer when the schedule ends. */
export const nextScheduleDates = (schedule: DaySchedule, from: string, count: number): string[] => {
  const dates: string[] = []
  const recurring = recurringOf(schedule)
  if (schedule.recurrence !== undefined) {
    if (!recurring) return dates
    let next = nextOccurrenceAfter(recurring, addDays(from, -1))
    while (next !== null && dates.length < count) {
      dates.push(next)
      next = nextOccurrenceAfter(recurring, next)
    }
    return dates
  }
  const first = schedule.start_date !== undefined && schedule.start_date > from ? schedule.start_date : from
  const last = addDays(first, 7 * count)
  for (let date = first; dates.length < count && date <= last; date = nextDate(date)) {
    if (schedule.end_date !== undefined && date > schedule.end_date) break
    if (hasSlotsOn(schedule, date)) dates.push(date)
  }
  return dates
}
