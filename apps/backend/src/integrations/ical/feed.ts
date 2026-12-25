import ical from 'node-ical'
import { RRuleTemporal } from 'rrule-temporal'

export interface CalendarEvent {
  /** The uid for a one-off event, `${uid}/${occurrence key}` for an occurrence of a series. */
  external_id: string
  uid: string
  summary: string
  start: Date
  end: Date | undefined
  description: string | undefined
  location: string | undefined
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
  /** Earliest start among the one-off events (cancelled included); without any, among the series' DTSTARTs. */
  feed_start: Date | undefined
}

export interface StoredCalendarEvent {
  external_id: string
  start_time: Date
}

type Component = Pick<
  ical.VEvent,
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
  start: Date | undefined
  feed_uid: FeedUid
}

const DAY_MS = 24 * 60 * 60 * 1000
const HORIZON_DAYS = 366
const RETRY_DAYS = 366
const MAX_ITERATIONS = 50_000
const MAX_OCCURRENCES_PER_SERIES = 5_000

const SEARCH_EXHAUSTED = /^Maximum iterations \(\d+\) exceeded/
const OCCURRENCE_KEY = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}:\d{2}\.\d{3}Z)?$/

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

/** The occurrence an override replaces, `zone` being that of its series. */
const recurrenceIdOf = (override: Component, zone: string | undefined): Original | undefined => {
  const id = override.recurrenceid
  if (!(id instanceof Date) || Number.isNaN(id.getTime())) return undefined
  return id.dateOnly === true ? allDayOriginal(calendarDay(id)) : inZone(id, zone)
}

const isExcluded = (component: Component, { start, day }: Original): boolean =>
  component.exdate?.[start.toISOString()] !== undefined || component.exdate?.[day]?.dateOnly === true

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
  return (Array.isArray(rdate) ? rdate : [rdate]).flatMap((entry: string | ical.ParameterValue) => {
    const tzid = typeof entry === 'string' ? undefined : entry.params?.TZID?.replaceAll('"', '')
    return (textOf(entry) ?? '')
      .split(',')
      .map((value) => parseRdate(value.trim().split('/')[0], tzid, component.start.tz))
      .filter((original) => original !== undefined)
  })
}

/** The rule's occurrences from `from` to `to`, or undefined when the search is cut off by its iteration limit. */
const searchRule = (rruleString: string, from: Date, to: Date): Temporal.ZonedDateTime[] | undefined => {
  if (from > to) return []
  try {
    return new RRuleTemporal({ maxIterations: MAX_ITERATIONS, rruleString }).between(from, to, true)
  } catch (error) {
    if (error instanceof Error && SEARCH_EXHAUSTED.test(error.message)) return undefined
    throw error
  }
}

const ruleOriginals = (
  component: Component,
  span: Span,
  now: Date,
): { originals: Original[]; complete_from: Date | undefined } => {
  if (!component.rrule) return { complete_from: undefined, originals: [] }
  const rruleString = component.rrule.toString()
  const horizon = plusDays(now, HORIZON_DAYS)
  const recent = plusDays(now, -RETRY_DAYS)
  const retryFrom = recent > span.start ? recent : span.start

  const all = searchRule(rruleString, span.start, horizon)
  const found = all ?? searchRule(rruleString, retryFrom, horizon)
  if (!found) {
    console.warn(`Calendar event ${component.uid} recurs too often to expand; its occurrences are skipped`)
    return { complete_from: horizon, originals: [] }
  }

  const originals = found
    .slice(-MAX_OCCURRENCES_PER_SERIES)
    .map((occurrence) =>
      span.all_day
        ? allDayOriginal(new Date(occurrence.toPlainDate().toZonedDateTime('UTC').epochMilliseconds))
        : timedOriginal(occurrence),
    )
  if (found.length > originals.length) return { complete_from: originals[0].start, originals }
  return { complete_from: all ? undefined : retryFrom, originals }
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
      ? [
          {
            description: textOf(component.description),
            end: span.end,
            external_id: uid,
            location: textOf(component.location),
            start: span.start,
            summary,
            uid,
          },
        ]
      : []
  return {
    events,
    feed_uid: { complete_from: undefined, recurring: false },
    raw_events: rawEventOf(component, uid, summary),
    start: span?.start,
    uid,
  }
}

