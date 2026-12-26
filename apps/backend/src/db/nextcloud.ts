import { query, withUserTransaction } from './connection.ts'

export interface NextcloudConnection {
  /** The base every request is built from, without a trailing slash. */
  server_url: string
  login_name: string
  /** What the DAV paths carry; it differs from the login name for one who signs in with an email. */
  user_id: string
  app_password: string
}

export interface NextcloudLogin {
  server_url: string
  poll_endpoint: string
  poll_token: string
  login_url: string
  started_at: Date
}

export interface ChosenNextcloudCalendar {
  /** The collection's path as Nextcloud gave it, percent-encoding included. */
  href: string
  /** The calendar name its events carry in Aurboda. */
  name: string
  display_name: string
  color?: string
}

export interface NextcloudCalendarRow {
  href: string
  name: string
  display_name: string | null
  color: string | null
  ctag: string | null
  last_synced_at: Date | null
  error: string | null
}

/** A file or folder handled by a sync pass. */
export interface NextcloudFileSeen {
  /** Below the user's files, decoded, starting with `/`; a folder's ends with `/`. */
  path: string
  etag: string
  /** For a folder, when everything in it was last listed. */
  seen_at: Date
}

export const getNextcloudConnection = async (user: string): Promise<NextcloudConnection | null> => {
  const result = await query<NextcloudConnection>(
    user,
    `SELECT server_url, login_name, user_id, app_password FROM nextcloud_connection WHERE singleton`,
  )
  return result.rows[0] ?? null
}

export const setNextcloudConnection = async (
  user: string,
  { app_password, login_name, server_url, user_id }: NextcloudConnection,
): Promise<void> => {
  await query(
    user,
    `INSERT INTO nextcloud_connection (singleton, server_url, login_name, user_id, app_password, connected_at)
     VALUES (true, $1, $2, $3, $4, NOW())
     ON CONFLICT (singleton) DO UPDATE SET
       server_url = EXCLUDED.server_url,
       login_name = EXCLUDED.login_name,
       user_id = EXCLUDED.user_id,
       app_password = EXCLUDED.app_password,
       connected_at = NOW()`,
    [server_url, login_name, user_id, app_password],
  )
}

export const deleteNextcloudConnection = async (user: string): Promise<void> => {
  await query(user, `DELETE FROM nextcloud_connection`)
}

export const getNextcloudLogin = async (user: string): Promise<NextcloudLogin | null> => {
  const result = await query<NextcloudLogin>(
    user,
    `SELECT server_url, poll_endpoint, poll_token, login_url, started_at FROM nextcloud_login WHERE singleton`,
  )
  return result.rows[0] ?? null
}

export const setNextcloudLogin = async (
  user: string,
  { login_url, poll_endpoint, poll_token, server_url, started_at }: NextcloudLogin,
): Promise<void> => {
  await query(
    user,
    `INSERT INTO nextcloud_login (singleton, server_url, poll_endpoint, poll_token, login_url, started_at)
     VALUES (true, $1, $2, $3, $4, $5)
     ON CONFLICT (singleton) DO UPDATE SET
       server_url = EXCLUDED.server_url,
       poll_endpoint = EXCLUDED.poll_endpoint,
       poll_token = EXCLUDED.poll_token,
       login_url = EXCLUDED.login_url,
       started_at = EXCLUDED.started_at`,
    [server_url, poll_endpoint, poll_token, login_url, started_at],
  )
}

export const deleteNextcloudLogin = async (user: string): Promise<void> => {
  await query(user, `DELETE FROM nextcloud_login`)
}

export const getNextcloudCalendars = async (user: string): Promise<NextcloudCalendarRow[]> => {
  const result = await query<NextcloudCalendarRow>(
    user,
    `SELECT href, name, display_name, color, ctag, last_synced_at, error FROM nextcloud_calendars ORDER BY name`,
  )
  return result.rows
}

