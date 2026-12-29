import { CONFIRMATION_WAIT_DAYS, type NotificationAction } from '@aurboda/api-spec'

import type { NotificationPageRow, NotificationPreferenceRecord, NotificationRecord } from './types.ts'

import { query } from './connection.ts'

const NOTIFICATION_COLUMNS =
  'id, type, title, body, link, data, actions, dedupe_key, in_app, push, read_at, created_at'

export interface NotificationInsert {
  type: string
  title: string
  body?: string | null
  link?: string | null
  data?: Record<string, unknown> | null
  actions?: NotificationAction[]
  dedupe_key?: string | null
  in_app: boolean
  push: boolean
}

/** Null when `dedupe_key` was already used: the earlier notification stands. */
export const insertNotification = async (
  user: string,
  input: NotificationInsert,
): Promise<NotificationRecord | null> => {
  const result = await query<NotificationRecord>(
    user,
    `INSERT INTO notifications (type, title, body, link, data, dedupe_key, in_app, push, actions)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (dedupe_key) DO NOTHING
     RETURNING ${NOTIFICATION_COLUMNS}`,
    [
      input.type,
      input.title,
      input.body ?? null,
      input.link ?? null,
      input.data == null ? null : JSON.stringify(input.data),
      input.dedupe_key ?? null,
      input.in_app,
      input.push,
      JSON.stringify(input.actions ?? []),
    ],
  )
  return result.rows[0] ?? null
}

export const getNotificationById = async (user: string, id: string): Promise<NotificationRecord | null> => {
  const result = await query<NotificationRecord>(
    user,
    `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE id = $1`,
    [id],
  )
  return result.rows[0] ?? null
}

export type NotificationTarget = { id: string } | { dedupe_key: string }

export interface NotificationRevisionPatch {
  title?: string
  body?: string | null
  link?: string | null
  data?: Record<string, unknown> | null
  actions?: NotificationAction[]
  mark_read?: boolean
  /** Frees the dedupe key, so that raising it again stores a new notification. */
  release_dedupe_key?: boolean
}

const revisionSets = (patch: NotificationRevisionPatch): { sets: string[]; params: unknown[] } => {
  const sets: string[] = []
  const params: unknown[] = []
  const set = (column: string, value: unknown): void => {
    params.push(value)
    sets.push(`${column} = $${params.length}`)
  }
  if (patch.title !== undefined) set('title', patch.title)
  if (patch.body !== undefined) set('body', patch.body)
  if (patch.link !== undefined) set('link', patch.link)
  if (patch.data !== undefined) set('data', patch.data === null ? null : JSON.stringify(patch.data))
  if (patch.actions !== undefined) set('actions', JSON.stringify(patch.actions))
  if (patch.mark_read === true) sets.push('read_at = COALESCE(read_at, NOW())')
  if (patch.release_dedupe_key === true) sets.push('dedupe_key = NULL')
  return { params, sets }
}

/**
 * Updates only the fields given. `created_at` stays, so a poller's high-water mark does not
 * deliver the revised row again. Null when nothing matched.
 */
export const reviseNotification = async (
  user: string,
  target: NotificationTarget,
  patch: NotificationRevisionPatch,
): Promise<NotificationRecord | null> => {
  const { params, sets } = revisionSets(patch)
  params.push('id' in target ? target.id : target.dedupe_key)
  const where = `${'id' in target ? 'id' : 'dedupe_key'} = $${params.length}`
  const sql =
    sets.length === 0
      ? `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE ${where}`
      : `UPDATE notifications SET ${sets.join(', ')} WHERE ${where} RETURNING ${NOTIFICATION_COLUMNS}`
  const result = await query<NotificationRecord>(user, sql, params)
  return result.rows[0] ?? null
}

/**
 * `reviseNotification` for the notifications with any of these dedupe keys that still offer
 * actions, in one statement. A patch that clears the actions closes them, so a second call
 * finds nothing to revise.
 */
export const reviseOpenNotifications = async (
  user: string,
  dedupeKeys: string[],
  patch: NotificationRevisionPatch,
): Promise<NotificationRecord[]> => {
  if (dedupeKeys.length === 0) return []
  const { params, sets } = revisionSets(patch)
  params.push(dedupeKeys)
  const where = `dedupe_key = ANY($${params.length}) AND actions <> '[]'::jsonb`
  const sql =
    sets.length === 0
      ? `SELECT ${NOTIFICATION_COLUMNS} FROM notifications WHERE ${where}`
      : `UPDATE notifications SET ${sets.join(', ')} WHERE ${where} RETURNING ${NOTIFICATION_COLUMNS}`
  const result = await query<NotificationRecord>(user, sql, params)
  return result.rows
}