const parseSeries = (component: ical.VEvent, now: Date): ParsedUid => {
  const { uid } = component
  const span = spanOf(component)
  const isMaster = component.recurrenceid === undefined
  const nothing: ParsedUid = {
    events: [],
    feed_uid: { complete_from: undefined, recurring: true },
    raw_events: [],
    start: span?.start,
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
        description: textOf(source.description),
        end: own?.end ?? (length === undefined ? undefined : new Date(start.getTime() + length)),
        external_id: `${uid}/${occurrenceKey(original.start, original.all_day)}`,
        location: textOf(source.location),
        start,
        summary: title,
        uid,
      },
    ]
  }

  const overrideFor = ({ start, all_day, day }: Original): Component | undefined => {
    const byDate = recurrences[day]
    const dateApplies = all_day || byDate?.recurrenceid?.dateOnly === true
    return recurrences[start.toISOString()] ?? (dateApplies ? byDate : undefined)
  }

  const zone = component.start.tz
  const dtstart = span.all_day ? allDayOriginal(span.start) : inZone(span.start, zone)
  const rule = ruleOriginals(component, span, now)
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
      const original = recurrenceIdOf(override, zone)
      return original ? [{ original, override }] : []
    })

  return {
    ...nothing,
    events: [...occurrences, ...unmatched]
      .filter(
        ({ original, override }) => !isExcluded(component, original) && !(override && isCancelled(override)),
      )
      .flatMap(({ original, override }) => eventOf(original, override)),
    feed_uid: { complete_from: rule.complete_from, recurring: true },
    raw_events: [
      ...(isMaster ? rawEventOf(component, uid, summary) : []),
      ...overrides.flatMap((override) => {
        const original = recurrenceIdOf(override, zone)
        if (!original) return []
        const key = occurrenceKey(original.start, original.all_day)
        return rawEventOf(override, `${uid}/${key}`, textOf(override.summary) || summary)
      }),
    ],
  }
}

/**
 * Moves every RECURRENCE-ID override after the other events of its calendar. node-ical merges a master into an
 * override it met first, so the master would keep the override's STATUS, LOCATION and other fields it lacks itself.
 */
const mastersFirst = (icsText: string): string =>
  icsText.replaceAll(/BEGIN:VCALENDAR\b[\s\S]*?^END:VCALENDAR\b/gim, (calendar) => {
    const overrides: string[] = []
    const rest = calendar.replaceAll(/^BEGIN:VEVENT\b[\s\S]*?^END:VEVENT[^\S\r\n]*\r?\n/gim, (vevent) => {
      if (!/^RECURRENCE-ID[;:]/im.test(vevent)) return vevent
      overrides.push(vevent)
      return ''
    })
    return rest.replace(/^END:VCALENDAR$/im, (end) => overrides.join('') + end)
  })

const earliest = (dates: (Date | undefined)[]): Date | undefined =>
  dates.reduce((first, date) => (date && (!first || date < first) ? date : first), undefined)

export const parseCalendarFeed = (icsText: string, now: Date): CalendarFeed => {
  if (!/BEGIN:VCALENDAR/i.test(icsText)) {
    throw new Error('The URL did not return a calendar (no VCALENDAR found)')
  }

  const parsed = Object.values(ical.sync.parseICS(mastersFirst(icsText)))
    .filter((component): component is ical.VEvent => component?.type === 'VEVENT' && Boolean(component.uid))
    .map((component) =>
      component.rrule || component.rdate || component.recurrenceid || component.recurrences
        ? parseSeries(component, now)
        : parseOneOff(component),
    )
  const startsOf = (recurring: boolean) =>
    parsed.filter(({ feed_uid }) => feed_uid.recurring === recurring).map(({ start }) => start)

  return {
    events: parsed.flatMap(({ events }) => events),
    feed_start: earliest(startsOf(false)) ?? earliest(startsOf(true)),
    raw_events: parsed.flatMap(({ raw_events }) => raw_events),
    uids: new Map(parsed.map(({ uid, feed_uid }) => [uid, feed_uid])),
  }
}

const splitOccurrenceId = (externalId: string): { uid: string; key: string } | undefined => {
  const slash = externalId.lastIndexOf('/')
  const key = externalId.slice(slash + 1)
  return slash > 0 && OCCURRENCE_KEY.test(key) ? { key, uid: externalId.slice(0, slash) } : undefined
}

/**
 * The stored events the feed says are gone. A published feed may cover only a recent window, so an event whose uid
 * the feed does not mention is only gone when it starts within what the feed still covers.
 */
export const removedExternalIds = (stored: StoredCalendarEvent[], feed: CalendarFeed): string[] => {
  const present = new Set(feed.events.map(({ external_id }) => external_id))
  const isRemoved = ({ external_id, start_time }: StoredCalendarEvent): boolean => {
    if (present.has(external_id)) return false
    if (feed.uids.has(external_id)) return true
    const occurrence = splitOccurrenceId(external_id)
    const series = occurrence && feed.uids.get(occurrence.uid)
    if (series) return !series.complete_from || new Date(occurrence.key) >= series.complete_from
    return feed.feed_start !== undefined && start_time >= feed.feed_start
  }
  return stored.filter(isRemoved).map(({ external_id }) => external_id)
}
