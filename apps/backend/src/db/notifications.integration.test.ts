import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import {
  listNotificationsPage,
  type NotificationsPage,
  notificationStore,
} from '../services/notifications.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query } from './connection.ts'
import {
  countUnreadNotifications,
  getNotificationById,
  getNotificationPreference,
  insertNotification,
  listNotificationPreferences,
  listNotifications,
  listOpenNotifications,
  listUnreadNotificationsByType,
  markAllNotificationsRead,
  markNotificationRead,
  markNotificationsReadByType,
  type NotificationInsert,
  pruneNotifications,
  reviseNotification,
  reviseOpenNotifications,
  upsertNotificationPreference,
} from './notifications.ts'

const CONTAINER_TIMEOUT = 120_000

const base: NotificationInsert = { in_app: true, push: true, title: 'Hello', type: 'admin_signup' }

const insertAt = async (user: string, createdAt: string, input: Partial<NotificationInsert> = {}) => {
  const row = await insertNotification(user, { ...base, ...input })
  await query(user, 'UPDATE notifications SET created_at = $1 WHERE id = $2', [createdAt, row!.id])
  return row!.id
}

describe('Notifications Integration Tests', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('insertNotification', () => {
    test('stores every field and returns the row', async () => {
      const user = getTestUser()
      const row = await insertNotification(user, {
        body: 'alice created an account.',
        data: { username: 'alice' },
        dedupe_key: 'admin_signup:alice',
        in_app: true,
        link: '/admin/users/alice',
        push: false,
        title: 'New signup: alice',
        type: 'admin_signup',
      })

      expect(row).toMatchObject({
        body: 'alice created an account.',
        data: { username: 'alice' },
        dedupe_key: 'admin_signup:alice',
        in_app: true,
        link: '/admin/users/alice',
        push: false,
        read_at: null,
        title: 'New signup: alice',
        type: 'admin_signup',
      })
      expect(row!.created_at).toBeInstanceOf(Date)
    })

    test('returns null for a dedupe key already used, keeping the first row', async () => {
      const user = getTestUser()
      const first = await insertNotification(user, { ...base, dedupe_key: 'k', title: 'first' })
      const second = await insertNotification(user, { ...base, dedupe_key: 'k', title: 'second' })

      expect(first).not.toBeNull()
      expect(second).toBeNull()
      const rows = await listNotifications(user, { limit: 10 })
      expect(rows.map((r) => r.title)).toEqual(['first'])
    })

    test('stores actions, defaulting to none', async () => {
      const user = getTestUser()
      const withActions = await insertNotification(user, {
        ...base,
        actions: [{ key: 'skip', label: "Don't share" }],
      })
      const without = await insertNotification(user, base)

      expect(withActions!.actions).toEqual([{ key: 'skip', label: "Don't share" }])
      expect(without!.actions).toEqual([])
    })

    test('allows any number of rows without a dedupe key', async () => {
      const user = getTestUser()
      await insertNotification(user, base)
      await insertNotification(user, base)
      expect(await listNotifications(user, { limit: 10 })).toHaveLength(2)
    })
  })

  describe('listNotifications', () => {
    test('lists in-app rows newest first and pages with a keyset cursor', async () => {
      const user = getTestUser()
      await insertAt(user, '2026-01-01T10:00:00Z', { title: 'a' })
      await insertAt(user, '2026-01-02T10:00:00Z', { title: 'b' })
      await insertAt(user, '2026-01-03T10:00:00Z', { title: 'c' })
      await insertAt(user, '2026-01-04T10:00:00Z', { in_app: false, title: 'push only' })

      const first = await listNotifications(user, { limit: 2 })
      expect(first.map((r) => r.title)).toEqual(['c', 'b'])

      const last = first[1]!
      const second = await listNotifications(user, {
        before: { created_at: last.cursor_ts, id: last.id },
        limit: 2,
      })
      expect(second.map((r) => r.title)).toEqual(['a'])
    })

    test('push_only lists push rows whatever their in-app switch', async () => {
      const user = getTestUser()
      await insertAt(user, '2026-01-01T10:00:00Z', { in_app: false, push: true, title: 'push only' })
      await insertAt(user, '2026-01-02T10:00:00Z', { in_app: true, push: false, title: 'in-app only' })
      await insertAt(user, '2026-01-03T10:00:00Z', { title: 'both' })

      const rows = await listNotifications(user, { limit: 10, push_only: true })
      expect(rows.map((r) => r.title)).toEqual(['both', 'push only'])
    })

    test('unread_only and after narrow the list', async () => {
      const user = getTestUser()
      const readId = await insertAt(user, '2026-01-03T10:00:00Z', { title: 'read' })
      await insertAt(user, '2026-01-02T10:00:00Z', { title: 'old unread' })
      await insertAt(user, '2026-01-04T10:00:00Z', { title: 'new unread' })
      await markNotificationRead(user, readId)

      const unread = await listNotifications(user, { limit: 10, unread_only: true })
      expect(unread.map((r) => r.title)).toEqual(['new unread', 'old unread'])

      const after = await listNotifications(user, {
        after: new Date('2026-01-02T10:00:00Z'),
        limit: 10,
        unread_only: true,
      })
      expect(after.map((r) => r.title)).toEqual(['new unread'])
    })

    test('after is not passed by the microseconds its own row lost on the wire', async () => {
      const user = getTestUser()
      await insertAt(user, '2026-01-02T10:00:00.123456Z', { title: 'seen' })
      await insertAt(user, '2026-01-02T10:00:00.124Z', { title: 'next' })

      const rows = await listNotifications(user, { after: new Date('2026-01-02T10:00:00.123Z'), limit: 10 })
      expect(rows.map((r) => r.title)).toEqual(['next'])
    })

    test('ids lists only those rows, read or not, with the other filters still applying', async () => {
      const user = getTestUser()
      const readId = await insertAt(user, '2026-01-01T10:00:00Z', { title: 'read' })
      const unreadId = await insertAt(user, '2026-01-02T10:00:00Z', { title: 'unread' })
      const inAppId = await insertAt(user, '2026-01-03T10:00:00Z', { push: false, title: 'in-app only' })
      await insertAt(user, '2026-01-04T10:00:00Z', { title: 'not asked' })
      await markNotificationRead(user, readId)

      const rows = await listNotifications(user, {
        ids: [readId, unreadId, inAppId, '00000000-0000-4000-8000-000000000000'],
        limit: 10,
        push_only: true,
      })
      expect(rows.map((r) => r.title)).toEqual(['unread', 'read'])
    })
  })

  describe('read state', () => {
    test('countUnreadNotifications counts unread in-app rows only', async () => {
      const user = getTestUser()
      await insertNotification(user, base)
      await insertNotification(user, { ...base, in_app: false })
      const readable = await insertNotification(user, base)
      await markNotificationRead(user, readable!.id)

      expect(await countUnreadNotifications(user)).toBe(1)
    })

    test('markNotificationRead sets read_at once and returns null for an unknown id', async () => {
      const user = getTestUser()
      const row = await insertNotification(user, base)

      const read = await markNotificationRead(user, row!.id)
      expect(read!.read_at).toBeInstanceOf(Date)

      const again = await markNotificationRead(user, row!.id)
      expect(again!.read_at!.getTime()).toBe(read!.read_at!.getTime())

      expect(await markNotificationRead(user, '00000000-0000-4000-8000-000000000000')).toBeNull()
    })

    test('markAllNotificationsRead marks every unread row and returns the count', async () => {
      const user = getTestUser()
      await insertNotification(user, base)
      await insertNotification(user, base)
      const already = await insertNotification(user, base)
      await markNotificationRead(user, already!.id)

      expect(await markAllNotificationsRead(user)).toBe(2)
      expect(await countUnreadNotifications(user)).toBe(0)
    })

    test('a confirm_wait row stays unread for its first three days, whatever marks it read', async () => {
      const user = getTestUser()
      const wait = { ...base, type: 'confirm_wait' }
      const HOUR = 3_600_000
      const ago = (ms: number) => new Date(Date.now() - ms).toISOString()
      const fresh = (await insertNotification(user, wait))!.id
      const recent = await insertAt(user, ago(71 * HOUR), wait)
      const older = await insertAt(user, ago(73 * HOUR), wait)
      const oldest = await insertAt(user, ago(73 * HOUR), wait)
      const other = (await insertNotification(user, base))!.id
      const unread = async () =>
        (await listNotifications(user, { limit: 10, unread_only: true })).map(({ id }) => id)

      for (const id of [fresh, recent]) {
        expect(await markNotificationRead(user, id)).toMatchObject({ id, read_at: null })
      }
      expect((await markNotificationRead(user, older))!.read_at).toBeInstanceOf(Date)
      expect(await unread()).toEqual(expect.arrayContaining([fresh, recent, oldest, other]))

      expect(await markAllNotificationsRead(user)).toBe(2)
      expect(await unread()).toEqual([fresh, recent])
      expect(await countUnreadNotifications(user)).toBe(2)
    })

    test('a confirm_wait row of the last three days is on the first page, however many are newer', async () => {
      const user = getTestUser()
      const HOUR = 3_600_000
      const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString()
      const wait = { type: 'confirm_wait' }
      const old = await insertAt(user, ago(73), wait)
      const recent = await insertAt(user, ago(71), wait)
      const fresh = await insertAt(user, ago(40), wait)
      const others: string[] = []
      for (let nth = 0; nth < 25; nth++) others.unshift(await insertAt(user, ago(30 - nth)))
      const page = (params: Partial<Parameters<typeof listNotificationsPage>[2]> = {}) =>
        listNotificationsPage(notificationStore, user, { limit: 20, ...params })
      const ids = ({ notifications }: NotificationsPage) => notifications.map(({ id }) => id)

      const first = await page()
      expect(ids(first)).toEqual([fresh, recent, ...others.slice(0, 20)])
      expect(first.unread_count).toBe(28)
      const second = await page({ cursor: first.next_cursor! })
      expect(ids(second)).toEqual([...others.slice(20), old])
      expect(second.next_cursor).toBeNull()

      const poll = { push_only: true, unread_only: true }
      expect(ids(await page({ ...poll, after: ago(72) }))).toEqual([fresh, recent, ...others.slice(0, 20)])
      expect(ids(await page({ ...poll, after: ago(50) }))).toEqual([fresh, ...others.slice(0, 20)])
      expect(ids(await page({ ...poll, after: ago(20.5) }))).toEqual(others.slice(0, 15))
      expect(ids(await page({ ids: [recent, others[3]].join(',') }))).toEqual([others[3], recent])
      expect(ids(await page({ limit: 1 }))).toEqual([fresh, recent, others[0]])
    })

    test('markNotificationsReadByType marks the unread rows of that type only and returns the count', async () => {
      const user = getTestUser()
      const garmin = { ...base, type: 'garmin_key_expiring' }
      await insertNotification(user, garmin)
      await insertNotification(user, garmin)
      const already = await insertNotification(user, garmin)
      await markNotificationRead(user, already!.id)
      await insertNotification(user, base)

      expect(await markNotificationsReadByType(user, 'garmin_key_expiring')).toBe(2)
      expect(await countUnreadNotifications(user)).toBe(1)
      expect(await markNotificationsReadByType(user, 'garmin_key_expiring')).toBe(0)
    })

    test('listUnreadNotificationsByType lists the unread rows of that type, oldest first', async () => {
      const user = getTestUser()
      const streak = { ...base, type: 'goal_streak' }
      const later = await insertAt(user, '2026-05-02T07:00:00Z', { ...streak, data: { day: '2026-05-02' } })
      const earlier = await insertAt(user, '2026-05-01T07:00:00Z', { ...streak, data: { day: '2026-05-01' } })
      const read = await insertAt(user, '2026-05-03T07:00:00Z', streak)
      await markNotificationRead(user, read)
      await insertNotification(user, base)

      const rows = await listUnreadNotificationsByType(user, 'goal_streak')

      expect(rows.map((row) => row.id)).toEqual([earlier, later])
      expect(rows[0].data).toEqual({ day: '2026-05-01' })
      expect(await listUnreadNotificationsByType(user, 'reminder')).toEqual([])
    })
  })

  describe('getNotificationById', () => {
    test('returns the row, or null for an unknown id', async () => {
      const user = getTestUser()
      const row = await insertNotification(user, { ...base, title: 'Hi' })

      expect(await getNotificationById(user, row!.id)).toMatchObject({ id: row!.id, title: 'Hi' })
      expect(await getNotificationById(user, '00000000-0000-0000-0000-000000000000')).toBeNull()
    })
  })

  describe('reviseNotification', () => {
    test('by dedupe key: updates only the given fields and keeps created_at and read state', async () => {
      const user = getTestUser()
      const row = await insertNotification(user, {
        ...base,
        actions: [{ key: 'skip', label: 'Skip' }],
        body: 'old body',
        data: { a: 1 },
        dedupe_key: 'k1',
        link: '/old',
        title: 'Old',
      })

      const revised = await reviseNotification(user, { dedupe_key: 'k1' }, { link: '/new', title: 'New' })

      expect(revised).toMatchObject({
        actions: [{ key: 'skip', label: 'Skip' }],
        body: 'old body',
        data: { a: 1 },
        link: '/new',
        read_at: null,
        title: 'New',
      })
      expect(revised!.created_at).toEqual(row!.created_at)
    })

    test('by id: clears actions, nulls fields, marks read and keeps the first read_at', async () => {
      const user = getTestUser()
      const row = await insertNotification(user, {
        ...base,
        actions: [{ key: 'skip', label: 'Skip' }],
        body: 'b',
        data: { a: 1 },
      })

      const revised = await reviseNotification(
        user,
        { id: row!.id },
        { actions: [], body: null, data: null, mark_read: true },
      )
      expect(revised).toMatchObject({ actions: [], body: null, data: null })
      expect(revised!.read_at).toBeInstanceOf(Date)

      const again = await reviseNotification(user, { id: row!.id }, { mark_read: true })
      expect(again!.read_at).toEqual(revised!.read_at)
    })

    test('an empty patch returns the row unchanged', async () => {
      const user = getTestUser()
      const row = await insertNotification(user, { ...base, dedupe_key: 'k2' })
      expect(await reviseNotification(user, { dedupe_key: 'k2' }, {})).toMatchObject({ id: row!.id })
    })

    test('returns null when nothing matched', async () => {
      const user = getTestUser()
      expect(await reviseNotification(user, { dedupe_key: 'missing' }, { title: 'x' })).toBeNull()
      expect(
        await reviseNotification(user, { id: '00000000-0000-0000-0000-000000000000' }, { title: 'x' }),
      ).toBeNull()
    })
  })

  describe('reviseOpenNotifications', () => {
    const skip = [{ key: 'skip', label: 'Skip' }]

    test('revises only the rows with the keys that still offer actions, in one go', async () => {
      const user = getTestUser()
      await insertNotification(user, { ...base, actions: skip, dedupe_key: 'open-1' })
      await insertNotification(user, { ...base, actions: skip, dedupe_key: 'open-2' })
      await insertNotification(user, { ...base, dedupe_key: 'closed' })
      await insertNotification(user, { ...base, actions: skip, dedupe_key: 'other' })

      const revised = await reviseOpenNotifications(user, ['open-1', 'open-2', 'closed', 'missing'], {
        actions: [],
        title: 'Closed',
      })
      expect(revised.map((row) => row.dedupe_key).sort()).toEqual(['open-1', 'open-2'])
      expect(revised.every((row) => row.title === 'Closed' && row.actions.length === 0)).toBe(true)

      expect(await reviseOpenNotifications(user, ['open-1'], { actions: [], title: 'Again' })).toEqual([])
      expect(await reviseNotification(user, { dedupe_key: 'other' }, {})).toMatchObject({ actions: skip })
      expect(await reviseNotification(user, { dedupe_key: 'closed' }, {})).toMatchObject({ title: 'Hello' })
    })

    test('releasing the dedupe key lets the key be raised again', async () => {
      const user = getTestUser()
      const first = await insertNotification(user, { ...base, actions: skip, dedupe_key: 'k' })
      const [closed] = await reviseOpenNotifications(user, ['k'], { actions: [], release_dedupe_key: true })
      expect(closed).toMatchObject({ dedupe_key: null, id: first!.id })

      const second = await insertNotification(user, { ...base, actions: skip, dedupe_key: 'k' })
      expect(second).not.toBeNull()
      expect(second!.id).not.toBe(first!.id)
    })

    test('no keys revise nothing', async () => {
      const user = getTestUser()
      expect(await reviseOpenNotifications(user, [], { title: 'x' })).toEqual([])
    })
  })

  describe('listOpenNotifications', () => {
    test('lists the open rows of the type whose data contains the given fields', async () => {
      const user = getTestUser()
      const skip = [{ key: 'skip', label: 'Skip' }]
      const pending = { ...base, actions: skip, type: 'autoshare_pending' }
      const match = await insertNotification(user, { ...pending, data: { activity_id: 'a1', rule_id: 'r1' } })
      await insertNotification(user, { ...pending, data: { activity_id: 'a2', rule_id: 'r2' } })
      await insertNotification(user, { ...pending, actions: [], data: { activity_id: 'a3', rule_id: 'r1' } })
      await insertNotification(user, { ...base, actions: skip, data: { rule_id: 'r1' } })

      const rows = await listOpenNotifications(user, 'autoshare_pending', { rule_id: 'r1' })
      expect(rows.map((row) => row.id)).toEqual([match!.id])
    })
  })

  describe('pruneNotifications', () => {
    test('deletes old read rows and anything older than the hard limit', async () => {
      const user = getTestUser()
      const oldRead = await insertAt(user, '2026-01-01T10:00:00Z', { title: 'old read' })
      await markNotificationRead(user, oldRead)
      await insertAt(user, '2026-01-01T10:00:00Z', { title: 'old unread' })
      await insertAt(user, '2025-01-01T10:00:00Z', { title: 'ancient unread' })
      const recentRead = await insertAt(user, '2026-06-01T10:00:00Z', { title: 'recent read' })
      await markNotificationRead(user, recentRead)

      const deleted = await pruneNotifications(
        user,
        new Date('2026-03-01T00:00:00Z'),
        new Date('2025-06-01T00:00:00Z'),
      )

      expect(deleted).toBe(2)
      const rows = await listNotifications(user, { limit: 10 })
      expect(rows.map((r) => r.title).sort()).toEqual(['old unread', 'recent read'])
    })
  })

  describe('preferences', () => {
    test('a type without a row has no preference', async () => {
      expect(await getNotificationPreference(getTestUser(), 'admin_signup')).toBeNull()
      expect(await listNotificationPreferences(getTestUser())).toEqual([])
    })

    test('upsert defaults a missing side to on and later keeps its stored value', async () => {
      const user = getTestUser()
      const created = await upsertNotificationPreference(user, 'admin_signup', { push: false })
      expect(created).toMatchObject({ in_app: true, push: false, type: 'admin_signup' })

      const updated = await upsertNotificationPreference(user, 'admin_signup', { in_app: false })
      expect(updated).toMatchObject({ in_app: false, push: false })

      expect(await getNotificationPreference(user, 'admin_signup')).toMatchObject({
        in_app: false,
        push: false,
      })
      expect((await listNotificationPreferences(user)).map((p) => p.type)).toEqual(['admin_signup'])
    })

    test("a new row starts from the start type's stored switches, else from the defaults", async () => {
      const user = getTestUser()
      const start = { defaults: { in_app: true, push: false }, from_type: 'challenge_comment' }
      expect(
        await upsertNotificationPreference(user, 'challenge_reply', { in_app: true }, start),
      ).toMatchObject({
        in_app: true,
        push: false,
      })

      await upsertNotificationPreference(user, 'challenge_comment', { in_app: false, push: true })
      expect(await upsertNotificationPreference(user, 'feed_reply', { push: false }, start)).toMatchObject({
        in_app: false,
        push: false,
      })
      expect(
        await upsertNotificationPreference(user, 'challenge_reply', { push: true }, start),
      ).toMatchObject({
        in_app: true,
        push: true,
      })
    })

    test('two concurrent updates of different sides both land', async () => {
      const user = getTestUser()
      const start = { defaults: { in_app: true, push: true } }
      await Promise.all([
        upsertNotificationPreference(user, 'feed_mention', { in_app: false }, start),
        upsertNotificationPreference(user, 'feed_mention', { push: false }, start),
      ])
      expect(await getNotificationPreference(user, 'feed_mention')).toMatchObject({
        in_app: false,
        push: false,
      })
    })
  })
})
