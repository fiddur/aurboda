import ical, { type DateWithTimeZone, type ParameterValue, type VEvent } from 'node-ical'
import { RRuleTemporal } from 'rrule-temporal'

/** One per occurrence, so it carries no text but its title: a copy of the feed has that text once for each. */
export interface CalendarEvent {
  /** The uid for a one-off event, `${uid}/${occurrence key}` for an occurrence of a series. */
  external_id: string
  summary: string
  start: Date
  end: Date | undefined
}

/** One per VEVENT component of the feed that is not cancelled. */
export interface CalendarRawEvent {
  external_id: string
  recorded_at: Date
  summary: string
  description: string | undefined
  location: string | undefined
  rrule: string | undefined
}

export interface FeedUid {
  recurring: boolean
  /** Set when the series was cut to its latest occurrences: stored occurrences before this are left alone. */
  complete_from: Date | undefined
}

export interface CalendarFeed {
  events: CalendarEvent[]
  raw_events: CalendarRawEvent[]
  /** Every VEVENT uid in the feed, cancelled ones included. */
  uids: Map<string, FeedUid>
  /** The uids of the events that cannot be read, about which the feed says nothing. */
  unreadable: Set<string>
  /** False when the text stops before the end of its last calendar: it then says nothing about what it lacks. */
  is_complete: boolean
  /**
   * What the feed still covers: the earliest end among its one-off events (cancelled included), since a published
   * window keeps an event that still reaches into it. A feed of series alone says nothing about its window.
   */
  covered_from: Date | undefined
}

export interface StoredCalendarEvent {
  external_id: string
  start_time: Date
  end_time: Date | null
}

type Component = Pick<
  VEvent,
  | 'datetype'
  | 'description'
  | 'end'
  | 'exdate'
  | 'location'
  | 'recurrenceid'
  | 'rrule'
  | 'start'
  | 'status'
  | 'summary'
  | 'uid'
> & { rdate?: unknown }

interface Span {
  start: Date
  end: Date | undefined
  all_day: boolean
}

/** An occurrence before any override: where the series puts it. */
interface Original {
  start: Date
  all_day: boolean
  /** Its calendar date (YYYY-MM-DD) in the event's own zone, which a date-only EXDATE or RECURRENCE-ID names. */
  day: string
}

interface ParsedUid extends Pick<CalendarFeed, 'events' | 'raw_events'> {
  uid: string
  covered_from: Date | undefined
  feed_uid: FeedUid
}

interface ParseLimits {
  now: Date
  assertInTime: () => void
}

const DAY_MS = 24 * 60 * 60 * 1000
const HORIZON_DAYS = 366
const RETRY_DAYS = 366
const MAX_ITERATIONS = 50_000
/** Bounds one search to about a second or two: a rule that lists every second of a day costs far more per iteration. */
const MAX_CANDIDATE_EVALUATIONS = 100_000
const MAX_OCCURRENCES_PER_SERIES = 5_000
const MAX_EVENTS_PER_FEED = 50_000
/** What the ids and titles of all events may add up to, a series' own counted once per occurrence. */
const MAX_REPEATED_TEXT = 25_000_000
const MAX_PARSE_MS = 10_000
/** A part is read event by event when node-ical fails on it, and the time is checked between parts. */
const EVENTS_PER_PART = 200

const SEARCH_EXHAUSTED = /^Maximum iterations \(\d+\) exceeded/
const OCCURRENCE_KEY = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}\.\d{3}Z)?$/

const assertEventCount = (count: number): void => {
  if (count > MAX_EVENTS_PER_FEED) {
    throw new Error(`The calendar expands to more than ${MAX_EVENTS_PER_FEED.toLocaleString('en-US')} events`)
  }
}

const assertTextLength = (length: number): void => {
  if (length > MAX_REPEATED_TEXT) {
    throw new Error('The titles and ids of the expanded calendar are too long')
  }
}

const textLength = (events: { external_id: string; summary: string }[]): number =>
  events.reduce((length, { external_id, summary }) => length + external_id.length + summary.length, 0)

const plusDays = (date: Date, days: number): Date => new Date(date.getTime() + days * DAY_MS)

const textOf = (value: unknown): string | undefined => {
  const text = typeof value === 'object' && value !== null && 'val' in value ? value.val : value
  return typeof text === 'string' ? text : undefined
}

