import type { CalendarSyncResult } from '@aurboda/api-spec'

import { addMinutes } from 'date-fns'

import type { Activity, CalendarConfig, RawRecord } from '../../db/types.ts'

import {
  getLiveCalendarEvents,
  insertActivities,
  insertRawRecords,
  restoreCalendarEventsBackInFeed,
  softDeleteCalendarEventsRemovedFromFeed,
  upsertSyncState,
} from '../../db/index.ts'
import { type CalendarCredentials, storedCalendarSignIn } from './credentials.ts'
import { type CalendarEvent, type CalendarRawEvent, removedExternalIds } from './feed.ts'
import { calendarAllowsPrivateAddresses, createFetchIcs, isCalendarRefusal } from './fetch.ts'
import { readCalendarFeed } from './off-thread.ts'

export interface SyncCalendarOptions {
  fetchIcs?: (url: string, credentials?: CalendarCredentials) => Promise<string>
  now?: Date
  /** Leaves the stored events the feed no longer has. */
  skipRemoval?: boolean
  /** How long the automatic sync leaves a calendar alone after a failure. */
  retryMinutes?: number
}

export interface StoreFeedOptions {
  now?: Date
  skipRemoval?: boolean
  /** The feed is everything the calendar has, not a published window of it. */
  isWholeCalendar?: boolean
}

export interface SyncAllCalendarsOptions extends SyncCalendarOptions {
  /** Which of the calendars to sync; the others still count for the names. */
  isDue?: (calendar: CalendarConfig) => boolean
}

const WRITE_CHUNK = 500
const DEFAULT_RETRY_MINUTES = 30

const defaultFetchIcs = (url: string, credentials?: CalendarCredentials): Promise<string> =>
  createFetchIcs({ allowPrivate: calendarAllowsPrivateAddresses() })(url, credentials)

const chunked = async <T>(items: T[], write: (chunk: T[]) => Promise<unknown>): Promise<void> => {
  for (let i = 0; i < items.length; i += WRITE_CHUNK) await write(items.slice(i, i + WRITE_CHUNK))
}

const toActivity = (event: CalendarEvent, calendarName: string): Activity => ({
  activity_type: 'calendar_event',
  data: { calendar_name: calendarName },
  end_time: event.end,
  external_id: event.external_id,
  source: 'calendar',
  start_time: event.start,
  title: event.summary,
})

const toRawRecord = (event: CalendarRawEvent, calendarName: string): RawRecord => ({
  data: {
    calendarName,
    description: event.description,
    location: event.location,
    rrule: event.rrule,
    summary: event.summary,
  },
  external_id: event.external_id,
  record_type: 'calendar_event',
  recorded_at: event.recorded_at,
  source: 'calendar',
})

/**
 * Stores a feed's events under the calendar name, and removes the stored ones the feed no longer has.
 * Events are told apart by that name only, so no two calendars may share one.
 */
export const storeCalendarFeed = async (
  user: string,
  calendarName: string,
  ics: string,
  options?: StoreFeedOptions,
): Promise<{ events_processed: number; events_removed: number; is_complete: boolean }> => {
  const feed = await readCalendarFeed(ics, options?.now ?? new Date())

  await restoreCalendarEventsBackInFeed(
    user,
    feed.events.map(({ external_id }) => external_id),
  )
  await chunked(feed.events, (events) =>
    insertActivities(
      user,
      events.map((event) => toActivity(event, calendarName)),
    ),
  )
  await chunked(feed.raw_events, (events) =>
    insertRawRecords(
      user,
      events.map((event) => toRawRecord(event, calendarName)),
    ),
  )
  const eventsRemoved = options?.skipRemoval
    ? 0
    : await softDeleteCalendarEventsRemovedFromFeed(
        user,
        removedExternalIds(await getLiveCalendarEvents(user, calendarName), feed, options?.isWholeCalendar),
      )
  return {
    events_processed: feed.events.length,
    events_removed: eventsRemoved,
    is_complete: feed.is_complete,
  }
}

export const syncCalendar = async (
  user: string,
  calendar: CalendarConfig,
  options?: SyncCalendarOptions,
): Promise<CalendarSyncResult> => {
  const fetchIcs = options?.fetchIcs ?? defaultFetchIcs

  try {
    const { password = '', url, username } = storedCalendarSignIn(calendar)
    const ics = await fetchIcs(url, username ? { password, username } : undefined)
    const { is_complete: _, ...stored } = await storeCalendarFeed(user, calendar.name, ics, options)

    await upsertSyncState(user, {
      data_type: calendar.name,
      last_sync_time: new Date(),
      provider: 'calendar',
      status: 'idle',
    })

    return {
      calendar: calendar.name,
      ...stored,
      status: 'success',
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error'

    await upsertSyncState(user, {
      auth_failed_at: isCalendarRefusal(error) ? new Date() : undefined,
      data_type: calendar.name,
      error_message: message,
      provider: 'calendar',
      retry_after: addMinutes(new Date(), options?.retryMinutes ?? DEFAULT_RETRY_MINUTES),
      status: 'error',
    }).catch(() => {}) // Don't fail on sync state update error

    return {
      calendar: calendar.name,
      error: message,
      events_processed: 0,
      events_removed: 0,
      status: 'error',
    }
  }
}

/** Stored events are told apart by calendar name only, so calendars sharing one would remove each other's. */
export const syncAllCalendars = async (
  user: string,
  calendars: CalendarConfig[],
  { isDue = () => true, ...options }: SyncAllCalendarsOptions = {},
): Promise<CalendarSyncResult[]> => {
  const results: CalendarSyncResult[] = []

  for (const calendar of calendars.filter(isDue)) {
    const isNameShared = calendars.filter(({ name }) => name === calendar.name).length > 1
    const result = await syncCalendar(user, calendar, {
      ...options,
      skipRemoval: options.skipRemoval || isNameShared,
    })
    results.push(result)
  }

  return results
}
