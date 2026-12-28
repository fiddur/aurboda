/**
 * One pass over the chosen Nextcloud calendars: list the calendar home once, then read each calendar
 * whose ctag changed and store it like an ICS calendar. A calendar that fails does not stop the others.
 */
import { subHours } from 'date-fns'

import type { NextcloudCalendarRow, NextcloudConnection, SyncState } from '../../db/index.ts'
import type { auditWarn } from '../../services/audit-log.ts'
import type { CalendarCredentials } from '../ical/credentials.ts'
import type { ListedCalendar } from './calendar-home.ts'

import { IcsFetchError } from '../ical/fetch.ts'
import { calendarExportUrl } from './client.ts'
import { NextcloudApiError } from './errors.ts'

export const NEXTCLOUD_PROVIDER = 'nextcloud'
export const NEXTCLOUD_CALENDARS_DATA_TYPE = 'calendars'

/**
 * Recurring events are expanded up to a horizon that moves with the date (`HORIZON_DAYS` in
 * `ical/feed.ts`), so an unchanged calendar still has to be read again once a day.
 */
const REREAD_HOURS = 24

export interface NextcloudSyncDeps {
  getConnection: (user: string) => Promise<NextcloudConnection | null>
  getCalendars: (user: string) => Promise<NextcloudCalendarRow[]>
  listCalendars: (connection: NextcloudConnection) => Promise<ListedCalendar[]>
  fetchIcs: (url: string, credentials: CalendarCredentials) => Promise<string>
  storeFeed: (
    user: string,
    calendarName: string,
    ics: string,
    options: { now: Date; isWholeCalendar: true },
  ) => Promise<{ events_processed: number; events_removed: number; is_complete: boolean }>
  setCalendarSynced: (
    user: string,
    href: string,
    read: { ctag: string | undefined; synced_at: Date },
  ) => Promise<void>
  setCalendarError: (user: string, href: string, error: string) => Promise<void>
  upsertSyncState: (user: string, state: SyncState) => Promise<void>
  auditWarn: typeof auditWarn
  now: () => Date
}

export interface NextcloudSyncResult {
  calendars_synced: number
  calendars_unchanged: number
  calendars_failed: number
  events_processed: number
  events_removed: number
}

const NOTHING: NextcloudSyncResult = {
  calendars_failed: 0,
  calendars_synced: 0,
  calendars_unchanged: 0,
  events_processed: 0,
  events_removed: 0,
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : 'Unknown error')

const isRefusedSignIn = (error: unknown): boolean =>
  (error instanceof NextcloudApiError || error instanceof IcsFetchError) && error.status === 401

const syncState = (status: SyncState['status'], extra: Partial<SyncState> = {}): SyncState => ({
  data_type: NEXTCLOUD_CALENDARS_DATA_TYPE,
  provider: NEXTCLOUD_PROVIDER,
  status,
  ...extra,
})

/** One whose last read failed is read again whatever its ctag, or its error would stand for a day. */
const isUnchanged = (chosen: NextcloudCalendarRow, listed: ListedCalendar, now: Date): boolean =>
  listed.ctag !== undefined &&
  listed.ctag === chosen.ctag &&
  chosen.error === null &&
  chosen.last_synced_at !== null &&
  chosen.last_synced_at > subHours(now, REREAD_HOURS)

type Outcome =
  | { status: 'unchanged' }
  | { status: 'synced'; events_processed: number; events_removed: number }
  | { status: 'failed'; name: string; message: string; refused: boolean }

const syncOne = async (
  user: string,
  connection: NextcloudConnection,
  chosen: NextcloudCalendarRow,
  listed: ListedCalendar | undefined,
  deps: NextcloudSyncDeps,
): Promise<Outcome> => {
  try {
    if (!listed) throw new NextcloudApiError('The calendar is no longer on Nextcloud')
    const now = deps.now()
    if (isUnchanged(chosen, listed, now)) return { status: 'unchanged' }
    await deps.upsertSyncState(user, syncState('syncing'))
    const ics = await deps.fetchIcs(calendarExportUrl(connection.server_url, chosen.href), {
      password: connection.app_password,
      username: connection.login_name,
    })
    const { is_complete, ...stored } = await deps.storeFeed(user, chosen.name, ics, {
      isWholeCalendar: true,
      now,
    })
    // An answer cut short is no read of this ctag: kept, it would hide the missing events until the next change.
    const ctag = is_complete ? listed.ctag : undefined
    await deps.setCalendarSynced(user, chosen.href, { ctag, synced_at: now })
    return { ...stored, status: 'synced' }
  } catch (error) {
    const message = errorText(error)
    await deps.setCalendarError(user, chosen.href, message)
    return { message, name: chosen.name, refused: isRefusedSignIn(error), status: 'failed' }
  }
}

const counted = (outcomes: Outcome[]): NextcloudSyncResult =>
  outcomes.reduce<NextcloudSyncResult>(
    (result, outcome) => ({
      calendars_failed: result.calendars_failed + (outcome.status === 'failed' ? 1 : 0),
      calendars_synced: result.calendars_synced + (outcome.status === 'synced' ? 1 : 0),
      calendars_unchanged: result.calendars_unchanged + (outcome.status === 'unchanged' ? 1 : 0),
      events_processed:
        result.events_processed + (outcome.status === 'synced' ? outcome.events_processed : 0),
      events_removed: result.events_removed + (outcome.status === 'synced' ? outcome.events_removed : 0),
    }),
    NOTHING,
  )

export const syncNextcloudCalendars = async (
  user: string,
  deps: NextcloudSyncDeps,
): Promise<NextcloudSyncResult> => {
  const connection = await deps.getConnection(user)
  if (!connection) return NOTHING

  /**
   * A pass that got as far as reading calendars counts as a sync time, so that one lastingly failing
   * calendar is tried again at the sync interval and not at every scheduler tick.
   */
  const fail = async (message: string, refused: boolean, readCalendars: boolean): Promise<void> => {
    await deps.upsertSyncState(
      user,
      syncState('error', {
        auth_failed_at: refused ? deps.now() : undefined,
        error_message: message,
        ...(readCalendars && { last_sync_time: deps.now() }),
      }),
    )
    deps.auditWarn(user, 'sync', 'Nextcloud sync failed', { error: message })
  }

  const chosen = await deps.getCalendars(user)
  if (chosen.length === 0) {
    await deps.upsertSyncState(user, syncState('idle', { last_sync_time: deps.now() }))
    return NOTHING
  }

  await deps.upsertSyncState(user, syncState('syncing'))
  let listed: Map<string, ListedCalendar>
  try {
    listed = new Map((await deps.listCalendars(connection)).map((calendar) => [calendar.href, calendar]))
  } catch (error) {
    await fail(errorText(error), isRefusedSignIn(error), false)
    return { ...NOTHING, calendars_failed: chosen.length }
  }

  const outcomes: Outcome[] = []
  for (const calendar of chosen) {
    outcomes.push(await syncOne(user, connection, calendar, listed.get(calendar.href), deps))
  }

  const failures = outcomes.filter((outcome) => outcome.status === 'failed')
  const [first] = failures
  if (first) {
    await fail(
      `${failures.length} of ${chosen.length} Nextcloud calendars failed: ${first.name}: ${first.message}`,
      failures.some(({ refused }) => refused),
      true,
    )
  } else {
    await deps.upsertSyncState(user, syncState('idle', { last_sync_time: deps.now() }))
  }
  return counted(outcomes)
}
