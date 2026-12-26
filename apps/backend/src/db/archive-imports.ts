import type {
  ArchiveImportCounts,
  ArchiveImportOutcome,
  ArchiveImportRunStatus,
  ArchiveImportSource,
} from '@aurboda/api-spec'
import type { QueryResultRow } from 'pg'

import { archiveImportItemHasStartMs, archiveImportItemStartMs } from '../schema/archive-imports.ts'
import { query } from './connection.ts'

export interface ArchiveImportRunRecord {
  id: string
  source: ArchiveImportSource
  status: ArchiveImportRunStatus
  warnings: string[]
  created_at: Date
  updated_at: Date
  completed_at: Date | null
  counts: ArchiveImportCounts
}

export interface ArchiveImportItemRecord {
  run_id: string
  key: string
  data: unknown
  outcome: ArchiveImportOutcome
  message: string | null
  activity_id: string | null
  updated_at: Date
}

export interface ArchiveImportIndexItem {
  key: string
  data: unknown
}

export interface ArchiveImportItemOutcome {
  key: string
  outcome: ArchiveImportOutcome
  message?: string
  activity_id?: string
}

const RUN_SELECT = `
  SELECT r.id, r.source, r.status, r.warnings, r.created_at, r.updated_at, r.completed_at,
         COALESCE((SELECT jsonb_object_agg(c.outcome, c.n)
                     FROM (SELECT i.outcome, COUNT(*)::int AS n
                             FROM archive_import_items i
                            WHERE i.run_id = r.id
                            GROUP BY i.outcome) c), '{}'::jsonb) AS counts
    FROM archive_import_runs r`

const ITEM_COLUMNS = 'run_id, item_key, data, outcome, message, activity_id, updated_at'

const mapCounts = (raw: Record<string, number>): ArchiveImportCounts => ({
  duplicate: raw.duplicate ?? 0,
  failed: raw.failed ?? 0,
  imported: raw.imported ?? 0,
  indexed: raw.indexed ?? 0,
  skipped: raw.skipped ?? 0,
  updated: raw.updated ?? 0,
})

const mapRun = (row: QueryResultRow): ArchiveImportRunRecord => ({
  completed_at: row.completed_at ? new Date(row.completed_at) : null,
  counts: mapCounts(row.counts ?? {}),
  created_at: new Date(row.created_at),
  id: row.id,
  source: row.source,
  status: row.status,
  updated_at: new Date(row.updated_at),
  warnings: Array.isArray(row.warnings) ? row.warnings : [],
})

const mapItem = (row: QueryResultRow): ArchiveImportItemRecord => ({
  activity_id: row.activity_id ?? null,
  data: row.data ?? null,
  key: row.item_key,
  message: row.message ?? null,
  outcome: row.outcome,
  run_id: row.run_id,
  updated_at: new Date(row.updated_at),
})

/** What opened a run: a manual upload, or a server-side pass or webhook that imports on its own. */
export type ArchiveImportOrigin = 'manual' | 'dropbox' | 'wahoo' | 'wahoo_webhook' | 'nextcloud'

/** Starts a run, abandoning any run of the same source and origin still open. */
export const createArchiveImportRun = async (
  user: string,
  source: ArchiveImportSource,
  origin: ArchiveImportOrigin = 'manual',
): Promise<ArchiveImportRunRecord> => {
  const result = await query(
    user,
    `WITH abandoned AS (
       UPDATE archive_import_runs SET status = 'abandoned', updated_at = NOW()
        WHERE source = $1 AND origin = $2 AND status = 'open'
     )
     INSERT INTO archive_import_runs (source, origin) VALUES ($1, $2)
     RETURNING id, source, status, warnings, created_at, updated_at, completed_at, '{}'::jsonb AS counts`,
    [source, origin],
  )
  return mapRun(result.rows[0])
}

export const getArchiveImportRun = async (
  user: string,
  id: string,
): Promise<ArchiveImportRunRecord | null> => {
  const result = await query(user, `${RUN_SELECT} WHERE r.id = $1`, [id])
  return result.rows[0] ? mapRun(result.rows[0]) : null
}