const dateOf = (value: unknown): Date | undefined => {
  const date = value instanceof Date ? value : new Date(String(value))
  return Number.isNaN(date.getTime()) ? undefined : date
}

/** node-ical builds a date-only value as midnight in the server's own zone, hence the local getters. */
const calendarDay = (date: Date): Date =>
  new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()))

const spanOf = (component: Component): Span | undefined => {
  const start = dateOf(component.start)
  if (!start) return undefined
  const end = component.end === undefined ? undefined : dateOf(component.end)
  if (component.datetype !== 'date' && component.start.dateOnly !== true) {
    return { all_day: false, end, start }
  }
  const day = calendarDay(start)
  const nextDay = plusDays(day, 1)
  const lastDay = end ? calendarDay(end) : nextDay
  return { all_day: true, end: lastDay > nextDay ? lastDay : nextDay, start: day }
}

const isCancelled = (component: Component): boolean => textOf(component.status)?.toUpperCase() === 'CANCELLED'

const dateKeyOf = (start: Date): string => start.toISOString().slice(0, 10)

const occurrenceKey = (start: Date, allDay: boolean): string =>
  allDay ? dateKeyOf(start) : start.toISOString()

const attempt = <T>(parse: () => T): T | undefined => {
  try {
    return parse()
  } catch {
    return undefined
  }
}

const allDayOriginal = (start: Date): Original => ({ all_day: true, day: dateKeyOf(start), start })

const timedOriginal = (zoned: Temporal.ZonedDateTime): Original => ({
  all_day: false,
  day: zoned.toPlainDate().toString(),
  start: new Date(zoned.epochMilliseconds),
})

const inZone = (instant: Date, zone: string | undefined): Original => {
  const temporal = Temporal.Instant.fromEpochMilliseconds(instant.getTime())
  const zoned = zone === undefined ? undefined : attempt(() => temporal.toZonedDateTimeISO(zone))
  return timedOriginal(zoned ?? temporal.toZonedDateTimeISO('UTC'))
}

const isDate = (value: unknown): value is Date => value instanceof Date && !Number.isNaN(value.getTime())

/** The calendar date an EXDATE or RECURRENCE-ID names, a timed one in its own zone. */
const namedDay = (date: DateWithTimeZone): string =>
  date.dateOnly === true ? dateKeyOf(calendarDay(date)) : inZone(date, date.tz).day

/**
 * The occurrence of `series` that an override replaces. Exchange names the days of an all-day series by their
 * midnight in a zone.
 */
const recurrenceIdOf = (override: Component, series: Component): Original | undefined => {
  const id = override.recurrenceid
  if (!isDate(id)) return undefined
  const isAllDaySeries = series.recurrenceid === undefined && spanOf(series)?.all_day === true
  return id.dateOnly === true || isAllDaySeries
    ? allDayOriginal(new Date(`${namedDay(id)}T00:00:00Z`))
    : inZone(id, series.start.tz)
}

const exclusionTest = (component: Component): ((original: Original) => boolean) => {
  const exdate = component.exdate ?? {}
  const days = new Set(Object.values(exdate).filter(isDate).map(namedDay))
  return ({ all_day, day, start }) =>
    exdate[start.toISOString()] !== undefined || (all_day ? days.has(day) : exdate[day]?.dateOnly === true)
}

const parseRdate = (
  value: string,
  tzid: string | undefined,
  seriesZone: string | undefined,
): Original | undefined => {
  if (/^\d{8}$/.test(value)) {
    const day = attempt(() => Temporal.PlainDate.from(value).toZonedDateTime('UTC'))
    return day && allDayOriginal(new Date(day.epochMilliseconds))
  }
  if (!/^\d{8}T\d{6}Z?$/.test(value)) return undefined
  if (value.endsWith('Z')) {
    const instant = attempt(() => Temporal.Instant.from(value))
    return instant && inZone(new Date(instant.epochMilliseconds), seriesZone)
  }
  const local = attempt(() => Temporal.PlainDateTime.from(value))
  if (!local) return undefined
  for (const zone of [tzid, seriesZone, 'UTC']) {
    const zoned = zone === undefined ? undefined : attempt(() => local.toZonedDateTime(zone))
    if (zoned) return timedOriginal(zoned)
  }
  return undefined
}

