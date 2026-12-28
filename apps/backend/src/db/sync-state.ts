import type { Queryable } from './pool.ts'
import type { SyncState } from './types.ts'

import { query } from './connection.ts'
import { mapSyncStateRow } from './row-mappers.ts'

export const getSyncState = async (
  user: string,
  provider: string,
  dataType: string,
): Promise<SyncState | null> => {
  const result = await query(
    user,
    `SELECT id, provider, data_type, last_sync_time, sync_start_date, status, error_message, retry_after, updated_at,
            history_version, history_cursor, auth_failed_at
     FROM sync_state
     WHERE provider = $1 AND data_type = $2`,
    [provider, dataType],
  )

  if (result.rows.length === 0) return null

  return mapSyncStateRow(result.rows[0])
}

export const upsertSyncState = async (user: string | Queryable, state: SyncState) => {
  await query(
    user,
    `INSERT INTO sync_state (provider, data_type, last_sync_time, sync_start_date, status, error_message, retry_after,
                             auth_failed_at, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (provider, data_type) DO UPDATE SET
       last_sync_time = COALESCE(EXCLUDED.last_sync_time, sync_state.last_sync_time),
       sync_start_date = COALESCE(EXCLUDED.sync_start_date, sync_state.sync_start_date),
       status = EXCLUDED.status,
       error_message = EXCLUDED.error_message,
       retry_after = EXCLUDED.retry_after,
       auth_failed_at = CASE WHEN EXCLUDED.status = 'idle' THEN NULL
                             ELSE COALESCE(sync_state.auth_failed_at, EXCLUDED.auth_failed_at) END,
       updated_at = NOW()`,
    [
      state.provider,
      state.data_type,
      state.last_sync_time,
      state.sync_start_date,
      state.status,
      state.error_message,
      state.retry_after,
      state.auth_failed_at ?? null,
    ],
  )
}

/**
 * Sets how far the data type's history import has come: the version it finished at (null while unfinished) and where
 * a resumable one stopped (null when there is nothing to resume). The row must exist (`upsertSyncState` makes it).
 */
export const setSyncHistory = async (
  user: string,
  provider: string,
  dataType: string,
  history: { version: number | null; cursor: Date | null },
) => {
  await query(
    user,
    `UPDATE sync_state SET history_version = $3, history_cursor = $4, updated_at = NOW()
      WHERE provider = $1 AND data_type = $2`,
    [provider, dataType, history.version, history.cursor],
  )
}

export const getAllSyncStates = async (user: string, provider: string): Promise<SyncState[]> => {
  const result = await query(
    user,
    `SELECT id, provider, data_type, last_sync_time, sync_start_date, status, error_message, retry_after, updated_at,
            history_version, history_cursor, auth_failed_at
     FROM sync_state
     WHERE provider = $1
     ORDER BY data_type`,
    [provider],
  )

  return result.rows.map(mapSyncStateRow)
}

export const resetSyncState = async (user: string, provider: string, dataType?: string) => {
  if (dataType) {
    await query(user, `DELETE FROM sync_state WHERE provider = $1 AND data_type = $2`, [provider, dataType])
  } else {
    await query(user, `DELETE FROM sync_state WHERE provider = $1`, [provider])
  }
}

export const listSyncAuthFailures = async (
  user: string,
): Promise<{ provider: string; data_type: string; auth_failed_at: Date }[]> => {
  const result = await query(
    user,
    `SELECT provider, data_type, auth_failed_at FROM sync_state WHERE auth_failed_at IS NOT NULL`,
  )
  return result.rows.map((row) => ({
    auth_failed_at: new Date(row.auth_failed_at),
    data_type: row.data_type,
    provider: row.provider,
  }))
}

/** For providers with new credentials: forgets their refusals and the waits after an error, but keeps a rate-limit hold. */
export const clearSyncAuthFailures = async (user: string, providers: string[]): Promise<void> => {
  await query(
    user,
    `UPDATE sync_state
        SET auth_failed_at = NULL, retry_after = CASE WHEN status = 'error' THEN NULL ELSE retry_after END
      WHERE provider = ANY($1)`,
    [providers],
  )
}
