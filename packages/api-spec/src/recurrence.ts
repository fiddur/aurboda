export const recurrenceFreqs = ['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY'] as const

export type RecurrenceFreq = (typeof recurrenceFreqs)[number]

export const recurrenceWeekdays = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] as const

export type RecurrenceWeekday = (typeof recurrenceWeekdays)[number]

export interface RecurrenceDay {
  weekday: RecurrenceWeekday
  ordinal?: number
}

export interface RecurrenceParts {
  freq: RecurrenceFreq
  interval: number
  by_day: RecurrenceDay[]
  by_month_day: number[]
  by_month: number[]
  by_set_pos: number[]
  wkst?: RecurrenceWeekday
  count?: number
  /** The last day (YYYY-MM-DD) the rule may fall on. */
  until?: string
}

export type RecurrenceParseResult = { ok: true; parts: RecurrenceParts } | { ok: false; error: string }

export const RECURRENCE_INTERVAL_MAX = 999
export const RECURRENCE_COUNT_MAX = 9999

const supportedParts = [
  'FREQ',
  'INTERVAL',
  'BYDAY',
  'BYMONTHDAY',
  'BYMONTH',
  'BYSETPOS',
  'WKST',
  'COUNT',
  'UNTIL',
] as const

type SupportedPart = (typeof supportedParts)[number]

const unsupportedParts: Record<string, string> = {
  BYHOUR: 'BYHOUR is not supported: the schedule\'s "times" set the times of day',
  BYMINUTE: 'BYMINUTE is not supported: the schedule\'s "times" set the times of day',
  BYSECOND: 'BYSECOND is not supported: the schedule\'s "times" set the times of day',
  BYWEEKNO: 'BYWEEKNO is not supported',
  BYYEARDAY: 'BYYEARDAY is not supported',
  DTSTART: 'DTSTART is not part of a recurrence: the schedule\'s "start_date" is its start',
  EXDATE: 'EXDATE is not supported: skip a single check-in instead',
  RDATE: 'RDATE is not supported',
  RSCALE: 'RSCALE is not supported',
  SKIP: 'SKIP is not supported',
}

const isSupportedPart = (name: string): name is SupportedPart =>
  (supportedParts as readonly string[]).includes(name)

const isWeekday = (value: string): value is RecurrenceWeekday =>
  (recurrenceWeekdays as readonly string[]).includes(value)

const isFreq = (value: string): value is RecurrenceFreq =>
  (recurrenceFreqs as readonly string[]).includes(value)

const RECURRENCE_ERROR = 'RecurrenceError'

const fail = (message: string): never => {
  const error = new Error(message)
  error.name = RECURRENCE_ERROR
  throw error
}

const integer = (part: string, value: string): number => {
  if (!/^[+-]?\d{1,4}$/.test(value)) fail(`${part} must be a whole number, not "${value}"`)
  return Number(value)
}

const inRange = (part: string, value: number, min: number, max: number): number => {
  if (value < min || value > max) fail(`${part} must be from ${min} to ${max}, not ${value}`)
  return value
}

const signedInRange = (part: string, value: number, max: number): number => {
  if (value === 0 || value < -max || value > max) {
    fail(`${part} must be from 1 to ${max} or from -${max} to -1, not ${value}`)
  }
  return value
}

const list = (part: string, value: string): string[] => {
  const items = value.split(',')
  if (items.some((item) => item === '')) fail(`${part} has an empty value`)
  if (new Set(items).size !== items.length) fail(`${part} repeats a value`)
  return items
}

const numberList = (part: string, value: string, check: (n: number) => number): number[] =>
  list(part, value).map((item) => check(integer(part, item)))

const dayRe = /^([+-]?\d{1,2})?([A-Z]{2})$/

const parseDay = (item: string): RecurrenceDay => {
  const match = dayRe.exec(item)
  if (!match || !isWeekday(match[2]!)) {
    return fail(`BYDAY has "${item}", not a weekday (MO to SU, e.g. 2TU or -1FR)`)
  }
  const weekday = match[2] as RecurrenceWeekday
  return match[1] === undefined ? { weekday } : { ordinal: Number(match[1]), weekday }
}

const isValidDate = (year: number, month: number, day: number): boolean => {
  const date = new Date(Date.UTC(year, month - 1, day))
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

const parseUntil = (value: string): string => {
  if (/^\d{8}T/.test(value)) fail('UNTIL must be a date (YYYYMMDD) without a time')
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value)
  if (!match || !isValidDate(Number(match[1]), Number(match[2]), Number(match[3]))) {
    fail(`UNTIL must be a date (YYYYMMDD), not "${value}"`)
  }
  return `${match![1]}-${match![2]}-${match![3]}`
}

