import type { RecurrenceDay, RecurrenceFreq, RecurrenceParts } from '@aurboda/api-spec'

import {
  formatRecurrence,
  isSparseRecurrence,
  ordinalWord,
  parseRecurrence,
  RECURRENCE_COUNT_MAX,
  RECURRENCE_INTERVAL_MAX,
  recurrenceMonthNames,
  recurrenceWeekdayNames,
  recurrenceWeekdays,
} from '@aurboda/api-spec'

import { ALL_DAYS } from '../Reminders/reminder-form'

export type RepeatChoice =
  | 'daily'
  | 'weekdays'
  | 'weekly'
  | 'every_2_weeks'
  | 'monthly_day'
  | 'monthly_nth'
  | 'monthly_last'
  | 'yearly'
  | 'custom'
  /** A stored rule the fields cannot show, kept as it is. */
  | 'rule'

export type RepeatUnit = 'day' | 'week' | 'month' | 'year'

export type MonthOn = 'day' | 'nth' | 'last'

export type RepeatEnds = 'never' | 'on' | 'after'

export interface RepeatDraft {
  repeat: RepeatChoice
  /** Custom: repeat every this many units. */
  interval: string
  unit: RepeatUnit
  month_on: MonthOn
  /** ISO weekdays: the days of a custom weekly repeat. */
  weekdays: number[]
  ends: RepeatEnds
  end_date: string
  count: string
  /** The stored rule while `repeat` is `rule`. */
  rule: string
}

export const emptyRepeatDraft = (): RepeatDraft => ({
  count: '10',
  end_date: '',
  ends: 'never',
  interval: '1',
  month_on: 'day',
  repeat: 'daily',
  rule: '',
  unit: 'week',
  weekdays: [...ALL_DAYS],
})

interface Anchor {
  day: number
  month: number
  /** ISO weekday, 1 = Monday. */
  weekday: number
  /** Which of its weekday in the month the day is, 1 to 5. */
  nth: number
  /** Whether it is the last of its weekday in the month. */
  last: boolean
}

const daysInMonth = (year: number, month: number): number => new Date(Date.UTC(year, month, 0)).getUTCDate()

/** What the presets read off a date (YYYY-MM-DD): its day, month, weekday and place in the month. */
export const anchorOf = (date: string): Anchor => {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number]
  const weekday = ((new Date(Date.UTC(year, month - 1, day)).getUTCDay() + 6) % 7) + 1
  return { day, last: day + 7 > daysInMonth(year, month), month, nth: Math.ceil(day / 7), weekday }
}

const code = (weekday: number) => recurrenceWeekdays[weekday - 1]!

const weekdayName = (weekday: number): string => recurrenceWeekdayNames[code(weekday)]

const WORKWEEK = [1, 2, 3, 4, 5]

export interface RepeatOption<T extends string> {
  value: T
  label: string
}

/** The presets for a start date, as Google Calendar offers them, then Custom. */
export const repeatOptions = (anchorDate: string): RepeatOption<RepeatChoice>[] => {
  const a = anchorOf(anchorDate)
  const day = weekdayName(a.weekday)
  return [
    { label: 'Every day', value: 'daily' },
    { label: 'Every weekday (Mon to Fri)', value: 'weekdays' },
    { label: `Weekly on ${day}`, value: 'weekly' },
    { label: `Every 2 weeks on ${day}`, value: 'every_2_weeks' },
    { label: `Monthly on day ${a.day}`, value: 'monthly_day' },
    ...(a.nth <= 4
      ? [{ label: `Monthly on the ${ordinalWord(a.nth)} ${day}`, value: 'monthly_nth' as const }]
      : []),
    ...(a.last ? [{ label: `Monthly on the last ${day}`, value: 'monthly_last' as const }] : []),
    { label: `Yearly on ${a.day} ${recurrenceMonthNames[a.month - 1]}`, value: 'yearly' },
    { label: 'Custom…', value: 'custom' },
  ]
}

/** Where in the month a custom monthly repeat falls, for a start date. */
export const monthOnOptions = (anchorDate: string): RepeatOption<MonthOn>[] => {
  const a = anchorOf(anchorDate)
  const day = weekdayName(a.weekday)
  return [
    { label: `On day ${a.day}`, value: 'day' },
    ...(a.nth <= 4 ? [{ label: `On the ${ordinalWord(a.nth)} ${day}`, value: 'nth' as const }] : []),
    ...(a.last ? [{ label: `On the last ${day}`, value: 'last' as const }] : []),
  ]
}