export const listArchiveImportRuns = async (
  user: string,
  options: { source?: ArchiveImportSource; limit: number },
): Promise<ArchiveImportRunRecord[]> => {
  const result = await query(
    user,
    `${RUN_SELECT}
      WHERE ($1::text IS NULL OR r.source = $1)
      ORDER BY r.created_at DESC
      LIMIT $2`,
    [options.source ?? null, options.limit],
  )
  return result.rows.map(mapRun)
}

/** Completing a run stamps `completed_at`; fields left out stay as they are. */
export const updateArchiveImportRun = async (
  user: string,
  id: string,
  fields: { status?: ArchiveImportRunStatus; warnings?: string[] },
): Promise<void> => {
  await query(
    user,
    `UPDATE archive_import_runs
        SET status = COALESCE($2, status),
            warnings = COALESCE($3::jsonb, warnings),
            completed_at = CASE WHEN $2 = 'completed' THEN NOW() ELSE completed_at END,
            updated_at = NOW()
      WHERE id = $1`,
    [id, fields.status ?? null, fields.warnings ? JSON.stringify(fields.warnings) : null],
  )
}

/**
 * Records the entries an index lists as `indexed`. An entry already recorded keeps its outcome, and takes
 * the new data only while it is still `indexed`. A key given twice keeps the last.
 */
export const upsertArchiveImportIndexItems = async (
  user: string,
  runId: string,
  items: ArchiveImportIndexItem[],
): Promise<void> => {
  if (items.length === 0) return
  const byKey = new Map(items.map((item) => [item.key, item]))
  await query(
    user,
    `INSERT INTO archive_import_items (run_id, item_key, data, outcome)
     SELECT $1, t.key, t.data, 'indexed'
       FROM jsonb_to_recordset($2::jsonb) AS t(key text, data jsonb)
     ON CONFLICT (run_id, item_key) DO UPDATE
        SET data = EXCLUDED.data, updated_at = NOW()
      WHERE archive_import_items.outcome = 'indexed'`,
    [runId, JSON.stringify([...byKey.values()].map(({ data, key }) => ({ data: data ?? null, key })))],
  )
}

const MERGE_BATCH_SIZE = 1000

/**
 * Merges data into items, for an index whose entries come in pieces from several files: each item's data becomes its
 * stored data with these keys set over it. An item not recorded yet is recorded as `indexed`; one recorded keeps its
 * outcome. A key given twice merges both, in order.
 */
export const mergeArchiveImportIndexItemData = async (
  user: string,
  runId: string,
  items: { key: string; data: Record<string, unknown> }[],
): Promise<void> => {
  const byKey = new Map<string, Record<string, unknown>>()
  for (const { data, key } of items) byKey.set(key, { ...byKey.get(key), ...data })
  const rows = [...byKey].map(([key, data]) => ({ data, key }))
  for (let i = 0; i < rows.length; i += MERGE_BATCH_SIZE) {
    await query(
      user,
      `INSERT INTO archive_import_items (run_id, item_key, data, outcome)
       SELECT $1, t.key, t.data, 'indexed'
         FROM jsonb_to_recordset($2::jsonb) AS t(key text, data jsonb)
       ON CONFLICT (run_id, item_key) DO UPDATE
          SET data = COALESCE(archive_import_items.data, '{}'::jsonb) || EXCLUDED.data, updated_at = NOW()`,
      [runId, JSON.stringify(rows.slice(i, i + MERGE_BATCH_SIZE))],
    )
  }
}

export const getArchiveImportItem = async (
  user: string,
  runId: string,
  key: string,
): Promise<ArchiveImportItemRecord | null> => {
  const result = await query(
    user,
    `SELECT ${ITEM_COLUMNS} FROM archive_import_items WHERE run_id = $1 AND item_key = $2`,
    [runId, key],
  )
  return result.rows[0] ? mapItem(result.rows[0]) : null
}

export const getArchiveImportItems = async (
  user: string,
  runId: string,
  keys: string[],
): Promise<ArchiveImportItemRecord[]> => {
  if (keys.length === 0) return []
  const result = await query(
    user,
    `SELECT ${ITEM_COLUMNS} FROM archive_import_items WHERE run_id = $1 AND item_key = ANY($2::text[])`,
    [runId, keys],
  )
  return result.rows.map(mapItem)
}

