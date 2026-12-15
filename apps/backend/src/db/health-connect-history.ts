import { healthConnectEventTypes } from '../services/health-connect-events.ts'
import { insertActivities, materializeSupersededOnDays } from './activities/index.ts'
import { landCatalogActivityType } from './activity-type-definitions.ts'
import { ensureSchemaMigrationsTable, getDbForUser, query, withUserTransaction } from './connection.ts'
import { healthConnectEventActivities } from './health-connect.ts'

const MARKER = 'health_connect_events_v1'
const PAGE_SIZE = 500

interface StoredRecord {
  data: Record<string, unknown>
  id: string
  record_type: string
  recorded_at: Date
}

const groupByRecordType = (rows: StoredRecord[]): Map<string, Record<string, unknown>[]> => {
  const groups = new Map<string, Record<string, unknown>[]>()
  for (const row of rows) groups.getOrInsert(row.record_type, []).push(row.data)
  return groups
}

/** Builds the activities of every stored menstruation and sexual-activity record, oldest first. */
const deriveStoredEvents = async (user: string): Promise<number> => {
  let created = 0
  let after: Pick<StoredRecord, 'id' | 'recorded_at'> | undefined
  for (;;) {
    const page = await query<StoredRecord>(
      user,
      `SELECT id, record_type, recorded_at, data
         FROM raw_records
        WHERE source = 'health_connect' AND record_type = ANY($1)
          AND ($2::timestamptz IS NULL OR (recorded_at, id) > ($2::timestamptz, $3::uuid))
        ORDER BY recorded_at, id
        LIMIT ${PAGE_SIZE}`,
      [Object.keys(healthConnectEventTypes), after?.recorded_at ?? null, after?.id ?? null],
    )
    for (const [recordType, records] of groupByRecordType(page.rows)) {
      const activities = await healthConnectEventActivities(user, recordType, records)
      if (activities.length > 0) created += (await insertActivities(user, activities)).length
    }
    if (page.rows.length < PAGE_SIZE) return created
    after = page.rows.at(-1)
  }
}

/**
 * Breathing sessions stored as `meditation` before #1703 become `guided_breathing`. Where a re-send
 * already wrote the `guided_breathing` row at that start, the `meditation` copy is soft-deleted instead.
 * Soft-deleted rows are retyped too and stay deleted, so a later re-send stays deleted.
 */
const retypeStoredBreathing = async (user: string): Promise<{ duplicates: number; retyped: number }> => {
  await landCatalogActivityType(user, 'guided_breathing')
  const { duplicates, retyped } = await withUserTransaction(user, async (tx) => {
    const removed = await query<{ start_time: Date }>(
      tx,
      `UPDATE activities m SET deleted_at = NOW()
        WHERE m.source = 'health_connect' AND m.activity_type = 'meditation' AND m.external_id IS NULL
          AND m.deleted_at IS NULL AND m.data->>'mindfulnessSessionType' = '2'
          AND EXISTS (SELECT 1 FROM activities g
                       WHERE g.source = m.source AND g.activity_type = 'guided_breathing'
                         AND g.external_id IS NULL AND g.start_time = m.start_time)
        RETURNING m.start_time`,
    )
    const moved = await query<{ deleted_at: Date | null; start_time: Date }>(
      tx,
      `UPDATE activities a SET activity_type = 'guided_breathing'
        WHERE a.source = 'health_connect' AND a.activity_type = 'meditation' AND a.external_id IS NULL
          AND a.data->>'mindfulnessSessionType' = '2'
          AND NOT EXISTS (SELECT 1 FROM activities g
                           WHERE g.source = a.source AND g.activity_type = 'guided_breathing'
                             AND g.external_id IS NULL AND g.start_time = a.start_time)
        RETURNING a.start_time, a.deleted_at`,
    )
    return { duplicates: removed.rows, retyped: moved.rows }
  })
  await materializeSupersededOnDays(user, [
    ...duplicates.map((r) => r.start_time),
    ...retyped.filter((r) => r.deleted_at === null).map((r) => r.start_time),
  ])
  return { duplicates: duplicates.length, retyped: retyped.length }
}

/**
 * #1703 turned Health Connect menstruation and sexual-activity records into activities and breathing
 * sessions into `guided_breathing`. Builds the activities of the records stored before, and retypes the
 * stored breathing sessions, once per user, recorded in `schema_migrations`. Not part of `migrateSchema`,
 * which can import none of this and whose fingerprint gate would skip databases already current; the
 * marker is written only after a full run, so a failed run is retried at the next start.
 */
export const rederiveHealthConnectEventsOnce = async (
  user: string,
): Promise<{ created: number; duplicates: number; retyped: number; skipped: boolean }> => {
  await ensureSchemaMigrationsTable(await getDbForUser(user))
  const applied = await query(user, `SELECT 1 FROM schema_migrations WHERE name = $1`, [MARKER])
  if (applied.rows.length > 0) return { created: 0, duplicates: 0, retyped: 0, skipped: true }

  const created = await deriveStoredEvents(user)
  const { duplicates, retyped } = await retypeStoredBreathing(user)
  await query(user, `INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING`, [MARKER])
  return { created, duplicates, retyped, skipped: false }
}