export const REPEAT_UNITS: RepeatOption<RepeatUnit>[] = [
  { label: 'day', value: 'day' },
  { label: 'week', value: 'week' },
  { label: 'month', value: 'month' },
  { label: 'year', value: 'year' },
]

const parts = (freq: RecurrenceFreq, patch: Partial<RecurrenceParts> = {}): RecurrenceParts => ({
  by_day: [],
  by_month: [],
  by_month_day: [],
  by_set_pos: [],
  freq,
  interval: 1,
  ...patch,
})

const plainDays = (weekdays: readonly number[]): RecurrenceDay[] =>
  weekdays.map((weekday) => ({ weekday: code(weekday) }))

const wholeNumber = (text: string, max: number): number | null => {
  const value = Number(text.trim())
  return /^\d+$/.test(text.trim()) && value >= 1 && value <= max ? value : null
}

export interface BuiltRepeat {
  /** The rule, when the repeat needs one. */
  recurrence?: string
  /** The weekdays of a repeat without a rule; every day with one. */
  weekdays: number[]
  end_date?: string
  errors: string[]
}

const monthly = (a: Anchor, on: MonthOn, interval: number): RecurrenceParts | string => {
  if (on === 'day') return parts('MONTHLY', { by_month_day: [a.day], interval })
  if (on === 'nth' && a.nth <= 4) {
    return parts('MONTHLY', { by_day: [{ ordinal: a.nth, weekday: code(a.weekday) }], interval })
  }
  if (on === 'last' && a.last) {
    return parts('MONTHLY', { by_day: [{ ordinal: -1, weekday: code(a.weekday) }], interval })
  }
  return 'Schedule: pick a day of the month that fits the start date.'
}

/** A rule, the weekdays without one, or a problem in words. */
type Repeat = RecurrenceParts | number[] | string

const customRepeat = (draft: RepeatDraft, a: Anchor, counted: boolean): Repeat => {
  const interval = wholeNumber(draft.interval, RECURRENCE_INTERVAL_MAX)
  if (interval === null) return `Schedule: repeat every 1 to ${RECURRENCE_INTERVAL_MAX} ${draft.unit}s.`
  const plain = interval === 1 && !counted
  switch (draft.unit) {
    case 'day':
      return plain ? [...ALL_DAYS] : parts('DAILY', { interval })
    case 'week': {
      const weekdays = [...new Set(draft.weekdays)].sort((x, y) => x - y)
      if (weekdays.length === 0) return 'Schedule: pick at least one day.'
      return plain ? weekdays : parts('WEEKLY', { by_day: plainDays(weekdays), interval })
    }
    case 'month':
      return monthly(a, draft.month_on, interval)
    case 'year':
      return parts('YEARLY', { by_month: [a.month], by_month_day: [a.day], interval })
  }
}

const presetRepeat = (draft: RepeatDraft, a: Anchor, counted: boolean): Repeat => {
  switch (draft.repeat) {
    case 'daily':
      return counted ? parts('DAILY') : [...ALL_DAYS]
    case 'weekdays':
      return counted ? parts('WEEKLY', { by_day: plainDays(WORKWEEK) }) : [...WORKWEEK]
    case 'weekly':
      return counted ? parts('WEEKLY', { by_day: plainDays([a.weekday]) }) : [a.weekday]
    case 'every_2_weeks':
      return parts('WEEKLY', { by_day: plainDays([a.weekday]), interval: 2 })
    case 'monthly_day':
      return monthly(a, 'day', 1)
    case 'monthly_nth':
      return monthly(a, 'nth', 1)
    case 'monthly_last':
      return monthly(a, 'last', 1)
    case 'yearly':
      return parts('YEARLY', { by_month: [a.month], by_month_day: [a.day] })
    default:
      return customRepeat(draft, a, counted)
  }
}

/**
 * The repeat as a schedule takes it, for a start date (`anchorDate`, the schedule's start or today).
 * Every day and a set of weekdays stay plain `weekdays`; anything else is a `recurrence`.
 */