/** @internal Exported for testing that the index on the items' start applies. */
export const _ITEMS_IN_RANGE_SQL = `
  SELECT ${ITEM_COLUMNS} FROM archive_import_items
   WHERE run_id = $1
     AND ${archiveImportItemHasStartMs}
     AND ${archiveImportItemStartMs} BETWEEN $2 AND $3
   ORDER BY item_key`

/** The items whose data has a number `start_ms` between `min` and `max` (inclusive), in key order. */
export const findArchiveImportItemsInRange = async (
  user: string,
  runId: string,
  min: number,
  max: number,
): Promise<ArchiveImportItemRecord[]> => {
  const result = await query(user, _ITEMS_IN_RANGE_SQL, [runId, min, max])
  return result.rows.map(mapItem)
}

/**
 * Each of these keys' item in the completed runs of the source, the one settled last where several runs have it; a
 * key no completed run has is left out.
 */
export const findCompletedArchiveImportItems = async (
  user: string,
  source: ArchiveImportSource,
  keys: string[],
): Promise<ArchiveImportItemRecord[]> => {
  if (keys.length === 0) return []
  const result = await query(
    user,
    `SELECT DISTINCT ON (item_key) ${ITEM_COLUMNS} FROM archive_import_items
      WHERE run_id IN (SELECT id FROM archive_import_runs WHERE source = $1 AND status = 'completed')
        AND item_key = ANY($2::text[])
      ORDER BY item_key, updated_at DESC`,
    [source, keys],
  )
  return result.rows.map(mapItem)
}

/** Sets each item's outcome, recording an item not seen before (without data). A key given twice keeps the last. */
export const setArchiveImportItemOutcomes = async (
  user: string,
  runId: string,
  outcomes: ArchiveImportItemOutcome[],
): Promise<void> => {
  if (outcomes.length === 0) return
  const byKey = new Map(outcomes.map((outcome) => [outcome.key, outcome]))
  const rows = [...byKey.values()].map(({ activity_id, key, message, outcome }) => ({
    activity_id: activity_id ?? null,
    key,
    message: message ?? null,
    outcome,
  }))
  await query(
    user,
    `WITH items AS (
       INSERT INTO archive_import_items (run_id, item_key, outcome, message, activity_id)
       SELECT $1, t.key, t.outcome, t.message, t.activity_id
         FROM jsonb_to_recordset($2::jsonb) AS t(key text, outcome text, message text, activity_id uuid)
       ON CONFLICT (run_id, item_key) DO UPDATE
          SET outcome = EXCLUDED.outcome, message = EXCLUDED.message,
              activity_id = EXCLUDED.activity_id, updated_at = NOW()
       RETURNING 1
     )
     UPDATE archive_import_runs SET updated_at = NOW() WHERE id = $1`,
    [runId, JSON.stringify(rows)],
  )
}

export const setArchiveImportItemOutcome = (
  user: string,
  runId: string,
  outcome: ArchiveImportItemOutcome,
): Promise<void> => setArchiveImportItemOutcomes(user, runId, [outcome])

/** Most recently changed first. */
export const listArchiveImportItems = async (
  user: string,
  runId: string,
  options: { outcome?: ArchiveImportOutcome; limit: number },
): Promise<ArchiveImportItemRecord[]> => {
  const result = await query(
    user,
    `SELECT ${ITEM_COLUMNS} FROM archive_import_items
      WHERE run_id = $1 AND ($2::text IS NULL OR outcome = $2)
      ORDER BY updated_at DESC, item_key
      LIMIT $3`,
    [runId, options.outcome ?? null, options.limit],
  )
  return result.rows.map(mapItem)
}

/** The items still `indexed`, with their data, in key order; the first `limit` of them when given. */
export const listIndexedArchiveImportItems = async (
  user: string,
  runId: string,
  limit?: number,
): Promise<ArchiveImportItemRecord[]> => {
  const result = await query(
    user,
    `SELECT ${ITEM_COLUMNS} FROM archive_import_items
      WHERE run_id = $1 AND outcome = 'indexed'
      ORDER BY item_key
      LIMIT $2`,
    [runId, limit ?? null],
  )
  return result.rows.map(mapItem)
}