const rdateOriginals = (component: Component): Original[] => {
  const { rdate } = component
  if (rdate === undefined) return []
  const entries = (Array.isArray(rdate) ? rdate : [rdate]).map((entry: string | ParameterValue) => ({
    tzid: typeof entry === 'string' ? undefined : entry.params?.TZID?.replaceAll('"', ''),
    values: (textOf(entry) ?? '').split(','),
  }))
  assertEventCount(entries.reduce((count, { values }) => count + values.length, 0))
  return entries.flatMap(({ tzid, values }) =>
    values
      .map((value) => parseRdate(value.trim().split('/')[0], tzid, component.start.tz))
      .filter((original) => original !== undefined),
  )
}

type RuleSearch = { found: Temporal.ZonedDateTime[] } | { failed: 'exhausted' | 'unusable' }

/** The rule's occurrences from `from` to `to`: `exhausted` past the iteration limit, `unusable` on any other error. */
const searchRule = (rruleString: string, from: Date, to: Date): RuleSearch => {
  if (from > to) return { found: [] }
  try {
    const rule = new RRuleTemporal({
      maxCandidateEvaluations: MAX_CANDIDATE_EVALUATIONS,
      maxIterations: MAX_ITERATIONS,
      rruleString,
    })
    return { found: rule.between(from, to, true) }
  } catch (error) {
    const isExhausted = error instanceof Error && SEARCH_EXHAUSTED.test(error.message)
    return { failed: isExhausted ? 'exhausted' : 'unusable' }
  }
}

/** rrule-temporal ends the zone at the first colon of the line, so an offset (+02:00) goes without its own. */
const withReadableZone = (rruleString: string): string =>
  rruleString.replace(/^(DTSTART;TZID=[+-]\d\d):(\d\d:)/, '$1$2')

const ruleOriginals = (
  component: Component,
  span: Span,
  { now, assertInTime }: ParseLimits,
): { originals: Original[]; complete_from: Date | undefined } => {
  if (!component.rrule) return { complete_from: undefined, originals: [] }
  const rruleString = withReadableZone(component.rrule.toString())
  const horizon = plusDays(now, HORIZON_DAYS)
  const recent = plusDays(now, -RETRY_DAYS)
  const retryFrom = recent > span.start ? recent : span.start

  assertInTime()
  const whole = searchRule(rruleString, span.start, horizon)
  const isRetried = 'failed' in whole && whole.failed === 'exhausted'
  if (isRetried) assertInTime()
  const search = isRetried ? searchRule(rruleString, retryFrom, horizon) : whole
  if ('failed' in search) {
    console.warn(
      `The rule of calendar event ${component.uid} cannot be expanded; its occurrences are skipped`,
    )
    return { complete_from: horizon, originals: [] }
  }

  const { found } = search
  const originals = found
    .slice(-MAX_OCCURRENCES_PER_SERIES)
    .map((occurrence) =>
      span.all_day
        ? allDayOriginal(new Date(occurrence.toPlainDate().toZonedDateTime('UTC').epochMilliseconds))
        : timedOriginal(occurrence),
    )
  if (found.length > originals.length) return { complete_from: originals[0].start, originals }
  return { complete_from: isRetried ? retryFrom : undefined, originals }
}

const rawEventOf = (
  component: Component,
  external_id: string,
  summary: string | undefined,
): CalendarRawEvent[] => {
  const span = spanOf(component)
  if (!span || !summary || isCancelled(component)) return []
  return [
    {
      description: textOf(component.description),
      external_id,
      location: textOf(component.location),
      recorded_at: span.start,
      rrule: component.rrule?.toString(),
      summary,
    },
  ]
}

const parseOneOff = (component: Component): ParsedUid => {
  const { uid } = component
  const span = spanOf(component)
  const summary = textOf(component.summary)
  const events =
    span && summary && !isCancelled(component)
      ? [{ end: span.end, external_id: uid, start: span.start, summary }]
      : []
  return {
    covered_from: span?.end ?? span?.start,
    events,
    feed_uid: { complete_from: undefined, recurring: false },
    raw_events: rawEventOf(component, uid, summary),
    uid,
  }
}