/** Makes these the chosen calendars. One that stays chosen keeps its name, ctag, last sync and error. */
export const setNextcloudCalendars = async (
  user: string,
  calendars: ChosenNextcloudCalendar[],
): Promise<void> =>
  withUserTransaction(user, async (tx) => {
    await query(tx, `DELETE FROM nextcloud_calendars WHERE href <> ALL($1::text[])`, [
      calendars.map(({ href }) => href),
    ])
    for (const { color, display_name, href, name } of calendars) {
      await query(
        tx,
        `INSERT INTO nextcloud_calendars (href, name, display_name, color)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (href) DO UPDATE SET display_name = EXCLUDED.display_name, color = EXCLUDED.color`,
        [href, name, display_name, color ?? null],
      )
    }
  })

export const setNextcloudCalendarSynced = async (
  user: string,
  href: string,
  { ctag, synced_at }: { ctag: string | undefined; synced_at: Date },
): Promise<void> => {
  await query(
    user,
    `UPDATE nextcloud_calendars SET ctag = $2, last_synced_at = $3, error = NULL WHERE href = $1`,
    [href, ctag ?? null, synced_at],
  )
}

export const setNextcloudCalendarError = async (user: string, href: string, error: string): Promise<void> => {
  await query(user, `UPDATE nextcloud_calendars SET error = $2 WHERE href = $1`, [href, error])
}

export const resetNextcloudCalendarSync = async (user: string): Promise<void> => {
  await query(user, `UPDATE nextcloud_calendars SET ctag = NULL, last_synced_at = NULL`)
}

export const getNextcloudFilesFolder = async (user: string): Promise<string | null> => {
  const result = await query<{ folder_path: string }>(
    user,
    `SELECT folder_path FROM nextcloud_files_folder WHERE singleton`,
  )
  return result.rows[0]?.folder_path ?? null
}

/** Another folder, or none, also forgets which files were handled. */
export const setNextcloudFilesFolder = async (user: string, path: string | null): Promise<void> =>
  withUserTransaction(user, async (tx) => {
    const { rows } = await query<{ folder_path: string }>(
      tx,
      `SELECT folder_path FROM nextcloud_files_folder`,
    )
    if (path !== null && rows[0]?.folder_path === path) return
    await query(tx, `DELETE FROM nextcloud_files_seen`)
    await query(tx, `DELETE FROM nextcloud_files_folder`)
    if (path !== null) await query(tx, `INSERT INTO nextcloud_files_folder (folder_path) VALUES ($1)`, [path])
  })

export const listNextcloudFilesSeen = async (user: string): Promise<NextcloudFileSeen[]> => {
  const result = await query<NextcloudFileSeen>(
    user,
    `SELECT path, etag, seen_at FROM nextcloud_files_seen ORDER BY path`,
  )
  return result.rows
}

export const markNextcloudFileSeen = async (
  user: string,
  { etag, path, seen_at }: NextcloudFileSeen,
): Promise<void> => {
  await query(
    user,
    `INSERT INTO nextcloud_files_seen (path, etag, seen_at) VALUES ($1, $2, $3)
     ON CONFLICT (path) DO UPDATE SET etag = EXCLUDED.etag, seen_at = EXCLUDED.seen_at`,
    [path, etag, seen_at],
  )
}

export const deleteNextcloudFilesSeen = async (user: string, paths: string[]): Promise<void> => {
  await query(user, `DELETE FROM nextcloud_files_seen WHERE path = ANY($1::text[])`, [paths])
}

/** The folder and everything below it; its path ends with `/`. */
export const deleteNextcloudFilesSeenBelow = async (user: string, folderPath: string): Promise<void> => {
  await query(user, `DELETE FROM nextcloud_files_seen WHERE starts_with(path, $1)`, [folderPath])
}

export const clearNextcloudFilesSeen = async (user: string): Promise<void> => {
  await query(user, `DELETE FROM nextcloud_files_seen`)
}