export const buildRepeat = (draft: RepeatDraft, anchorDate: string): BuiltRepeat => {
  const end = draft.ends === 'on' && draft.end_date ? { end_date: draft.end_date } : {}
  if (draft.repeat === 'rule') return { errors: [], recurrence: draft.rule, weekdays: [...ALL_DAYS], ...end }
  const errors: string[] = []
  const counted = draft.ends === 'after'
  const count = counted ? wholeNumber(draft.count, RECURRENCE_COUNT_MAX) : null
  if (counted && count === null) {
    errors.push(`Schedule: end after 1 to ${RECURRENCE_COUNT_MAX} times.`)
  }
  if (draft.ends === 'on' && !draft.end_date) errors.push('Schedule: pick the end date.')
  const repeat = presetRepeat(draft, anchorOf(anchorDate), counted)
  if (typeof repeat === 'string') return { errors: [...errors, repeat], weekdays: [...ALL_DAYS], ...end }
  if (Array.isArray(repeat)) return { errors, weekdays: repeat, ...end }
  const rule = count === null ? repeat : { ...repeat, count }
  return { errors, recurrence: formatRecurrence(rule), weekdays: [...ALL_DAYS], ...end }
}

const sameNumbers = (a: readonly number[], b: readonly number[]): boolean =>
  a.length === b.length && a.every((n, i) => n === b[i])

const isoOf = (day: RecurrenceDay): number => recurrenceWeekdays.indexOf(day.weekday) + 1

const fieldsOfWeekly = (rule: RecurrenceParts, a: Anchor): Partial<RepeatDraft> | null => {
  if (rule.by_day.length === 0 || rule.by_day.some((day) => day.ordinal !== undefined)) return null
  if (rule.by_month.length > 0) return null
  const weekdays = rule.by_day.map(isoOf).sort((x, y) => x - y)
  if (rule.interval === 1 && sameNumbers(weekdays, WORKWEEK)) return { repeat: 'weekdays' }
  if (rule.interval === 1 && sameNumbers(weekdays, [a.weekday])) return { repeat: 'weekly' }
  if (rule.interval === 2 && sameNumbers(weekdays, [a.weekday])) return { repeat: 'every_2_weeks' }
  return { interval: String(rule.interval), repeat: 'custom', unit: 'week', weekdays }
}

const monthOnOf = (rule: RecurrenceParts, a: Anchor): MonthOn | null => {
  if (rule.by_month.length > 0) return null
  if (rule.by_month_day.length === 1 && rule.by_day.length === 0) {
    return rule.by_month_day[0] === a.day ? 'day' : null
  }
  const [day] = rule.by_day
  const onAnchorWeekday = rule.by_day.length === 1 && day?.weekday === code(a.weekday)
  if (rule.by_month_day.length > 0 || !onAnchorWeekday) return null
  if (day?.ordinal === a.nth && a.nth <= 4) return 'nth'
  return day?.ordinal === -1 && a.last ? 'last' : null
}

const monthPreset: Record<MonthOn, RepeatChoice> = {
  day: 'monthly_day',
  last: 'monthly_last',
  nth: 'monthly_nth',
}

const fieldsOfDaily = (rule: RecurrenceParts): Partial<RepeatDraft> | null => {
  if (rule.by_day.length > 0 || rule.by_month.length > 0 || rule.by_month_day.length > 0) return null
  return rule.interval === 1
    ? { repeat: 'daily' }
    : { interval: String(rule.interval), repeat: 'custom', unit: 'day' }
}

const fieldsOfMonthly = (rule: RecurrenceParts, a: Anchor): Partial<RepeatDraft> | null => {
  const on = monthOnOf(rule, a)
  if (on === null) return null
  return rule.interval === 1
    ? { repeat: monthPreset[on] }
    : { interval: String(rule.interval), month_on: on, repeat: 'custom', unit: 'month' }
}

const fieldsOfYearly = (rule: RecurrenceParts, a: Anchor): Partial<RepeatDraft> | null => {
  const onStart =
    rule.by_day.length === 0 &&
    sameNumbers(rule.by_month, [a.month]) &&
    sameNumbers(rule.by_month_day, [a.day])
  if (!onStart) return null
  return rule.interval === 1
    ? { repeat: 'yearly' }
    : { interval: String(rule.interval), repeat: 'custom', unit: 'year' }
}

const fieldsOfRule = (rule: RecurrenceParts, a: Anchor): Partial<RepeatDraft> | null => {
  if (rule.until !== undefined || rule.by_set_pos.length > 0 || rule.wkst !== undefined) return null
  switch (rule.freq) {
    case 'DAILY':
      return fieldsOfDaily(rule)
    case 'WEEKLY':
      return fieldsOfWeekly(rule, a)
    case 'MONTHLY':
      return fieldsOfMonthly(rule, a)
    case 'YEARLY':
      return fieldsOfYearly(rule, a)
  }
}

/**
 * The repeat fields of a stored schedule, read against its start (`anchorDate`). A rule the fields
 * cannot give back exactly is kept as `repeat: 'rule'`, so saving does not rewrite it.
 */