/** The notifications of a type that still offer actions and whose `data` contains `data`. */
export const listOpenNotifications = async (
  user: string,
  type: string,
  data: Record<string, unknown>,
): Promise<NotificationRecord[]> => {
  const result = await query<NotificationRecord>(
    user,
    `SELECT ${NOTIFICATION_COLUMNS} FROM notifications
     WHERE type = $1 AND actions <> '[]'::jsonb AND data @> $2::jsonb
     ORDER BY created_at, id`,
    [type, JSON.stringify(data)],
  )
  return result.rows
}

export interface NotificationCursor {
  /** `created_at` as Postgres text (µs precision). */
  created_at: string
  id: string
}

/**
 * A `confirm_wait` in its three days. It must reach every device first: it stays unread, since one that was read is not
 * pushed any more, and it is listed before newer ones.
 */
const COMES_FIRST = `(type = 'confirm_wait' AND created_at > NOW() - INTERVAL '${CONFIRMATION_WAIT_DAYS} days')`

export interface ListNotificationsOptions {
  /** Null for all of them. */
  limit: number | null
  before?: NotificationCursor
  unread_only?: boolean
  /** Rows meant for push (`push = true`) instead of the in-app ones. */
  push_only?: boolean
  after?: Date
  ids?: string[]
  /** Only those listed before newer ones, or only the others. */
  comes_first?: boolean
}

/**
 * Newest first, keyset-paginated on `(created_at, id)`. `after` compares at millisecond
 * precision: a poller's high-water mark is the ISO `created_at` it was served, which has lost
 * the microseconds, and the row it came from must not be served again.
 */
export const listNotifications = async (
  user: string,
  options: ListNotificationsOptions,
): Promise<NotificationPageRow[]> => {
  const result = await query<NotificationPageRow>(
    user,
    `SELECT ${NOTIFICATION_COLUMNS}, created_at::text AS cursor_ts FROM notifications
     WHERE (CASE WHEN $2::boolean THEN push ELSE in_app END)
       AND (NOT $3::boolean OR read_at IS NULL)
       AND ($4::timestamptz IS NULL OR date_trunc('milliseconds', created_at) > $4::timestamptz)
       AND ($5::timestamptz IS NULL OR (created_at, id) < ($5::timestamptz, $6::uuid))
       AND ($7::uuid[] IS NULL OR id = ANY($7::uuid[]))
       AND ($8::boolean IS NULL OR ${COMES_FIRST} = $8::boolean)
     ORDER BY created_at DESC, id DESC
     LIMIT $1`,
    [
      options.limit,
      options.push_only === true,
      options.unread_only === true,
      options.after ?? null,
      options.before?.created_at ?? null,
      options.before?.id ?? null,
      options.ids ?? null,
      options.comes_first ?? null,
    ],
  )
  return result.rows
}

export const countUnreadNotifications = async (user: string): Promise<number> => {
  const result = await query<{ count: string }>(
    user,
    'SELECT COUNT(*) AS count FROM notifications WHERE in_app AND read_at IS NULL',
  )
  return Number(result.rows[0]?.count ?? 0)
}

/** Keeps the first `read_at` of an already read row. Null when there is no such row. */
export const markNotificationRead = async (user: string, id: string): Promise<NotificationRecord | null> => {
  const result = await query<NotificationRecord>(
    user,
    `UPDATE notifications SET read_at = CASE WHEN ${COMES_FIRST} THEN read_at ELSE COALESCE(read_at, NOW()) END
     WHERE id = $1
     RETURNING ${NOTIFICATION_COLUMNS}`,
    [id],
  )
  return result.rows[0] ?? null
}

export const markAllNotificationsRead = async (user: string): Promise<number> => {
  const result = await query(
    user,
    `UPDATE notifications SET read_at = NOW() WHERE read_at IS NULL AND NOT ${COMES_FIRST}`,
  )
  return result.rowCount ?? 0
}

export const listUnreadNotificationsByType = async (
  user: string,
  type: string,
): Promise<NotificationRecord[]> => {
  const result = await query<NotificationRecord>(
    user,
    `SELECT ${NOTIFICATION_COLUMNS} FROM notifications
     WHERE type = $1 AND read_at IS NULL
     ORDER BY created_at, id`,
    [type],
  )
  return result.rows
}

