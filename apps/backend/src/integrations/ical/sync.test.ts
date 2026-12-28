import { beforeEach, describe, expect, test, vi } from 'vitest'

import * as db from '../../db/index.ts'
import { IcsFetchError } from './fetch.ts'
import { storeCalendarFeed, type StoreFeedOptions, syncAllCalendars, syncCalendar } from './sync.ts'

vi.mock('../../db/index.ts', () => ({
  getAllSyncStates: vi.fn().mockResolvedValue([]),
  getLiveCalendarEvents: vi.fn().mockResolvedValue([]),
  getSyncState: vi.fn().mockResolvedValue(null),
  getUserSettings: vi.fn().mockResolvedValue(null),
  insertActivities: vi.fn().mockResolvedValue([]),
  insertRawRecords: vi.fn().mockResolvedValue(undefined),
  restoreCalendarEventsBackInFeed: vi.fn().mockResolvedValue(0),
  softDeleteCalendarEventsRemovedFromFeed: vi.fn(async (_user: string, ids: string[]) => ids.length),
  upsertSyncState: vi.fn().mockResolvedValue(undefined),
}))

const sampleIcs = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Test//Test//EN
BEGIN:VEVENT
DTSTART:20250115T100000Z
DTEND:20250115T110000Z
SUMMARY:Team Standup
UID:event-1@example.com
DESCRIPTION:Daily team standup meeting
LOCATION:Conference Room A
END:VEVENT
BEGIN:VEVENT
DTSTART:20250116T140000Z
DTEND:20250116T150000Z
SUMMARY:1:1 with Manager
UID:event-2@example.com
END:VEVENT
END:VCALENDAR`

const emptyIcs = `BEGIN:VCALENDAR
VERSION:2.0
PRODID:-//Test//Test//EN
END:VCALENDAR`

describe('syncCalendar', () => {
  const user = 'testuser'
  const calendar = { name: 'Work', url: 'https://example.com/cal.ics' }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('stores events as tags and raw records', async () => {
    const fetchIcs = vi.fn().mockResolvedValue(sampleIcs)

    const result = await syncCalendar(user, calendar, { fetchIcs })

    expect(result.status).toBe('success')
    expect(result.events_processed).toBe(2)
    expect(result.calendar).toBe('Work')

    expect(db.insertActivities).toHaveBeenCalledTimes(1)
    const activities = vi.mocked(db.insertActivities).mock.calls[0][1]
    expect(activities).toHaveLength(2)
    expect(activities[0]).toEqual({
      activity_type: 'calendar_event',
      data: { calendar_name: 'Work' },
      end_time: new Date('2025-01-15T11:00:00.000Z'),
      external_id: 'event-1@example.com',
      source: 'calendar',
      start_time: new Date('2025-01-15T10:00:00.000Z'),
      title: 'Team Standup',
    })

    expect(db.insertRawRecords).toHaveBeenCalledTimes(1)
    const rawRecords = vi.mocked(db.insertRawRecords).mock.calls[0][1]
    expect(rawRecords).toHaveLength(2)
    expect(rawRecords[0]).toEqual({
      data: {
        calendarName: 'Work',
        description: 'Daily team standup meeting',
        location: 'Conference Room A',
        summary: 'Team Standup',
      },
      external_id: 'event-1@example.com',
      record_type: 'calendar_event',
      recorded_at: new Date('2025-01-15T10:00:00.000Z'),
      source: 'calendar',
    })
  })

  test('stores a series as one activity per occurrence and one raw record, in chunks', async () => {
    const daily = `BEGIN:VCALENDAR
