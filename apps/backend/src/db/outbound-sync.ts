import { query } from './connection.ts'

export type OutboundSyncOperation = 'insert' | 'update' | 'delete'
export type OutboundSyncStatus = 'pending' | 'synced' | 'failed'

export interface OutboundSyncEntry {
  id: string
  entity_type: string
  entity_id: string
  operation: OutboundSyncOperation
  hc_record_type: string
  payload: Record<string, unknown>
  hc_record_id?: string
  status: OutboundSyncStatus
  fail_count: number
  fail_reason?: string
  created_at: Date
  synced_at?: Date
}

export interface EnqueueOutboundSyncInput {
  entity_type: string
  entity_id: string
  operation: OutboundSyncOperation
  hc_record_type: string
  payload: Record<string, unknown>
}

/**
 * Dedup behaviour by `(entity_type, entity_id)`:
 * - `update` / `delete`: supersede (mark synced) any prior pending entries,
 *   then enqueue this one.
 * - `insert`: a pending delete of the entity is dropped, since the phone
 *   writes by `clientRecordId` and the insert overwrites the record it would
 *   delete (processed newest first, the delete would otherwise remove the
 *   record the insert just wrote). If a pending insert already exists for the
 *   same entity, update its payload in place and return the existing id. Avoids the
 *   duplicate-flood that otherwise occurs when the same per-minute entity
 *   (e.g. `calories_active|<ts>`) is re-enqueued on every recompute.
 *
 * Note: the insert dedup is UPDATE…RETURNING followed by a conditional
 * INSERT, which is not strictly atomic — two concurrent inserts for the
 * same entity could both see no existing row and both INSERT. The calorie
 * worker serialises per-user runs so this is unlikely in practice; if a
 * hard guarantee is needed later, add a partial unique index on
 * `(entity_type, entity_id) WHERE status = 'pending' AND operation = 'insert'`
 * and switch the INSERT to `ON CONFLICT … DO UPDATE`.
 */
export const enqueueOutboundSync = async (user: string, input: EnqueueOutboundSyncInput): Promise<string> => {
  if (input.operation === 'update' || input.operation === 'delete') {
    await query(
      user,
      `UPDATE outbound_sync_queue
       SET status = 'synced', synced_at = NOW()
       WHERE entity_type = $1 AND entity_id = $2 AND status = 'pending'`,
      [input.entity_type, input.entity_id],
    )
  }

  if (input.operation === 'insert') {
    await query(
      user,
      `DELETE FROM outbound_sync_queue
       WHERE entity_type = $1 AND entity_id = $2 AND status = 'pending' AND operation = 'delete'`,
      [input.entity_type, input.entity_id],
    )
    const existing = await query(
      user,
      `UPDATE outbound_sync_queue
       SET payload = $1, hc_record_type = $2
       WHERE entity_type = $3 AND entity_id = $4 AND status = 'pending' AND operation = 'insert'
       RETURNING id`,
      [input.payload, input.hc_record_type, input.entity_type, input.entity_id],
    )
    if (existing.rowCount && existing.rowCount > 0) {
      return existing.rows[0].id as string
    }
  }

  const result = await query(
    user,
    `INSERT INTO outbound_sync_queue (entity_type, entity_id, operation, hc_record_type, payload)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id`,
    [input.entity_type, input.entity_id, input.operation, input.hc_record_type, input.payload],
  )

  return result.rows[0].id as string
}

export interface OutboundSyncInsertItem {
  entity_id: string
  payload: Record<string, unknown>
}

/**
 * Bulk insert path for per-minute series that are recomputed over and over:
 * an item whose latest queue row (a pending or synced insert) already carries
 * the same payload is skipped, a pending delete is dropped and a pending insert
 * updated in place (as `enqueueOutboundSync` does), and only the rest get a new row. Payloads are
 * compared as JSONB, so numbers compare by value. Resolves to the number of
 * items queued or updated.
 */
