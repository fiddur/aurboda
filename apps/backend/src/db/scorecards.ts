import type { ScorecardArea } from '@aurboda/api-spec'

import { query, withUserTransaction } from './connection.ts'

export interface ScorecardRecord {
  id: string
  name: string
  areas: ScorecardArea[]
  created_at: Date
  updated_at: Date
}

export interface ScorecardInput {
  name: string
  areas: ScorecardArea[]
}

const COLUMNS = 'id, name, areas, created_at, updated_at'

const LIVE = `SELECT id FROM scorecards WHERE deleted_at IS NULL ORDER BY created_at DESC, id DESC LIMIT 1`

/** The user's scorecard: the most recently created live row. */
export const getScorecard = async (user: string): Promise<ScorecardRecord | null> => {
  const result = await query<ScorecardRecord>(user, `SELECT ${COLUMNS} FROM scorecards WHERE id = (${LIVE})`)
  return result.rows[0] ?? null
}

/** Replaces the live scorecard's name and areas, or creates one when there is none. */
export const saveScorecard = (user: string, input: ScorecardInput): Promise<ScorecardRecord> =>
  withUserTransaction(user, async (tx) => {
    await query(tx, `SELECT pg_advisory_xact_lock(hashtext('scorecards'))`)
    const params = [input.name, JSON.stringify(input.areas)]
    const updated = await query<ScorecardRecord>(
      tx,
      `UPDATE scorecards SET name = $1, areas = $2::jsonb, updated_at = NOW()
        WHERE id = (${LIVE})
        RETURNING ${COLUMNS}`,
      params,
    )
    if (updated.rows[0]) return updated.rows[0]
    const inserted = await query<ScorecardRecord>(
      tx,
      `INSERT INTO scorecards (name, areas) VALUES ($1, $2::jsonb) RETURNING ${COLUMNS}`,
      params,
    )
    return inserted.rows[0] as ScorecardRecord
  })

/** Soft-deletes the live scorecard; false when there is none. */
export const deleteScorecard = async (user: string): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE scorecards SET deleted_at = NOW(), updated_at = NOW() WHERE deleted_at IS NULL`,
  )
  return (result.rowCount ?? 0) > 0
}

/** Whether the user has a deleted scorecard. */
export const hasDeletedScorecard = async (user: string): Promise<boolean> => {
  const result = await query<{ exists: boolean }>(
    user,
    `SELECT EXISTS (SELECT 1 FROM scorecards WHERE deleted_at IS NOT NULL) AS exists`,
  )
  return result.rows[0]?.exists ?? false
}

/** Restores the most recently deleted scorecard, only while there is no live one; null when nothing was restored. */
export const restoreScorecard = async (user: string): Promise<ScorecardRecord | null> => {
  const result = await query<ScorecardRecord>(
    user,
    `UPDATE scorecards SET deleted_at = NULL, updated_at = NOW()
      WHERE id = (
        SELECT id FROM scorecards WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC, created_at DESC, id DESC LIMIT 1
      )
        AND NOT EXISTS (SELECT 1 FROM scorecards WHERE deleted_at IS NULL)
      RETURNING ${COLUMNS}`,
  )
  return result.rows[0] ?? null
}

/** The live scorecard's map of row id to the `at` of the result last reminded about; `{}` without a scorecard. */
export const getScorecardReminded = async (user: string): Promise<Record<string, string>> => {
  const result = await query<{ reminded: Record<string, string> }>(
    user,
    `SELECT reminded FROM scorecards WHERE id = (${LIVE})`,
  )
  return result.rows[0]?.reminded ?? {}
}

/** Replaces the live scorecard's reminded map; does nothing without a scorecard. */
export const setScorecardReminded = async (user: string, reminded: Record<string, string>): Promise<void> => {
  await query(user, `UPDATE scorecards SET reminded = $1::jsonb WHERE id = (${LIVE})`, [
    JSON.stringify(reminded),
  ])
}