BEGIN:VEVENT
DTSTART:20230101T100000Z
DTEND:20230101T110000Z
RRULE:FREQ=DAILY;COUNT=600
SUMMARY:Walk
UID:walk
END:VEVENT
END:VCALENDAR`

    const result = await syncCalendar(user, calendar, {
      fetchIcs: async () => daily,
      now: new Date('2025-06-01T00:00:00Z'),
    })

    expect(result.events_processed).toBe(600)
    expect(vi.mocked(db.insertActivities).mock.calls.map(([, rows]) => rows.length)).toEqual([500, 100])
    const rawRecords = vi.mocked(db.insertRawRecords).mock.calls.flatMap(([, rows]) => rows)
    expect(rawRecords.map((r) => r.external_id)).toEqual(['walk'])
    expect(rawRecords[0].data.rrule).toContain('RRULE:FREQ=DAILY;COUNT=600')
  })

  test('restores events back in the feed before writing them, and removes the ones that are gone last', async () => {
    vi.mocked(db.getLiveCalendarEvents).mockResolvedValueOnce([
      { end_time: null, external_id: 'event-1@example.com', start_time: new Date('2025-01-15T10:00:00Z') },
      { end_time: null, external_id: 'gone@example.com', start_time: new Date('2025-01-17T10:00:00Z') },
    ])

    const result = await syncCalendar(user, calendar, { fetchIcs: async () => sampleIcs })

    expect(db.restoreCalendarEventsBackInFeed).toHaveBeenCalledWith(user, [
      'event-1@example.com',
      'event-2@example.com',
    ])
    expect(db.getLiveCalendarEvents).toHaveBeenCalledWith(user, 'Work')
    expect(db.softDeleteCalendarEventsRemovedFromFeed).toHaveBeenCalledWith(user, ['gone@example.com'])
    expect(result.events_removed).toBe(1)

    const [restored, inserted, removed] = [
      db.restoreCalendarEventsBackInFeed,
      db.insertActivities,
      db.softDeleteCalendarEventsRemovedFromFeed,
    ].map((fn) => vi.mocked(fn as () => unknown).mock.invocationCallOrder[0])
    expect(restored).toBeLessThan(inserted)
    expect(inserted).toBeLessThan(removed)
  })

  test('of a whole calendar, events from before the ones it still has are gone too', async () => {
    const old = {
      end_time: null,
      external_id: 'old@example.com',
      start_time: new Date('2020-01-17T10:00:00Z'),
    }
    const removedFrom = async (options: StoreFeedOptions): Promise<string[]> => {
      vi.mocked(db.getLiveCalendarEvents).mockResolvedValueOnce([old])
      await storeCalendarFeed(user, 'Work', sampleIcs, options)
      return vi.mocked(db.softDeleteCalendarEventsRemovedFromFeed).mock.lastCall![1]
    }

    expect(await removedFrom({ isWholeCalendar: true })).toEqual(['old@example.com'])
    expect(await removedFrom({})).toEqual([])
  })

  test('a page that is not a calendar is an error, and removes nothing', async () => {
    const result = await syncCalendar(user, calendar, { fetchIcs: async () => '<html>Sign in</html>' })

    expect(result).toEqual({
      calendar: 'Work',
      error: 'The URL did not return a calendar (no VCALENDAR found)',
      events_processed: 0,
      events_removed: 0,
      status: 'error',
    })
    expect(db.insertActivities).not.toHaveBeenCalled()
    expect(db.softDeleteCalendarEventsRemovedFromFeed).not.toHaveBeenCalled()
  })

  test('a calendar that expands to too many events is an error, and writes and removes nothing', async () => {
    const hourly = Array.from(
      { length: 11 },
      (_, i) =>
        `BEGIN:VEVENT\nUID:h${i}\nDTSTART:20250101T000000Z\nRRULE:FREQ=HOURLY\nSUMMARY:Tick\nEND:VEVENT\n`,
    )
    const result = await syncCalendar(user, calendar, {
      fetchIcs: async () => `BEGIN:VCALENDAR\n${hourly.join('')}END:VCALENDAR`,
      now: new Date('2025-06-01T00:00:00Z'),
    })

    expect(result).toEqual({
      calendar: 'Work',
      error: 'The calendar expands to more than 50,000 events',
      events_processed: 0,
      events_removed: 0,
      status: 'error',
    })
    expect(db.restoreCalendarEventsBackInFeed).not.toHaveBeenCalled()
    expect(db.insertActivities).not.toHaveBeenCalled()
    expect(db.insertRawRecords).not.toHaveBeenCalled()
    expect(db.softDeleteCalendarEventsRemovedFromFeed).not.toHaveBeenCalled()
  })

  test('updates sync state on success', async () => {
    const fetchIcs = vi.fn().mockResolvedValue(sampleIcs)

    await syncCalendar(user, calendar, { fetchIcs })

    expect(db.upsertSyncState).toHaveBeenCalledWith(
      user,
      expect.objectContaining({
        data_type: 'Work',
        provider: 'calendar',
        status: 'idle',
      }),
    )
  })

  test('returns error result on fetch failure', async () => {
    const fetchIcs = vi.fn().mockRejectedValue(new Error('Network error'))

    const result = await syncCalendar(user, calendar, { fetchIcs })

    expect(result.status).toBe('error')
    expect(result.error).toBe('Network error')
    expect(result.events_processed).toBe(0)
  })

  test('records when a calendar refused the fetch, and only then', async () => {
    await syncCalendar(user, calendar, {
      fetchIcs: vi.fn().mockRejectedValue(new IcsFetchError('Failed to fetch ICS: 403 Forbidden', 403)),
    })
    expect(db.upsertSyncState).toHaveBeenLastCalledWith(
      user,
      expect.objectContaining({ auth_failed_at: expect.any(Date), data_type: 'Work', status: 'error' }),
    )

    await syncCalendar(user, calendar, {
      fetchIcs: vi.fn().mockRejectedValue(new IcsFetchError('Failed to fetch ICS: 404 Not Found', 404)),
    })
    expect(vi.mocked(db.upsertSyncState).mock.lastCall?.[1].auth_failed_at).toBeUndefined()
  })

  test('a failure asks the automatic sync to wait, half an hour unless told how long', async () => {
    const before = Date.now()
    const waitAfter = async (retryMinutes?: number): Promise<number> => {
      await syncCalendar(user, calendar, {
        fetchIcs: vi.fn().mockRejectedValue(new Error('down')),
        retryMinutes,
      })
      const state = vi.mocked(db.upsertSyncState).mock.lastCall?.[1]
      expect(state).toMatchObject({ status: 'error' })
      expect(state).not.toHaveProperty('last_sync_time')
      return Math.floor((state!.retry_after!.getTime() - before) / 60_000)
    }
    expect(await waitAfter()).toBe(30)
    expect(await waitAfter(120)).toBe(120)
  })

  test('fetches with the sign-in of the calendar, stored in fields or in the URL', async () => {
    const fetchIcs = vi.fn().mockResolvedValue(emptyIcs)
    const url = 'https://cloud.example.org/home.ics'

    await syncCalendar(user, { name: 'Home', password: 's3cret', url, username: 'alice' }, { fetchIcs })
    await syncCalendar(
      user,
      { name: 'Home', url: 'https://alice:s3cret@cloud.example.org/home.ics' },
      { fetchIcs },
    )
    await syncCalendar(user, { name: 'Home', url, username: 'token' }, { fetchIcs })
    await syncCalendar(user, { name: 'Home', url }, { fetchIcs })

    expect(fetchIcs.mock.calls).toEqual([
      [url, { password: 's3cret', username: 'alice' }],
      [url, { password: 's3cret', username: 'alice' }],
      [url, { password: '', username: 'token' }],
      [url, undefined],
    ])
  })

  test('a refused sign-in is recorded as a refusal', async () => {
    await syncCalendar(
      user,
      { ...calendar, password: 'wrong', username: 'alice' },
      { fetchIcs: vi.fn().mockRejectedValue(new IcsFetchError('The calendar refused the request', 401)) },
    )
    expect(db.upsertSyncState).toHaveBeenLastCalledWith(
      user,
      expect.objectContaining({ auth_failed_at: expect.any(Date), status: 'error' }),
    )
  })

  test('handles empty calendar', async () => {
    const fetchIcs = vi.fn().mockResolvedValue(emptyIcs)

    const result = await syncCalendar(user, calendar, { fetchIcs })

    expect(result.status).toBe('success')
    expect(result.events_processed).toBe(0)
  })
})

describe('syncAllCalendars', () => {
  const user = 'testuser'

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('syncs all calendars from user settings', async () => {
    const fetchIcs = vi.fn().mockResolvedValue(sampleIcs)

    const calendars = [
      { name: 'Work', url: 'https://example.com/work.ics' },
      { name: 'Personal', url: 'https://example.com/personal.ics' },
    ]

    const results = await syncAllCalendars(user, calendars, { fetchIcs })

    expect(results).toHaveLength(2)
    expect(results[0].calendar).toBe('Work')
    expect(results[1].calendar).toBe('Personal')
    expect(fetchIcs).toHaveBeenCalledTimes(2)
  })

  test('removes nothing for calendars that share a name', async () => {
    const stored = [{ end_time: null, external_id: 'gone', start_time: new Date('2025-01-17T10:00:00Z') }]
    vi.mocked(db.getLiveCalendarEvents).mockResolvedValueOnce(stored)

    const results = await syncAllCalendars(
      user,
      [
        { name: 'Calendar', url: 'https://example.com/a.ics' },
        { name: 'Personal', url: 'https://example.com/personal.ics' },
        { name: 'Calendar', url: 'https://example.com/b.ics' },
      ],
      { fetchIcs: async () => sampleIcs },
    )

    expect(results.map((r) => [r.calendar, r.status, r.events_removed])).toEqual([
      ['Calendar', 'success', 0],
      ['Personal', 'success', 1],
      ['Calendar', 'success', 0],
    ])
    expect(vi.mocked(db.softDeleteCalendarEventsRemovedFromFeed).mock.calls).toEqual([[user, ['gone']]])
  })

  test('syncs only the due calendars, and a name shared with one that is not due still removes nothing', async () => {
    const fetchIcs = vi.fn().mockResolvedValue(sampleIcs)
    const urls = ['a', 'b', 'c'].map((name) => `https://example.com/${name}.ics`)
    const results = await syncAllCalendars(
      user,
      [
        { name: 'Calendar', url: urls[0] },
        { name: 'Calendar', url: urls[1] },
        { name: 'Personal', url: urls[2] },
      ],
      { fetchIcs, isDue: ({ url }) => url === urls[0] },
    )

    expect(results.map(({ calendar }) => calendar)).toEqual(['Calendar'])
    expect(fetchIcs).toHaveBeenCalledExactlyOnceWith(urls[0], undefined)
    expect(db.softDeleteCalendarEventsRemovedFromFeed).not.toHaveBeenCalled()
  })

  test('returns empty array when no calendars configured', async () => {
    const results = await syncAllCalendars(user, [])
    expect(results).toHaveLength(0)
  })

  test('continues syncing other calendars when one fails', async () => {
    const fetchIcs = vi.fn().mockRejectedValueOnce(new Error('Failed')).mockResolvedValueOnce(sampleIcs)

    const calendars = [
      { name: 'Broken', url: 'https://example.com/broken.ics' },
      { name: 'Working', url: 'https://example.com/working.ics' },
    ]

    const results = await syncAllCalendars(user, calendars, { fetchIcs })

    expect(results).toHaveLength(2)
    expect(results[0].status).toBe('error')
    expect(results[1].status).toBe('success')
  })
})
