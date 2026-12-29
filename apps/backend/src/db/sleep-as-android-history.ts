import { SLEEP_AS_ANDROID_HC_ORIGIN, sleepAsAndroidExternalId } from '../services/source-identity.ts'
import { daysCovered, materializeSupersededOnDays } from './activities/index.ts'
import { ensureSchemaMigrationsTable, getDbForUser, query } from './connection.ts'
import { storeHealthConnectActivity } from './health-connect.ts'

const MARKER = 'sleep_as_android_source_v1'
const PAGE_SIZE = 200

interface StoredSleep {
  data: Record<string, unknown>
  recorded_at: Date
}

/** The starts of the stored Sleep as Android sessions after [after], oldest first. */
const nextStarts = async (user: string, after: Date | null): Promise<Date[]> => {
  const { rows } = await query<{ recorded_at: Date }>(
    user,
    `SELECT DISTINCT recorded_at FROM raw_records
      WHERE source = 'health_connect' AND record_type = 'SleepSessionRecord'
        AND data->'metadata'->>'dataOrigin' = $1
        AND ($2::timestamptz IS NULL OR recorded_at > $2::timestamptz)
      ORDER BY recorded_at
      LIMIT ${PAGE_SIZE}`,
    [SLEEP_AS_ANDROID_HC_ORIGIN, after],
  )
  return rows.map((row) => row.recorded_at)
}

/**
 * Hands the `health_connect` sleep at each start to Sleep as Android. The row keeps its id, so its notes,
 * comments and people stay with it, and a deleted row stays deleted. A row another app wrote last loses that
 * app's title and data, all but Aurboda's own `_` markers, and the raw records fill them again. Answers how
 * many rows those were.
 */
const claimRows = async (user: string, starts: Date[]): Promise<number> => {
  const { rows } = await query<{ overwritten: boolean }>(
    user,
    `WITH claimed AS (
       SELECT a.id, s.external_id,
              a.data->'metadata'->>'dataOrigin' IS DISTINCT FROM $3 AS overwritten
         FROM activities a
         JOIN unnest($1::timestamptz[], $2::text[]) AS s(start_time, external_id) ON s.start_time = a.start_time
        WHERE a.source = 'health_connect' AND a.activity_type = 'sleep' AND a.external_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM activities own
                           WHERE own.source = 'sleep_as_android' AND own.external_id = s.external_id)
     )
     UPDATE activities a
        SET source = 'sleep_as_android',
            external_id = c.external_id,
            title = CASE WHEN c.overwritten THEN NULL ELSE a.title END,
            data = CASE WHEN c.overwritten
                        THEN (SELECT jsonb_object_agg(key, value) FROM jsonb_each(a.data) WHERE key LIKE '\\_%')
                        ELSE a.data END
       FROM claimed c
      WHERE a.id = c.id
     RETURNING c.overwritten`,
    [starts, starts.map(sleepAsAndroidExternalId), SLEEP_AS_ANDROID_HC_ORIGIN],
  )
  return rows.filter((row) => row.overwritten).length
}

/** Every stored sleep at one of the starts, whichever app wrote it, the last written one last. */
const storedSleepsAt = async (user: string, starts: Date[]): Promise<StoredSleep[]> => {
  const { rows } = await query<StoredSleep>(
    user,
    `SELECT data, recorded_at FROM raw_records
      WHERE source = 'health_connect' AND record_type = 'SleepSessionRecord'
        AND recorded_at = ANY($1::timestamptz[])
      ORDER BY recorded_at, data->'metadata'->>'lastModifiedTime' NULLS FIRST, received_at, id`,
    [starts],
  )
  return rows
}

/** A session the user deleted takes its copies along: they were one row, and would come back as new ones. */
const deleteCopiesOfDeleted = async (user: string, starts: Date[]): Promise<void> => {
  await query(
    user,
    `UPDATE activities copy SET deleted_at = own.deleted_at
       FROM activities own
      WHERE own.source = 'sleep_as_android' AND own.deleted_at IS NOT NULL
        AND own.start_time = ANY($1::timestamptz[])
        AND copy.source = 'health_connect' AND copy.activity_type = 'sleep' AND copy.external_id IS NULL
        AND copy.start_time = own.start_time AND copy.deleted_at IS NULL`,
    [starts],
  )
}

/**
 * Sleep as Android sessions were stored as `health_connect` sleeps, where a copy another app wrote back with
 * the same start took the row over. Moves every stored session to its own source, and stores the session and
 * the copies at its start again from the raw records, each on its own row. Runs once per user, recorded in
 * `schema_migrations`. The marker is written only after a full run and every step can be repeated, so a
 * failed run is retried at the next start.
 */
export const splitSleepAsAndroidSleepsOnce = async (
  user: string,
): Promise<{ overwritten: number; sessions: number; skipped: boolean }> => {
  await ensureSchemaMigrationsTable(await getDbForUser(user))
  const applied = await query(user, `SELECT 1 FROM schema_migrations WHERE name = $1`, [MARKER])
  if (applied.rows.length > 0) return { overwritten: 0, sessions: 0, skipped: true }

  let overwritten = 0
  let sessions = 0
  let starts = await nextStarts(user, null)
  while (starts.length > 0) {
    overwritten += await claimRows(user, starts)
    for (const { data } of await storedSleepsAt(user, starts)) {
      await storeHealthConnectActivity(user, 'SleepSessionRecord', data)
    }
    await deleteCopiesOfDeleted(user, starts)
    // A row that only changed source is not written again above, but can now outrank what hid it.
    await materializeSupersededOnDays(
      user,
      daysCovered(starts.map((start_time) => ({ activity_type: 'sleep', start_time }))),
    )
    sessions += starts.length
    starts = await nextStarts(user, starts.at(-1)!)
  }
  await query(user, `INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING`, [MARKER])
  return { overwritten, sessions, skipped: false }
}
