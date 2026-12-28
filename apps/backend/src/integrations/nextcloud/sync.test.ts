import { subHours } from 'date-fns'
import { describe, expect, test, vi } from 'vitest'

import type { NextcloudCalendarRow } from '../../db/index.ts'
import type { ListedCalendar } from './calendar-home.ts'

import { IcsFetchError } from '../ical/fetch.ts'
import { NextcloudApiError } from './errors.ts'
import { type NextcloudSyncDeps, syncNextcloudCalendars } from './sync.ts'

const NOW = new Date('2026-06-01T06:00:00Z')

const connection = {
  app_password: 'made-up',
  login_name: 'alice@example.org',
  server_url: 'https://example.org/nc',
  user_id: 'alice',
}

const row = (name: string, overrides: Partial<NextcloudCalendarRow> = {}): NextcloudCalendarRow => ({
  color: null,
  ctag: null,
  display_name: name,
  error: null,
  href: `/nc/${name}/`,
  last_synced_at: null,
  name,
  ...overrides,
})

const listed = (name: string, ctag: string | undefined = 'c2'): ListedCalendar => ({
  ctag,
  display_name: name,
  href: `/nc/${name}/`,
})

const setup = ({
  calendars = [row('Home'), row('Work')],
  fetchIcs = async (url) => `ics of ${url}`,
  listCalendars = async () => [listed('Home'), listed('Work')],
}: {
  calendars?: NextcloudCalendarRow[]
  fetchIcs?: NextcloudSyncDeps['fetchIcs']
  listCalendars?: NextcloudSyncDeps['listCalendars']
} = {}) => {
  const deps = {
    auditWarn: vi.fn(),
    fetchIcs: vi.fn(fetchIcs),
    getCalendars: vi.fn(async () => calendars),
    getConnection: vi.fn(async (): Promise<typeof connection | null> => connection),
    listCalendars: vi.fn(listCalendars),
    now: () => NOW,
    setCalendarError: vi.fn(async () => {}),
    setCalendarSynced: vi.fn(async () => {}),
    storeFeed: vi.fn(async () => ({ events_processed: 3, events_removed: 1, is_complete: true })),
    upsertSyncState: vi.fn<NextcloudSyncDeps['upsertSyncState']>(async () => {}),
  } satisfies NextcloudSyncDeps
  return { deps, lastState: () => deps.upsertSyncState.mock.lastCall?.[1] }
}

