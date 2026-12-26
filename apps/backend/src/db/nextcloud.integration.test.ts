import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  clearNextcloudFilesSeen,
  deleteNextcloudConnection,
  deleteNextcloudFilesSeen,
  deleteNextcloudFilesSeenBelow,
  deleteNextcloudLogin,
  getNextcloudCalendars,
  getNextcloudConnection,
  getNextcloudFilesFolder,
  getNextcloudLogin,
  listNextcloudFilesSeen,
  markNextcloudFileSeen,
  resetNextcloudCalendarSync,
  setNextcloudCalendarError,
  setNextcloudCalendars,
  setNextcloudCalendarSynced,
  setNextcloudConnection,
  setNextcloudFilesFolder,
  setNextcloudLogin,
} from './nextcloud.ts'

const CONTAINER_TIMEOUT = 120_000

const connection = {
  app_password: 'made-up',
  login_name: 'alice@example.org',
  server_url: 'https://cloud.example.org',
  user_id: 'alice',
}

const login = {
  login_url: 'https://cloud.example.org/login/v2/flow/abc',
  poll_endpoint: 'https://cloud.example.org/login/v2/poll',
  poll_token: 'made-up',
  server_url: 'https://cloud.example.org',
  started_at: new Date('2026-06-01T06:00:00Z'),
}

const personal = {
  color: '#0082c9',
  display_name: 'Personal',
  href: '/dav/calendars/alice/personal/',
  name: 'Personal',
}
const work = { display_name: 'Work', href: '/dav/calendars/alice/work/', name: 'Work (Nextcloud)' }
const syncedAt = new Date('2026-06-01T07:00:00Z')