const parseSeries = (component: VEvent, limits: ParseLimits): ParsedUid => {
  const { uid } = component
  const span = spanOf(component)
  const isMaster = component.recurrenceid === undefined
  const nothing: ParsedUid = {
    covered_from: undefined,
    events: [],
    feed_uid: { complete_from: undefined, recurring: true },
    raw_events: [],
    uid,
  }
  if (!span || (isMaster && isCancelled(component))) return nothing

  const summary = textOf(component.summary)
  const recurrences = (component.recurrences ?? {}) as Record<string, Component | undefined>
  const overrides = [...new Set(Object.values(recurrences))].filter((override) => override !== undefined)
  const duration = span.end && span.end.getTime() - span.start.getTime()

  const eventOf = (original: Original, override?: Component): CalendarEvent[] => {
    const source = override ?? component
    const own = override && spanOf(override)
    const start = own?.start ?? original.start
    const length = original.all_day ? Math.max(duration ?? DAY_MS, DAY_MS) : duration
    const title = textOf(source.summary) || summary
    if (!title) return []
    return [
      {
        end: own?.end ?? (length === undefined ? undefined : new Date(start.getTime() + length)),
        external_id: `${uid}/${occurrenceKey(original.start, original.all_day)}`,
        start,
        summary: title,
      },
    ]
  }

  const isExcluded = exclusionTest(component)
  const overridesByDay = new Map(
    overrides.flatMap((override) =>
      isDate(override.recurrenceid) ? [[namedDay(override.recurrenceid), override]] : [],
    ),
  )
  const overrideFor = ({ start, all_day, day }: Original): Component | undefined => {
    const byDay = all_day ? overridesByDay.get(day) : recurrences[day]
    const dayApplies = all_day || byDay?.recurrenceid?.dateOnly === true
    return recurrences[start.toISOString()] ?? (dayApplies ? byDay : undefined)
  }

  const dtstart = span.all_day ? allDayOriginal(span.start) : inZone(span.start, component.start.tz)
  const rule = ruleOriginals(component, span, limits)
  const originals = new Map(
    [...rule.originals, ...rdateOriginals(component), ...(isMaster && !component.rrule ? [dtstart] : [])].map(
      (original) => [occurrenceKey(original.start, original.all_day), original],
    ),
  )
  const occurrences = [...originals.values()].map((original) => ({
    original,
    override: overrideFor(original),
  }))
  const consumed = new Set(occurrences.map(({ override }) => override))
  const unmatched = overrides
    .filter((override) => !consumed.has(override))
    .flatMap((override) => {
      const original = recurrenceIdOf(override, component)
      return original ? [{ original, override }] : []
    })

  return {
    ...nothing,
    events: [...occurrences, ...unmatched]
      .filter(({ original, override }) => !isExcluded(original) && !(override && isCancelled(override)))
      .flatMap(({ original, override }) => eventOf(original, override)),
    feed_uid: { complete_from: rule.complete_from, recurring: true },
    raw_events: [
      ...(isMaster ? rawEventOf(component, uid, summary) : []),
      ...overrides.flatMap((override) => {
        const original = recurrenceIdOf(override, component)
        if (!original) return []
        const key = occurrenceKey(original.start, original.all_day)
        return rawEventOf(override, `${uid}/${key}`, textOf(override.summary) || summary)
      }),
    ],
  }
}

interface CalendarBlock {
  /** Its first time zone, which floating times are read in. */
  tzid?: string
}

/** What a feed has of one uid, as lines of ICS. */
interface EventGroup {
  uid: string
  /** The one it was first met in. */
  calendar: CalendarBlock
  masters: string[]
  overrides: string[]
}

interface OpenEvent {
  is_override: boolean
  lines: string[]
  uid: string | undefined
}

/** The only properties node-ical gets to see: it keeps any other under the name the feed gives it. */
const EVENT_PROPERTIES = new Set([
  'DESCRIPTION',
  'DTEND',
  'DTSTART',
  'DURATION',
  'EXDATE',
  'LOCATION',
  'RDATE',
  'RECURRENCE-ID',
  'RRULE',
  'SEQUENCE',
  'STATUS',
  'SUMMARY',
])

/** Set on an event with a rule, since node-ical drops a rule it cannot read and returns the event as a one-off. */
const RULE_MARK = 'HAS-RRULE'

/** A text value as node-ical reads it: stored events are found again by the uid it once gave. */
const unescaped = (value: string): string =>
  value
    .replaceAll('\\,', ',')
    .replaceAll('\\;', ';')
    .replaceAll(/\\n/gi, '\n')
    .replaceAll('\\\\', '\\')
    .replace(/^"(.*)"$/, '$1')