describe('syncNextcloudCalendars', () => {
  test('does nothing without a connection', async () => {
    const { deps } = setup()
    deps.getConnection.mockResolvedValue(null)
    expect(await syncNextcloudCalendars('alice', deps)).toMatchObject({ calendars_synced: 0 })
    expect(deps.upsertSyncState).not.toHaveBeenCalled()
  })

  test('asks nothing of Nextcloud while no calendar is chosen', async () => {
    const { deps, lastState } = setup({ calendars: [] })
    await syncNextcloudCalendars('alice', deps)
    expect(deps.listCalendars).not.toHaveBeenCalled()
    expect(lastState()).toMatchObject({ last_sync_time: NOW, status: 'idle' })
  })

  test('exports every changed calendar with the app password and stores it under its name', async () => {
    const { deps, lastState } = setup({
      calendars: [row('Home', { ctag: 'c1', last_synced_at: NOW }), row('Work')],
    })
    expect(await syncNextcloudCalendars('alice', deps)).toEqual({
      calendars_failed: 0,
      calendars_synced: 2,
      calendars_unchanged: 0,
      events_processed: 6,
      events_removed: 2,
    })
    expect(deps.listCalendars).toHaveBeenCalledTimes(1)
    expect(deps.fetchIcs).toHaveBeenCalledWith('https://example.org/nc/Home/?export', {
      password: 'made-up',
      username: 'alice@example.org',
    })
    expect(deps.storeFeed).toHaveBeenCalledWith(
      'alice',
      'Home',
      'ics of https://example.org/nc/Home/?export',
      { isWholeCalendar: true, now: NOW },
    )
    expect(deps.setCalendarSynced).toHaveBeenCalledWith('alice', '/nc/Home/', { ctag: 'c2', synced_at: NOW })
    expect(deps.upsertSyncState.mock.calls[0]?.[1]).toEqual({
      data_type: 'calendars',
      provider: 'nextcloud',
      status: 'syncing',
    })
    expect(lastState()).toEqual({
      data_type: 'calendars',
      last_sync_time: NOW,
      provider: 'nextcloud',
      status: 'idle',
    })
  })

  test('a calendar whose answer was cut short is read again at the next pass', async () => {
    const { deps } = setup({ calendars: [row('Home', { ctag: 'c1' })] })
    deps.storeFeed.mockResolvedValue({ events_processed: 2, events_removed: 0, is_complete: false })
    expect(await syncNextcloudCalendars('alice', deps)).toMatchObject({ calendars_synced: 1 })
    expect(deps.setCalendarSynced).toHaveBeenCalledWith('alice', '/nc/Home/', {
      ctag: undefined,
      synced_at: NOW,
    })
  })

  test.each([
    ['read within a day', { last_synced_at: subHours(NOW, 23) }, 'c2', 'skipped'],
    ['read a day ago', { last_synced_at: subHours(NOW, 24) }, 'c2', 'read'],
    ['never read', { last_synced_at: null }, 'c2', 'read'],
    ['whose last read failed', { error: 'It failed', last_synced_at: NOW }, 'c2', 'read'],
    ['without a ctag', { ctag: null, last_synced_at: NOW }, undefined, 'read'],
  ])('a calendar %s, its ctag unchanged, is handled right', async (_case, stored, ctag, outcome) => {
    const { deps, lastState } = setup({
      calendars: [row('Home', { ctag: 'c2', ...stored })],
      listCalendars: async () => [{ display_name: 'Home', href: '/nc/Home/', ...(ctag && { ctag }) }],
    })
    const result = await syncNextcloudCalendars('alice', deps)
    expect(result.calendars_unchanged).toBe(outcome === 'skipped' ? 1 : 0)
    expect(result.calendars_synced).toBe(outcome === 'read' ? 1 : 0)
    expect(deps.fetchIcs).toHaveBeenCalledTimes(outcome === 'read' ? 1 : 0)
    expect(lastState()).toMatchObject({ last_sync_time: NOW, status: 'idle' })
  })

  test('a failing calendar keeps its error and does not stop the others', async () => {
    const { deps, lastState } = setup({
      fetchIcs: async (url) => {
        if (url.includes('Home')) throw new IcsFetchError('Failed to fetch ICS: 503', 503)
        return 'ics'
      },
    })
    expect(await syncNextcloudCalendars('alice', deps)).toMatchObject({
      calendars_failed: 1,
      calendars_synced: 1,
      events_processed: 3,
    })
    expect(deps.setCalendarError).toHaveBeenCalledExactlyOnceWith(
      'alice',
      '/nc/Home/',
      'Failed to fetch ICS: 503',
    )
    expect(deps.setCalendarSynced).toHaveBeenCalledTimes(1)
    expect(lastState()).toEqual({
      auth_failed_at: undefined,
      data_type: 'calendars',
      error_message: '1 of 2 Nextcloud calendars failed: Home: Failed to fetch ICS: 503',
      last_sync_time: NOW,
      provider: 'nextcloud',
      status: 'error',
    })
  })

  test('a chosen calendar that is gone from Nextcloud says so', async () => {
    const { deps, lastState } = setup({ listCalendars: async () => [listed('Home')] })
    expect(await syncNextcloudCalendars('alice', deps)).toMatchObject({
      calendars_failed: 1,
      calendars_synced: 1,
    })
    expect(deps.setCalendarError).toHaveBeenCalledWith(
      'alice',
      '/nc/Work/',
      'The calendar is no longer on Nextcloud',
    )
    expect(lastState()?.error_message).toBe(
      '1 of 2 Nextcloud calendars failed: Work: The calendar is no longer on Nextcloud',
    )
  })

  test('a listing refused with 401 is a refused sign-in', async () => {
    const { deps, lastState } = setup({
      listCalendars: async () => {
        throw new NextcloudApiError('Nextcloud refused the sign-in (401): sign in again', 401)
      },
    })
    expect(await syncNextcloudCalendars('alice', deps)).toMatchObject({ calendars_failed: 2 })
    expect(deps.fetchIcs).not.toHaveBeenCalled()
    expect(lastState()).toMatchObject({
      auth_failed_at: NOW,
      error_message: 'Nextcloud refused the sign-in (401): sign in again',
      status: 'error',
    })
  })

  test.each([
    [401, NOW],
    [403, undefined],
  ])('an export refused with %i sets auth_failed_at to %s', async (status, expected) => {
    const { deps, lastState } = setup({
      fetchIcs: async () => {
        throw new IcsFetchError('Refused', status)
      },
    })
    await syncNextcloudCalendars('alice', deps)
    expect(lastState()?.auth_failed_at).toEqual(expected)
  })
})