export const markNotificationsReadByType = async (user: string, type: string): Promise<number> => {
  const result = await query(
    user,
    'UPDATE notifications SET read_at = NOW() WHERE type = $1 AND read_at IS NULL',
    [type],
  )
  return result.rowCount ?? 0
}

/**
 * Marks read every unread `reminder` notification this reminder raised, except the one with
 * `exceptDedupeKey`: the scheduler calls this on every tick while an occurrence is due, and must
 * not withdraw the occurrence it is raising.
 */
export const markReminderNotificationsRead = async (
  user: string,
  reminderId: string,
  exceptDedupeKey?: string,
): Promise<number> => {
  const result = await query(
    user,
    `UPDATE notifications SET read_at = NOW()
     WHERE type = 'reminder' AND read_at IS NULL AND data->>'reminder_id' = $1
       AND dedupe_key IS DISTINCT FROM $2`,
    [reminderId, exceptDedupeKey ?? null],
  )
  return result.rowCount ?? 0
}

/**
 * Marks read the `check_in_due` notifications of this form for these slots (ISO instants) and clears
 * their actions: the slot is done or skipped, so Done and Skip have nothing left to do.
 */
export const markCheckInDueNotificationsRead = async (
  user: string,
  formId: string,
  scheduledFor: readonly string[],
): Promise<number> => {
  if (scheduledFor.length === 0) return 0
  const result = await query(
    user,
    `UPDATE notifications SET read_at = COALESCE(read_at, NOW()), actions = '[]'::jsonb
     WHERE type = 'check_in_due' AND (read_at IS NULL OR actions <> '[]'::jsonb) AND data->>'form_id' = $1
       AND data->>'scheduled_for' = ANY($2::text[])`,
    [formId, scheduledFor],
  )
  return result.rowCount ?? 0
}

/** Deletes read rows created before `readBefore` and every row created before `anyBefore`. */
export const pruneNotifications = async (
  user: string,
  readBefore: Date,
  anyBefore: Date,
): Promise<number> => {
  const result = await query(
    user,
    `DELETE FROM notifications
     WHERE (read_at IS NOT NULL AND created_at < $1) OR created_at < $2`,
    [readBefore, anyBefore],
  )
  return result.rowCount ?? 0
}

export const listNotificationPreferences = async (user: string): Promise<NotificationPreferenceRecord[]> => {
  const result = await query<NotificationPreferenceRecord>(
    user,
    'SELECT type, in_app, push, updated_at FROM notification_preferences ORDER BY type',
  )
  return result.rows
}

export const getNotificationPreference = async (
  user: string,
  type: string,
): Promise<NotificationPreferenceRecord | null> => {
  const result = await query<NotificationPreferenceRecord>(
    user,
    'SELECT type, in_app, push, updated_at FROM notification_preferences WHERE type = $1',
    [type],
  )
  return result.rows[0] ?? null
}

export interface NotificationPreferencePatch {
  in_app?: boolean
  push?: boolean
}

/** Where a new row's left-out sides come from: `from_type`'s stored row when it has one, else `defaults`. */
export interface NotificationPreferenceStart {
  defaults: { in_app: boolean; push: boolean }
  from_type?: string
}

/**
 * A side left out keeps its stored value, or starts from `start` for a new row. One statement, so two
 * concurrent updates of different sides both land.
 */
export const upsertNotificationPreference = async (
  user: string,
  type: string,
  patch: NotificationPreferencePatch,
  start: NotificationPreferenceStart = { defaults: { in_app: true, push: true } },
): Promise<NotificationPreferenceRecord> => {
  const result = await query<NotificationPreferenceRecord>(
    user,
    `INSERT INTO notification_preferences (type, in_app, push)
     SELECT $1, COALESCE($2::boolean, f.in_app, $5::boolean), COALESCE($3::boolean, f.push, $6::boolean)
       FROM (VALUES (1)) AS one (x)
       LEFT JOIN notification_preferences f ON f.type = $4::text
     ON CONFLICT (type) DO UPDATE SET
       in_app = COALESCE($2::boolean, notification_preferences.in_app),
       push = COALESCE($3::boolean, notification_preferences.push),
       updated_at = NOW()
     RETURNING type, in_app, push, updated_at`,
    [
      type,
      patch.in_app ?? null,
      patch.push ?? null,
      start.from_type ?? null,
      start.defaults.in_app,
      start.defaults.push,
    ],
  )
  return result.rows[0]!
}