export const enqueueOutboundSyncInsertsIfChanged = async (
  user: string,
  entityType: string,
  hcRecordType: string,
  items: OutboundSyncInsertItem[],
): Promise<number> => {
  if (items.length === 0) return 0

  const unchanged = await query(
    user,
    `SELECT i.entity_id
     FROM jsonb_to_recordset($2::jsonb) AS i(entity_id text, payload jsonb)
     JOIN LATERAL (
       SELECT q.status, q.operation, q.payload
       FROM outbound_sync_queue q
       WHERE q.entity_type = $1 AND q.entity_id = i.entity_id
       ORDER BY q.created_at DESC
       LIMIT 1
     ) latest ON true
     WHERE latest.status IN ('pending', 'synced') AND latest.operation <> 'delete' AND latest.payload = i.payload`,
    [entityType, JSON.stringify(items)],
  )
  const unchangedIds = new Set(unchanged.rows.map((row) => row.entity_id as string))
  const changed = items.filter((item) => !unchangedIds.has(item.entity_id))
  if (changed.length === 0) return 0

  await query(
    user,
    `DELETE FROM outbound_sync_queue q
     USING jsonb_to_recordset($2::jsonb) AS i(entity_id text)
     WHERE q.entity_type = $1 AND q.entity_id = i.entity_id
       AND q.status = 'pending' AND q.operation = 'delete'`,
    [entityType, JSON.stringify(changed.map(({ entity_id }) => ({ entity_id })))],
  )

  const updated = await query(
    user,
    `UPDATE outbound_sync_queue q
     SET payload = i.payload, hc_record_type = $3
     FROM jsonb_to_recordset($2::jsonb) AS i(entity_id text, payload jsonb)
     WHERE q.entity_type = $1 AND q.entity_id = i.entity_id
       AND q.status = 'pending' AND q.operation = 'insert'
     RETURNING q.entity_id`,
    [entityType, JSON.stringify(changed), hcRecordType],
  )
  const updatedIds = new Set(updated.rows.map((row) => row.entity_id as string))
  const fresh = changed.filter((item) => !updatedIds.has(item.entity_id))

  if (fresh.length > 0) {
    await query(
      user,
      `INSERT INTO outbound_sync_queue (entity_type, entity_id, operation, hc_record_type, payload)
       SELECT $1, i.entity_id, 'insert', $3, i.payload
       FROM jsonb_to_recordset($2::jsonb) AS i(entity_id text, payload jsonb)`,
      [entityType, JSON.stringify(fresh), hcRecordType],
    )
  }

  return changed.length
}

export interface OutboundSyncDeleteItem {
  entity_id: string
  hc_record_type: string
}

/**
 * Takes the entities' records back off Health Connect, set-based. A pending insert or update never
 * reached the phone, so it is dropped rather than marked synced: a synced row with the point's
 * payload would read as "already written" to `enqueueOutboundSyncInsertsIfChanged`. Then an entity
 * whose newest written row (a synced row with a record id, or a delete) is a record and not a
 * delete gets a `delete` carrying that record id; an entity already deleted or being deleted, or
 * whose insert the phone acknowledged without a record, gets nothing. An entity with no row at all,
 * for a user whose phone has acknowledged a write, had its rows pruned after the retention: it gets
 * a `delete` without a record id, which the phone resolves by the `clientRecordId` it writes every
 * record with, so it can only reach a record Aurboda wrote.
 */
