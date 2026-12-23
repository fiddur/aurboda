import { DROPBOX_DEFAULT_FOLDER } from '@aurboda/api-spec'

import { query } from './connection.ts'

export interface DropboxFolder {
  folder_path: string
  cursor: string | null
  /** The connected account's email, kept so showing it needs no Dropbox call. */
  account_email: string | null
}

export const getDropboxFolder = async (user: string): Promise<DropboxFolder> => {
  const result = await query<DropboxFolder>(
    user,
    `SELECT folder_path, cursor, account_email FROM dropbox_folder WHERE singleton`,
  )
  const row = result.rows[0]
  return row
    ? { account_email: row.account_email, cursor: row.cursor, folder_path: row.folder_path }
    : { account_email: null, cursor: null, folder_path: DROPBOX_DEFAULT_FOLDER }
}

export const setDropboxAccountEmail = async (user: string, email: string | null): Promise<void> => {
  await query(
    user,
    `INSERT INTO dropbox_folder (singleton, account_email, updated_at)
     VALUES (true, $1, NOW())
     ON CONFLICT (singleton) DO UPDATE SET account_email = EXCLUDED.account_email, updated_at = NOW()`,
    [email],
  )
}

/** A different folder drops the cursor, so the next pass lists the new folder from the start. */
export const setDropboxFolderPath = async (user: string, folderPath: string): Promise<void> => {
  await query(
    user,
    `INSERT INTO dropbox_folder (singleton, folder_path, cursor, updated_at)
     VALUES (true, $1, NULL, NOW())
     ON CONFLICT (singleton) DO UPDATE SET
       folder_path = EXCLUDED.folder_path,
       cursor = CASE WHEN dropbox_folder.folder_path = EXCLUDED.folder_path THEN dropbox_folder.cursor END,
       updated_at = NOW()`,
    [folderPath],
  )
}

/**
 * Stores the cursor of a listing of `folderPath`, unless the folder was changed meanwhile: a cursor
 * belongs to the folder it lists. Answers whether it was stored.
 */
export const setDropboxCursor = async (
  user: string,
  folderPath: string,
  cursor: string | null,
): Promise<boolean> => {
  const result = await query(
    user,
    `INSERT INTO dropbox_folder (singleton, folder_path, cursor, updated_at)
     VALUES (true, $1, $2, NOW())
     ON CONFLICT (singleton) DO UPDATE SET cursor = EXCLUDED.cursor, updated_at = NOW()
       WHERE dropbox_folder.folder_path = EXCLUDED.folder_path`,
    [folderPath, cursor],
  )
  return (result.rowCount ?? 0) > 0
}

export const clearDropboxCursor = async (user: string): Promise<void> => {
  await query(user, `UPDATE dropbox_folder SET cursor = NULL, updated_at = NOW() WHERE singleton`)
}