const readEventLine = (event: OpenEvent, line: string): void => {
  const name = /^[A-Z-]+(?=[;:])/i.exec(line)?.[0].toUpperCase()
  if (name === 'UID') event.uid ??= unescaped(line.slice(line.indexOf(':') + 1))
  if (name === undefined || !EVENT_PROPERTIES.has(name)) return
  event.is_override ||= name === 'RECURRENCE-ID'
  event.lines.push(name + line.slice(name.length))
  if (name === 'RRULE') event.lines.push(`X-${RULE_MARK}:yes`)
}

/**
 * The events of every calendar in the text by uid, where node-ical returns only the last of several calendars and
 * fails them all on one event it cannot read. An event's overrides are kept apart, to come after it: node-ical takes
 * an override with a rule for the series itself when it meets that one first. An event that is cut off is left out.
 */
const eventGroups = (icsText: string): { groups: EventGroup[]; is_complete: boolean } => {
  const groups = new Map<string, EventGroup>()
  /** The components the line is in, from the outermost. */
  let open: string[] = []
  let isComplete = false
  let calendar: CalendarBlock = {}
  let event: OpenEvent = { is_override: false, lines: [], uid: undefined }

  const closeEvent = ({ is_override, lines, uid }: OpenEvent): void => {
    if (!uid) return
    const group = groups.getOrInsertComputed(uid, () => ({ calendar, masters: [], overrides: [], uid }))
    const target = is_override ? group.overrides : group.masters
    target.push('BEGIN:VEVENT')
    for (const line of lines) target.push(line)
    target.push('END:VEVENT')
  }

  const begin = (component: string): void => {
    if (component === 'VCALENDAR') {
      open = []
      isComplete = false
      calendar = {}
    } else if (component === 'VEVENT') {
      open = []
      event = { is_override: false, lines: [], uid: undefined }
    }
    open.push(component)
  }

  const end = (component: string): void => {
    if (component === 'VCALENDAR') isComplete = true
    if (!open.includes(component)) return
    open = open.slice(0, open.lastIndexOf(component))
    if (component === 'VEVENT') closeEvent(event)
  }

  for (const line of icsText.replaceAll(/\r?\n[ \t]/g, '').split(/\r?\n/)) {
    const [, boundary, component] = /^(BEGIN|END):([\w-]+)\s*$/i.exec(line) ?? []
    if (boundary?.toUpperCase() === 'BEGIN') begin(component.toUpperCase())
    else if (boundary) end(component.toUpperCase())
    else if (open.at(-1) === 'VEVENT') readEventLine(event, line)
    else if (open.at(-1) === 'VTIMEZONE') calendar.tzid ??= /^TZID(?:;[^:]*)?:(.+)$/i.exec(line)?.[1]
  }
  return { groups: [...groups.values()], is_complete: isComplete }
}

const underUid = (lines: string[], uid: string): string[] =>
  lines.flatMap((line) => (line === 'BEGIN:VEVENT' ? [line, `UID:${uid}`] : [line]))

interface ReadPart {
  events: VEvent[]
  /** The uids of the events that node-ical fails on. */
  unreadable: string[]
}

const isRuleDropped = (component: VEvent): boolean => component[RULE_MARK] !== undefined && !component.rrule

/** The groups' events, read under a name of our own: node-ical's result is an object keyed by uid. */
const parseGroups = (groups: EventGroup[]): ReadPart => {
  const { tzid } = groups[0].calendar
  const components = ical.sync.parseICS(
    [
      'BEGIN:VCALENDAR',
      ...(tzid ? ['BEGIN:VTIMEZONE', `TZID:${tzid}`, 'END:VTIMEZONE'] : []),
      ...groups.flatMap(({ masters, overrides }, i) => underUid([...masters, ...overrides], `event-${i}`)),
      'END:VCALENDAR',
    ].join('\n'),
  )
  const events = groups.flatMap(({ uid }, i) => {
    const component = components[`event-${i}`]
    return component?.type === 'VEVENT' ? [{ ...component, uid }] : []
  })
  return {
    events: events.filter((component) => !isRuleDropped(component)),
    unreadable: events.filter(isRuleDropped).map(({ uid }) => uid),
  }
}

/** The groups in parts of one time zone each. */
const partsOf = (groups: EventGroup[]): EventGroup[][] =>
  [...Map.groupBy(groups, ({ calendar }) => calendar.tzid).values()].flatMap((sameZone) =>
    Array.from({ length: Math.ceil(sameZone.length / EVENTS_PER_PART) }, (_, i) =>
      sameZone.slice(i * EVENTS_PER_PART, (i + 1) * EVENTS_PER_PART),
    ),
  )