const splitParts = (rule: string): Map<string, string> => {
  const text = rule.trim().replace(/^RRULE:/i, '')
  if (/[\r\n]/.test(text)) fail('A recurrence is one RRULE line, without DTSTART or other lines')
  if (text === '') fail('The recurrence is empty')
  const segments = text.split(';')
  if (segments.at(-1) === '') segments.pop()
  const parts = new Map<string, string>()
  for (const segment of segments) {
    const at = segment.indexOf('=')
    if (at <= 0) fail(`"${segment}" is not a NAME=VALUE part`)
    const name = segment.slice(0, at).trim().toUpperCase()
    const value = segment
      .slice(at + 1)
      .trim()
      .toUpperCase()
    if (unsupportedParts[name]) fail(unsupportedParts[name])
    if (!isSupportedPart(name)) fail(`${name} is not a recurrence part`)
    if (parts.has(name)) fail(`${name} is given twice`)
    if (value === '') fail(`${name} has no value`)
    parts.set(name, value)
  }
  return parts
}

const parseFreq = (value: string | undefined): RecurrenceFreq => {
  if (value === undefined) return fail('FREQ is required (DAILY, WEEKLY, MONTHLY or YEARLY)')
  if (['HOURLY', 'MINUTELY', 'SECONDLY'].includes(value)) {
    fail(`FREQ=${value} is not supported: the schedule's "times" set the times of day`)
  }
  if (!isFreq(value)) fail(`FREQ must be DAILY, WEEKLY, MONTHLY or YEARLY, not "${value}"`)
  return value as RecurrenceFreq
}

const parseByDay = (freq: RecurrenceFreq, value: string): RecurrenceDay[] => {
  const days = list('BYDAY', value).map(parseDay)
  for (const day of days) {
    if (day.ordinal === undefined) continue
    if (freq !== 'MONTHLY' && freq !== 'YEARLY') {
      fail(`BYDAY with an ordinal (${day.ordinal}${day.weekday}) needs FREQ=MONTHLY or YEARLY`)
    }
    signedInRange('A BYDAY ordinal', day.ordinal, freq === 'MONTHLY' ? 5 : 53)
  }
  return days
}

const weekdayIndex = (weekday: RecurrenceWeekday): number => recurrenceWeekdays.indexOf(weekday)

const byDayOrder = (a: RecurrenceDay, b: RecurrenceDay): number =>
  weekdayIndex(a.weekday) - weekdayIndex(b.weekday) || (a.ordinal ?? 0) - (b.ordinal ?? 0)

const ascending = (a: number, b: number): number => a - b

const checkCombination = (freq: RecurrenceFreq, raw: Map<string, string>): void => {
  if (raw.has('COUNT') && raw.has('UNTIL')) fail('Give COUNT or UNTIL, not both')
  if (raw.has('BYMONTHDAY') && freq === 'WEEKLY') fail('BYMONTHDAY does not go with FREQ=WEEKLY')
  if (raw.has('BYSETPOS') && !raw.has('BYDAY') && !raw.has('BYMONTHDAY') && !raw.has('BYMONTH')) {
    fail('BYSETPOS needs another BY part (BYDAY, BYMONTHDAY or BYMONTH) to pick from')
  }
}

const sortedNumbers = (part: string, value: string | undefined, check: (n: number) => number): number[] =>
  value === undefined ? [] : numberList(part, value, check).sort(ascending)

const partsOf = (rule: string): RecurrenceParts => {
  const raw = splitParts(rule)
  const freq = parseFreq(raw.get('FREQ'))
  checkCombination(freq, raw)
  const byDay = raw.get('BYDAY')
  const interval = raw.get('INTERVAL')
  const wkst = raw.get('WKST')
  if (wkst !== undefined && !isWeekday(wkst)) fail(`WKST must be a weekday (MO to SU), not "${wkst}"`)
  const parts: RecurrenceParts = {
    by_day: byDay === undefined ? [] : parseByDay(freq, byDay).sort(byDayOrder),
    by_month: sortedNumbers('BYMONTH', raw.get('BYMONTH'), (n) => inRange('BYMONTH', n, 1, 12)),
    by_month_day: sortedNumbers('BYMONTHDAY', raw.get('BYMONTHDAY'), (n) =>
      signedInRange('BYMONTHDAY', n, 31),
    ),
    by_set_pos: sortedNumbers('BYSETPOS', raw.get('BYSETPOS'), (n) => signedInRange('BYSETPOS', n, 366)),
    freq,
    interval:
      interval === undefined
        ? 1
        : inRange('INTERVAL', integer('INTERVAL', interval), 1, RECURRENCE_INTERVAL_MAX),
  }
  if (wkst !== undefined) parts.wkst = wkst as RecurrenceWeekday
  const count = raw.get('COUNT')
  if (count !== undefined) parts.count = inRange('COUNT', integer('COUNT', count), 1, RECURRENCE_COUNT_MAX)
  const until = raw.get('UNTIL')
  if (until !== undefined) parts.until = parseUntil(until)
  return parts
}