describe('Nextcloud integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('stores one connection, replaces it and deletes it', async () => {
    const user = getTestUser()
    expect(await getNextcloudConnection(user)).toBeNull()
    await setNextcloudConnection(user, connection)
    expect(await getNextcloudConnection(user)).toEqual(connection)
    const other = { ...connection, app_password: 'another', user_id: 'bob' }
    await setNextcloudConnection(user, other)
    expect(await getNextcloudConnection(user)).toEqual(other)
    await deleteNextcloudConnection(user)
    expect(await getNextcloudConnection(user)).toBeNull()
  })

  test('stores one pending login, replaces it and deletes it', async () => {
    const user = getTestUser()
    expect(await getNextcloudLogin(user)).toBeNull()
    await setNextcloudLogin(user, login)
    expect(await getNextcloudLogin(user)).toEqual(login)
    const later = { ...login, poll_token: 'another', started_at: new Date('2026-06-01T06:10:00Z') }
    await setNextcloudLogin(user, later)
    expect(await getNextcloudLogin(user)).toEqual(later)
    await deleteNextcloudLogin(user)
    expect(await getNextcloudLogin(user)).toBeNull()
  })

  test('a calendar that stays chosen keeps its name and sync state, one left out goes', async () => {
    const user = getTestUser()
    await setNextcloudCalendars(user, [personal, work])
    await setNextcloudCalendarSynced(user, personal.href, { ctag: 'c1', synced_at: syncedAt })

    await setNextcloudCalendars(user, [
      { ...personal, color: undefined, display_name: 'Me', name: 'Ignored' },
    ])
    expect(await getNextcloudCalendars(user)).toEqual([
      {
        color: null,
        ctag: 'c1',
        display_name: 'Me',
        error: null,
        href: personal.href,
        last_synced_at: syncedAt,
        name: 'Personal',
      },
    ])

    await setNextcloudCalendars(user, [])
    expect(await getNextcloudCalendars(user)).toEqual([])
  })

  test('a newly chosen calendar can take the name of one left out in the same change', async () => {
    const user = getTestUser()
    await setNextcloudCalendars(user, [personal])
    await setNextcloudCalendars(user, [{ ...work, name: 'Personal' }])
    expect((await getNextcloudCalendars(user)).map(({ href, name }) => [href, name])).toEqual([
      [work.href, 'Personal'],
    ])
  })

  test('two calendars cannot share a name, and a refused change leaves the choice as it was', async () => {
    const user = getTestUser()
    await setNextcloudCalendars(user, [personal])
    await expect(
      setNextcloudCalendars(user, [work, { ...personal, href: '/x/', name: work.name }]),
    ).rejects.toThrow()
    expect((await getNextcloudCalendars(user)).map(({ href }) => href)).toEqual([personal.href])
  })

  test('an error keeps what was read, and the next read clears it', async () => {
    const user = getTestUser()
    await setNextcloudCalendars(user, [personal])
    await setNextcloudCalendarSynced(user, personal.href, { ctag: 'c1', synced_at: syncedAt })
    await setNextcloudCalendarError(user, personal.href, 'It failed')
    expect((await getNextcloudCalendars(user))[0]).toMatchObject({
      ctag: 'c1',
      error: 'It failed',
      last_synced_at: syncedAt,
    })
    await setNextcloudCalendarSynced(user, personal.href, { ctag: undefined, synced_at: syncedAt })
    expect((await getNextcloudCalendars(user))[0]).toMatchObject({ ctag: null, error: null })
  })

  test('a reset forgets what was read of every calendar and keeps the choice', async () => {
    const user = getTestUser()
    await setNextcloudCalendars(user, [personal, work])
    await setNextcloudCalendarSynced(user, personal.href, { ctag: 'c1', synced_at: syncedAt })
    await resetNextcloudCalendarSync(user)
    expect(await getNextcloudCalendars(user)).toMatchObject([
      { ctag: null, last_synced_at: null, name: 'Personal' },
      { ctag: null, last_synced_at: null, name: 'Work (Nextcloud)' },
    ])
  })

  const markAll = (user: string, paths: string[]) =>
    Promise.all(paths.map((path) => markNextcloudFileSeen(user, { etag: 'e1', path, seen_at: syncedAt })))

  const seenPaths = async (user: string) => (await listNextcloudFilesSeen(user)).map(({ path }) => path)

  test('another folder, or none, forgets the files handled; the same one keeps them', async () => {
    const user = getTestUser()
    expect(await getNextcloudFilesFolder(user)).toBeNull()
    await setNextcloudFilesFolder(user, '/Sport')
    expect(await getNextcloudFilesFolder(user)).toBe('/Sport')

    await markAll(user, ['/Sport/a.fit'])
    await setNextcloudFilesFolder(user, '/Sport')
    expect(await seenPaths(user)).toEqual(['/Sport/a.fit'])

    await setNextcloudFilesFolder(user, '/')
    expect(await getNextcloudFilesFolder(user)).toBe('/')
    expect(await seenPaths(user)).toEqual([])

    await markAll(user, ['/Sport/a.fit'])
    await setNextcloudFilesFolder(user, null)
    expect(await getNextcloudFilesFolder(user)).toBeNull()
    expect(await seenPaths(user)).toEqual([])
  })

  test('a file handled again replaces what was remembered of it', async () => {
    const user = getTestUser()
    await markAll(user, ['/a.fit'])
    const later = { etag: 'e2', path: '/a.fit', seen_at: new Date('2026-06-02T07:00:00Z') }
    await markNextcloudFileSeen(user, later)
    expect(await listNextcloudFilesSeen(user)).toEqual([later])
  })

  test('forgets given files, a folder with all below it, and everything', async () => {
    const user = getTestUser()
    await markAll(user, [
      '/50%_a/',
      '/50%_a/x.fit',
      '/50%_a/b/y.fit',
      '/50%_ab.fit',
      '/50 _a/z.fit',
      '/c.fit',
    ])
    await deleteNextcloudFilesSeen(user, ['/c.fit', '/not-there.fit'])
    await deleteNextcloudFilesSeenBelow(user, '/50%_a/')
    expect((await seenPaths(user)).toSorted()).toEqual(['/50 _a/z.fit', '/50%_ab.fit'])
    await clearNextcloudFilesSeen(user)
    expect(await seenPaths(user)).toEqual([])
  })
})