export const enqueueOutboundSyncDeletes = async (
  user: string,
  entityType: string,
  items: OutboundSyncDeleteItem[],
): Promise<{ cancelled: number; deleted: number }> => {
  if (items.length === 0) return { cancelled: 0, deleted: 0 }
  const result = await query(
    user,
    `WITH items AS (
       SELECT DISTINCT ON (entity_id) entity_id, hc_record_type
       FROM jsonb_to_recordset($2::jsonb) AS i(entity_id text, hc_record_type text)
     ),
     cancelled AS (
       DELETE FROM outbound_sync_queue q
       USING items i
       WHERE q.entity_type = $1 AND q.entity_id = i.entity_id
         AND q.status = 'pending' AND q.operation IN ('insert', 'update')
       RETURNING q.id
     ),
     targets AS (
       SELECT i.entity_id, i.hc_record_type, latest.hc_record_id
       FROM items i
       JOIN LATERAL (
         SELECT q.operation, q.hc_record_id
         FROM outbound_sync_queue q
         WHERE q.entity_type = $1 AND q.entity_id = i.entity_id
           AND (
             (q.status = 'synced' AND (q.operation = 'delete' OR q.hc_record_id IS NOT NULL))
             OR (q.status = 'pending' AND q.operation = 'delete')
           )
         ORDER BY q.created_at DESC
         LIMIT 1
       ) latest ON latest.operation <> 'delete'
       UNION ALL
       SELECT i.entity_id, i.hc_record_type, NULL
       FROM items i
       WHERE EXISTS (SELECT 1 FROM outbound_sync_queue WHERE status = 'synced')
         AND NOT EXISTS (
           SELECT 1 FROM outbound_sync_queue q WHERE q.entity_type = $1 AND q.entity_id = i.entity_id
         )
     ),
     enqueued AS (
       INSERT INTO outbound_sync_queue (entity_type, entity_id, operation, hc_record_type, payload)
       SELECT $1, entity_id, 'delete', hc_record_type,
              jsonb_strip_nulls(jsonb_build_object('hc_record_id', hc_record_id))
       FROM targets
       RETURNING id
     )
     SELECT (SELECT COUNT(*) FROM cancelled)::int AS cancelled, (SELECT COUNT(*) FROM enqueued)::int AS deleted`,
    [entityType, JSON.stringify(items)],
  )
  const row = result.rows[0] as { cancelled: number; deleted: number }
  return { cancelled: row.cancelled, deleted: row.deleted }
}

/**
 * Deletes `synced` rows older than the retention; pending and failed rows are
 * never touched. An activity's newest row carrying an `hc_record_id` is kept
 * whatever its age, because `findHcRecordId` reads it to delete or replace the
 * Health Connect record when the activity changes later. Time-series records
 * are written with a stable `clientRecordId`, by which `enqueueOutboundSyncDeletes`
 * still deletes one whose rows are gone.
 */
export const pruneSyncedOutboundSync = async (user: string, retentionDays: number): Promise<number> => {
  const result = await query(
    user,
    `DELETE FROM outbound_sync_queue q
     WHERE q.status = 'synced'
       AND COALESCE(q.synced_at, q.created_at) < NOW() - INTERVAL '1 day' * $1
       AND NOT (
         q.entity_type = 'activity'
         AND q.hc_record_id IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM outbound_sync_queue newer
           WHERE newer.entity_type = q.entity_type
             AND newer.entity_id = q.entity_id
             AND newer.hc_record_id IS NOT NULL
             AND newer.synced_at > q.synced_at
         )
       )`,
    [retentionDays],
  )
  return result.rowCount ?? 0
}

/**
 * Ordered newest-first so recent user actions (exercises, weight entries) are
 * synced immediately instead of being starved by bulk historical data.
 *
 * Entries older than 90 days are auto-expired (marked 'failed') since Health
 * Connect typically ignores data that old.
 */
export interface PendingOutboundSyncResult {
  entries: OutboundSyncEntry[]
  total_pending: number
}

export const getPendingOutboundSync = async (
  user: string,
  limit = 100,
): Promise<PendingOutboundSyncResult> => {
  // Auto-expire entries older than 90 days — HC won't accept them anyway
  await query(
    user,
    `UPDATE outbound_sync_queue
     SET status = 'failed'
     WHERE status = 'pending' AND created_at < NOW() - INTERVAL '90 days'`,
    [],
  )

  const countResult = await query(
    user,
    `SELECT COUNT(*)::int AS total FROM outbound_sync_queue WHERE status = 'pending'`,
    [],
  )
  const total_pending = (countResult.rows[0]?.total as number) ?? 0

  const result = await query(
    user,
    `SELECT id, entity_type, entity_id, operation, hc_record_type, payload,
            hc_record_id, status, fail_count, fail_reason, created_at, synced_at
     FROM outbound_sync_queue
     WHERE status = 'pending'
     ORDER BY
       CASE WHEN entity_type = 'activity' THEN 0 ELSE 1 END,
       created_at DESC
     LIMIT $1`,
    [limit],
  )

  return {
    entries: result.rows.map(mapOutboundSyncRow),
    total_pending,
  }
}