/**
 * Reads an RFC 5545 RRULE (with or without the `RRULE:` prefix) in the subset a check-in schedule
 * supports: the rule picks days, so FREQ is DAILY to YEARLY and there is no BYHOUR, BYMINUTE or
 * BYSECOND; UNTIL is a date.
 */
export const parseRecurrence = (rule: string): RecurrenceParseResult => {
  try {
    return { ok: true, parts: partsOf(rule) }
  } catch (error) {
    if (error instanceof Error && error.name === RECURRENCE_ERROR) return { error: error.message, ok: false }
    throw error
  }
}

const formatDay = (day: RecurrenceDay): string => `${day.ordinal ?? ''}${day.weekday}`

/** The canonical RRULE of `parts`: upper case, without `RRULE:`, its parts and values in a fixed order. */
export const formatRecurrence = (parts: RecurrenceParts): string => {
  const out = [`FREQ=${parts.freq}`]
  if (parts.interval > 1) out.push(`INTERVAL=${parts.interval}`)
  if (parts.by_month.length > 0) out.push(`BYMONTH=${[...parts.by_month].sort(ascending).join(',')}`)
  if (parts.by_month_day.length > 0) {
    out.push(`BYMONTHDAY=${[...parts.by_month_day].sort(ascending).join(',')}`)
  }
  if (parts.by_day.length > 0) {
    out.push(`BYDAY=${[...parts.by_day].sort(byDayOrder).map(formatDay).join(',')}`)
  }
  if (parts.by_set_pos.length > 0) out.push(`BYSETPOS=${[...parts.by_set_pos].sort(ascending).join(',')}`)
  if (parts.wkst !== undefined) out.push(`WKST=${parts.wkst}`)
  if (parts.count !== undefined) out.push(`COUNT=${parts.count}`)
  if (parts.until !== undefined) out.push(`UNTIL=${parts.until.replaceAll('-', '')}`)
  return out.join(';')
}

/** The canonical form of a valid rule; an invalid one is returned as it is. */
export const canonicalRecurrence = (rule: string): string => {
  const parsed = parseRecurrence(rule)
  return parsed.ok ? formatRecurrence(parsed.parts) : rule
}

/**
 * Whether a rule's occurrences are far enough apart that an open slot stays due until the next one:
 * an INTERVAL above 1, or a monthly or yearly rule.
 */
export const isSparseRecurrence = (parts: Pick<RecurrenceParts, 'freq' | 'interval'>): boolean =>
  parts.interval > 1 || parts.freq === 'MONTHLY' || parts.freq === 'YEARLY'

export const recurrenceWeekdayNames: Record<RecurrenceWeekday, string> = {
  FR: 'Friday',
  MO: 'Monday',
  SA: 'Saturday',
  SU: 'Sunday',
  TH: 'Thursday',
  TU: 'Tuesday',
  WE: 'Wednesday',
}

export const recurrenceMonthNames = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const

const ordinalWords: Record<number, string> = { 1: 'first', 2: 'second', 3: 'third', 4: 'fourth', 5: 'fifth' }

const numberSuffix = (n: number): string => {
  const tens = n % 100
  if (tens >= 11 && tens <= 13) return `${n}th`
  return `${n}${{ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th'}`
}

/** "first", "second", … "last", "second to last", "20th", "3rd to last". */
export const ordinalWord = (n: number): string => {
  if (n > 0) return ordinalWords[n] ?? numberSuffix(n)
  if (n === -1) return 'last'
  return `${ordinalWords[-n] ?? numberSuffix(-n)} to last`
}

const joinAnd = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`

const joinOr = (items: readonly string[]): string =>
  items.length <= 1 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} or ${items.at(-1)}`