const readPart = (groups: EventGroup[]): ReadPart => {
  const read = attempt(() => parseGroups(groups))
  if (read) return read
  if (groups.length === 1) return { events: [], unreadable: [groups[0].uid] }
  const each = groups.map((group) => readPart([group]))
  return {
    events: each.flatMap((one) => one.events),
    unreadable: each.flatMap((one) => one.unreadable),
  }
}

const earliest = (dates: (Date | undefined)[]): Date | undefined =>
  dates.reduce((first, date) => (date && (!first || date < first) ? date : first), undefined)

const isSeries = (component: VEvent): boolean =>
  Boolean(component.rrule || component.rdate || component.recurrenceid || component.recurrences)

export const parseCalendarFeed = (
  icsText: string,
  now: Date,
  clock: () => number = () => performance.now(),
): CalendarFeed => {
  const deadline = clock() + MAX_PARSE_MS
  const assertInTime = (): void => {
    if (clock() > deadline) throw new Error('The calendar takes too long to expand')
  }
  if (!/BEGIN:VCALENDAR/i.test(icsText)) {
    throw new Error('The URL did not return a calendar (no VCALENDAR found)')
  }

  const parsed: ParsedUid[] = []
  let eventCount = 0
  let repeatedText = 0
  const unreadable: string[] = []
  const { groups, is_complete } = eventGroups(icsText)
  for (const part of partsOf(groups)) {
    assertInTime()
    const read = readPart(part)
    unreadable.push(...read.unreadable)
    for (const component of read.events) {
      const parsedUid = isSeries(component)
        ? parseSeries(component, { assertInTime, now })
        : parseOneOff(component)
      eventCount += parsedUid.events.length
      assertEventCount(eventCount)
      repeatedText += textLength(parsedUid.events) + textLength(parsedUid.raw_events)
      assertTextLength(repeatedText)
      parsed.push(parsedUid)
    }
  }

  if (unreadable.length > 0) {
    console.warn(
      `Skipped ${unreadable.length} calendar event(s) that cannot be read, the first of them ${unreadable[0]}`,
    )
  }

  return {
    covered_from: earliest(parsed.map(({ covered_from }) => covered_from)),
    events: parsed.flatMap(({ events }) => events),
    is_complete,
    raw_events: parsed.flatMap(({ raw_events }) => raw_events),
    uids: new Map(parsed.map(({ uid, feed_uid }) => [uid, feed_uid])),
    unreadable: new Set(unreadable),
  }
}

const splitOccurrenceId = (externalId: string): { uid: string; key: string } | undefined => {
  const slash = externalId.lastIndexOf('/')
  const key = externalId.slice(slash + 1)
  return slash > 0 && OCCURRENCE_KEY.test(key) ? { key, uid: externalId.slice(0, slash) } : undefined
}

/**
 * The stored events the feed says are gone. A published feed may cover only a recent window, so an event whose uid
 * the feed does not mention is only gone when it reaches into what the feed still covers. A whole calendar has no
 * such window, but one without any event reads the same as a broken answer, so it removes nothing. Neither does a
 * feed that was cut short.
 */
export const removedExternalIds = (
  stored: StoredCalendarEvent[],
  feed: CalendarFeed,
  isWholeCalendar = false,
): string[] => {
  if (!feed.is_complete) return []
  const present = new Set(feed.events.map(({ external_id }) => external_id))
  const mentionsAll = isWholeCalendar && feed.uids.size > 0
  const isRemoved = ({ external_id, start_time, end_time }: StoredCalendarEvent): boolean => {
    if (present.has(external_id)) return false
    if (feed.uids.has(external_id)) return true
    const occurrence = splitOccurrenceId(external_id)
    if (feed.unreadable.has(external_id) || (occurrence && feed.unreadable.has(occurrence.uid))) return false
    const series = occurrence && feed.uids.get(occurrence.uid)
    if (series) return !series.complete_from || new Date(occurrence.key) >= series.complete_from
    if (mentionsAll) return true
    return feed.covered_from !== undefined && (end_time ?? start_time) >= feed.covered_from
  }
  return stored.filter(isRemoved).map(({ external_id }) => external_id)
}