export const repeatDraftOf = (
  schedule: { recurrence?: string; weekdays: number[]; end_date?: string },
  anchorDate: string,
): RepeatDraft => {
  const base: RepeatDraft = {
    ...emptyRepeatDraft(),
    end_date: schedule.end_date ?? '',
    ends: schedule.end_date ? 'on' : 'never',
  }
  if (schedule.recurrence === undefined) {
    const weekdays = [...new Set(schedule.weekdays)].sort((x, y) => x - y)
    if (sameNumbers(weekdays, ALL_DAYS)) return { ...base, repeat: 'daily' }
    if (sameNumbers(weekdays, WORKWEEK)) return { ...base, repeat: 'weekdays' }
    return { ...base, interval: '1', repeat: 'custom', unit: 'week', weekdays }
  }
  const kept: RepeatDraft = { ...base, repeat: 'rule', rule: schedule.recurrence }
  const parsed = parseRecurrence(schedule.recurrence)
  if (!parsed.ok) return kept
  if (parsed.parts.count !== undefined && schedule.end_date) return kept
  const fields = fieldsOfRule(parsed.parts, anchorOf(anchorDate))
  if (!fields) return kept
  const counted =
    parsed.parts.count === undefined ? {} : { count: String(parsed.parts.count), ends: 'after' as const }
  const draft: RepeatDraft = { ...base, ...fields, ...counted }
  return buildRepeat(draft, anchorDate).recurrence === schedule.recurrence ? draft : kept
}

/** Whether a repeat's open slot stays due until the next one, as the server reads its rule. */
export const staysDue = (recurrence: string | undefined): boolean => {
  if (recurrence === undefined) return false
  const parsed = parseRecurrence(recurrence)
  return parsed.ok && isSparseRecurrence(parsed.parts)
}

const unitOf: Record<RecurrenceFreq, RepeatUnit> = {
  DAILY: 'day',
  MONTHLY: 'month',
  WEEKLY: 'week',
  YEARLY: 'year',
}

/**
 * The closest custom repeat to a rule the fields cannot show, for "Edit as custom": its unit,
 * interval, plain weekdays, where in the month it falls and how it ends. What the fields have no
 * room for (BYSETPOS, several days of the month, BYMONTH on a monthly rule) is dropped.
 */
export const customDraftOf = (draft: RepeatDraft): RepeatDraft => {
  const parsed = parseRecurrence(draft.rule)
  if (!parsed.ok) return { ...draft, repeat: 'custom' }
  const rule = parsed.parts
  const plain = rule.by_day.filter((day) => day.ordinal === undefined).map(isoOf)
  const [ordinal] = rule.by_day.flatMap((day) => (day.ordinal === undefined ? [] : [day.ordinal]))
  const until =
    rule.until !== undefined && (!draft.end_date || rule.until < draft.end_date) ? rule.until : draft.end_date
  return {
    ...draft,
    count: rule.count === undefined ? draft.count : String(rule.count),
    end_date: until,
    ends: rule.count !== undefined ? 'after' : until ? 'on' : 'never',
    interval: String(rule.interval),
    month_on: ordinal === undefined ? 'day' : ordinal < 0 ? 'last' : 'nth',
    repeat: 'custom',
    unit: unitOf[rule.freq],
    weekdays: plain.length > 0 ? [...new Set(plain)].sort((x, y) => x - y) : draft.weekdays,
  }
}

/** Custom… opened from a preset starts as that preset, so the fields show what was picked. */
export const customFromPreset = (draft: RepeatDraft, anchorDate: string): RepeatDraft => {
  const a = anchorOf(anchorDate)
  const custom = (patch: Partial<RepeatDraft>): RepeatDraft => ({
    ...draft,
    interval: '1',
    ...patch,
    repeat: 'custom',
  })
  switch (draft.repeat) {
    case 'daily':
      return custom({ unit: 'day' })
    case 'weekdays':
      return custom({ unit: 'week', weekdays: [...WORKWEEK] })
    case 'weekly':
      return custom({ unit: 'week', weekdays: [a.weekday] })
    case 'every_2_weeks':
      return custom({ interval: '2', unit: 'week', weekdays: [a.weekday] })
    case 'monthly_day':
      return custom({ month_on: 'day', unit: 'month' })
    case 'monthly_nth':
      return custom({ month_on: 'nth', unit: 'month' })
    case 'monthly_last':
      return custom({ month_on: 'last', unit: 'month' })
    case 'yearly':
      return custom({ unit: 'year' })
    case 'rule':
      return customDraftOf(draft)
    case 'custom':
      return draft
  }
}