/** "1 June 2027" for 2027-06-01. */
export const formatLongDate = (date: string): string => {
  const [year, month, day] = date.split('-').map(Number)
  return `${day} ${recurrenceMonthNames[month! - 1]} ${year}`
}

const workweek: readonly RecurrenceWeekday[] = ['MO', 'TU', 'WE', 'TH', 'FR']

const isWorkweek = (days: readonly RecurrenceDay[]): boolean =>
  days.length === 5 && days.every((day) => day.ordinal === undefined && workweek.includes(day.weekday))

const unit: Record<RecurrenceFreq, string> = {
  DAILY: 'day',
  MONTHLY: 'month',
  WEEKLY: 'week',
  YEARLY: 'year',
}

const every = (parts: RecurrenceParts): string => {
  if (parts.interval > 1) return `Every ${parts.interval} ${unit[parts.freq]}s`
  return { DAILY: 'Every day', MONTHLY: 'Monthly', WEEKLY: 'Weekly', YEARLY: 'Yearly' }[parts.freq]
}

const dayName = (day: RecurrenceDay): string =>
  day.ordinal === undefined
    ? recurrenceWeekdayNames[day.weekday]
    : `the ${ordinalWord(day.ordinal)} ${recurrenceWeekdayNames[day.weekday]}`

const monthDayName = (day: number): string => (day > 0 ? String(day) : `the ${ordinalWord(day)}`)

const monthDays = (days: readonly number[]): string => {
  if (days.length === 1 && days[0]! < 0) return `the ${ordinalWord(days[0]!)} day`
  return `${days.length === 1 ? 'day' : 'days'} ${joinAnd(days.map(monthDayName))}`
}

const months = (numbers: readonly number[]): string =>
  joinAnd(numbers.map((n) => recurrenceMonthNames[n - 1]!))

const startParts = (startDate: string | undefined) => {
  if (startDate === undefined) return undefined
  const [year, month, day] = startDate.split('-').map(Number)
  const weekday = recurrenceWeekdays[(new Date(Date.UTC(year!, month! - 1, day!)).getUTCDay() + 6) % 7]!
  return { day: day!, month: month!, weekday }
}

const daysPhrase = (days: readonly RecurrenceDay[]): string => {
  const names = joinAnd(days.map(dayName))
  return days.every((day) => day.ordinal === undefined) ? `every ${names}` : names
}

const describeDailyOrWeekly = (parts: RecurrenceParts, start: ReturnType<typeof startParts>): string => {
  const base = every(parts)
  const { by_day: byDay, freq } = parts
  if (isWorkweek(byDay) && parts.interval === 1) return 'Every weekday'
  if (byDay.length > 0) {
    const names = joinAnd(byDay.map(dayName))
    if (freq === 'DAILY' && parts.interval === 1) return `Every ${names}`
    return `${base}${freq === 'DAILY' ? ',' : ''} on ${names}`
  }
  if (freq === 'WEEKLY' && start) return `${base} on ${recurrenceWeekdayNames[start.weekday]}`
  return base
}

const describeMonthly = (parts: RecurrenceParts, start: ReturnType<typeof startParts>): string => {
  const base = every(parts)
  const { by_day: byDay, by_month: byMonth, by_month_day: byMonthDay } = parts
  const inMonths = byMonth.length > 0 ? ` in ${months(byMonth)}` : ''
  if (byMonthDay.length > 0 && byDay.length > 0) {
    return `${base} on ${monthDays(byMonthDay)} when it is ${joinOr(byDay.map(dayName))}${inMonths}`
  }
  if (byMonthDay.length > 0) return `${base} on ${monthDays(byMonthDay)}${inMonths}`
  if (byDay.length > 0) return `${base} on ${daysPhrase(byDay)}${inMonths}`
  if (start) return `${base} on day ${start.day}${inMonths}`
  return `${base}${inMonths}`
}