export const ackOutboundSync = async (user: string, id: string, hcRecordId?: string): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE outbound_sync_queue
     SET status = 'synced', synced_at = NOW(), hc_record_id = COALESCE($2, hc_record_id)
     WHERE id = $1 AND status = 'pending'`,
    [id, hcRecordId ?? null],
  )

  return (result.rowCount ?? 0) > 0
}

export const failOutboundSync = async (user: string, id: string): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE outbound_sync_queue
     SET status = 'failed'
     WHERE id = $1 AND status = 'pending'`,
    [id],
  )

  return (result.rowCount ?? 0) > 0
}

/** Used when deleting/updating an entity that may have a corresponding HC record. */
export const findHcRecordId = async (
  user: string,
  entityType: string,
  entityId: string,
): Promise<string | undefined> => {
  const result = await query(
    user,
    `SELECT hc_record_id FROM outbound_sync_queue
     WHERE entity_type = $1 AND entity_id = $2 AND hc_record_id IS NOT NULL
     ORDER BY synced_at DESC
     LIMIT 1`,
    [entityType, entityId],
  )

  return result.rows[0]?.hc_record_id as string | undefined
}

const MAX_RETRIES = 5

export const reportSyncFailure = async (
  user: string,
  id: string,
  reason: string,
): Promise<{ retrying: boolean; fail_count: number }> => {
  const result = await query(
    user,
    `UPDATE outbound_sync_queue
     SET fail_count = fail_count + 1,
         fail_reason = $2,
         status = CASE WHEN fail_count + 1 >= $3 THEN 'failed' ELSE 'pending' END
     WHERE id = $1 AND status = 'pending'
     RETURNING fail_count`,
    [id, reason, MAX_RETRIES],
  )

  if (result.rows.length === 0) {
    return { fail_count: 0, retrying: false }
  }

  const fail_count = result.rows[0].fail_count as number
  return { fail_count, retrying: fail_count < MAX_RETRIES }
}

export const requeueOutboundSync = async (user: string, id: string): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE outbound_sync_queue
     SET status = 'pending', fail_count = 0, fail_reason = NULL, synced_at = NULL
     WHERE id = $1 AND status IN ('failed', 'synced')`,
    [id],
  )

  return (result.rowCount ?? 0) > 0
}

export const getOutboundSyncHistory = async (user: string, limit = 50): Promise<OutboundSyncEntry[]> => {
  const result = await query(
    user,
    `SELECT id, entity_type, entity_id, operation, hc_record_type, payload,
            hc_record_id, status, fail_count, fail_reason, created_at, synced_at
     FROM outbound_sync_queue
     ORDER BY created_at DESC
     LIMIT $1`,
    [limit],
  )

  return result.rows.map(mapOutboundSyncRow)
}

const mapOutboundSyncRow = (row: Record<string, unknown>): OutboundSyncEntry => ({
  created_at: new Date(row.created_at as string),
  entity_id: row.entity_id as string,
  entity_type: row.entity_type as string,
  fail_count: (row.fail_count as number) ?? 0,
  fail_reason: (row.fail_reason as string) ?? undefined,
  hc_record_id: (row.hc_record_id as string) ?? undefined,
  hc_record_type: row.hc_record_type as string,
  id: row.id as string,
  operation: row.operation as OutboundSyncOperation,
  payload: row.payload as Record<string, unknown>,
  status: row.status as OutboundSyncStatus,
  synced_at: row.synced_at ? new Date(row.synced_at as string) : undefined,
})