const describeYearly = (parts: RecurrenceParts, start: ReturnType<typeof startParts>): string => {
  const base = every(parts)
  const { by_day: byDay, by_month: byMonth, by_month_day: byMonthDay } = parts
  const ofMonths = byMonth.length > 0 ? ` of ${months(byMonth)}` : ' of the year'
  if (byDay.length > 0) {
    const plain = byDay.every((day) => day.ordinal === undefined)
    const where = plain ? (byMonth.length > 0 ? ` in ${months(byMonth)}` : '') : ofMonths
    const filter = byMonthDay.length > 0 ? `, when it is ${monthDays(byMonthDay)}` : ''
    return `${base} on ${daysPhrase(byDay)}${where}${filter}`
  }
  if (byMonthDay.length > 0) {
    if (byMonth.length === 0) return `${base} on ${monthDays(byMonthDay)} of every month`
    if (byMonthDay.length === 1 && byMonthDay[0]! > 0 && byMonth.length === 1) {
      return `${base} on ${byMonthDay[0]} ${recurrenceMonthNames[byMonth[0]! - 1]}`
    }
    return `${base} on ${monthDays(byMonthDay)} of ${months(byMonth)}`
  }
  if (byMonth.length > 0) {
    if (!start) return `${base} in ${months(byMonth)}`
    if (byMonth.length === 1) return `${base} on ${start.day} ${recurrenceMonthNames[byMonth[0]! - 1]}`
    return `${base} on day ${start.day} of ${months(byMonth)}`
  }
  if (start) return `${base} on ${start.day} ${recurrenceMonthNames[start.month - 1]}`
  return base
}

const describeBase = (parts: RecurrenceParts, startDate: string | undefined): string => {
  const start = startParts(startDate)
  if (parts.freq === 'MONTHLY') return describeMonthly(parts, start)
  if (parts.freq === 'YEARLY') return describeYearly(parts, start)
  return describeDailyOrWeekly(parts, start)
}

const setPosPhrase = (parts: RecurrenceParts): string => {
  if (parts.by_set_pos.length === 0) return ''
  const which = joinAnd(parts.by_set_pos.map(ordinalWord))
  return `, only the ${which} of those each ${unit[parts.freq]}`
}

const endPhrase = (parts: RecurrenceParts): string => {
  if (parts.count !== undefined) return parts.count === 1 ? ', once' : `, ${parts.count} times`
  if (parts.until !== undefined) return `, until ${formatLongDate(parts.until)}`
  return ''
}

/**
 * The rule in plain English, e.g. "Every 2 weeks on Monday", "Monthly on the last Friday", "Monthly
 * on day 1, 6 times". `startDate` (YYYY-MM-DD, the rule's start) fills in what the rule takes from
 * it, such as the weekday of a weekly rule without BYDAY.
 */
export const describeRecurrence = (parts: RecurrenceParts, startDate?: string): string => {
  const { days, end } = recurrencePhrases(parts, startDate)
  return `${days}${end}`
}

/**
 * `describeRecurrence` in two parts, so times can go between them: the days ("Monthly on day 1")
 * and the end (", 6 times", ", until 1 June 2027", or empty).
 */
export const recurrencePhrases = (
  parts: RecurrenceParts,
  startDate?: string,
): { days: string; end: string } => ({
  days: `${describeBase(parts, startDate)}${setPosPhrase(parts)}`,
  end: endPhrase(parts),
})

const weekdaysPhrase = (weekdays: readonly number[]): string => {
  const days = [...new Set(weekdays)].sort(ascending)
  if (days.length === recurrenceWeekdays.length) return 'Every day'
  const byDay = days.map((day) => ({ weekday: recurrenceWeekdays[day - 1]! }))
  return describeDailyOrWeekly(
    { by_day: byDay, by_month: [], by_month_day: [], by_set_pos: [], freq: 'DAILY', interval: 1 },
    undefined,
  )
}

const timesPhrase = (times: readonly string[]): string => joinAnd([...new Set(times)].sort())

export interface DescribableSchedule {
  end_date?: string
  recurrence?: string
  start_date?: string
  times: readonly string[]
  weekdays?: readonly number[]
}

/**
 * A schedule in plain English: "Every 2 weeks on Monday at 08:00, from 7 December 2026", "Every
 * weekday at 07:30 and 21:00". Without a (valid) `recurrence` it reads `weekdays`.
 */
export const describeSchedule = (schedule: DescribableSchedule): string => {
  const parsed = schedule.recurrence === undefined ? undefined : parseRecurrence(schedule.recurrence)
  const { days, end: ends } = parsed?.ok
    ? recurrencePhrases(parsed.parts, schedule.start_date)
    : { days: weekdaysPhrase(schedule.weekdays ?? [1, 2, 3, 4, 5, 6, 7]), end: '' }
  const from = schedule.start_date === undefined ? '' : `, from ${formatLongDate(schedule.start_date)}`
  const until = schedule.end_date === undefined ? '' : `, until ${formatLongDate(schedule.end_date)}`
  return `${days} at ${timesPhrase(schedule.times)}${ends}${from}${until}`
}
