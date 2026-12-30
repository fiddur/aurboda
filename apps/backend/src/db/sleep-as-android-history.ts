import { SLEEP_AS_ANDROID_HC_ORIGIN, sleepAsAndroidExternalId } from '../services/source-identity.ts'
import { daysCovered, materializeSupersededOnDays } from './activities/index.ts'
import { ensureSchemaMigrationsTable, getDbForUser, query } from './connection.ts'
import {
  type HealthConnectSession,
  healthConnectSession,
  storeHealthConnectActivity,
} from './health-connect.ts'

/** v2 runs it again, for the phases the plausibility limit had taken out of the stored sessions. */
const MARKER = 'sleep_as_android_source_v2'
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

/** Every stored sleep at one of the starts, whichever app wrote it, the last written one last. */
const storedSleepsAt = async (user: string, starts: Date[]): Promise<Map<number, StoredSleep['data'][]>> => {
  const { rows } = await query<StoredSleep>(
    user,
    `SELECT data, recorded_at FROM raw_records
      WHERE source = 'health_connect' AND record_type = 'SleepSessionRecord'
        AND recorded_at = ANY($1::timestamptz[])
      ORDER BY recorded_at, data->'metadata'->>'lastModifiedTime' NULLS FIRST, received_at, id`,
    [starts],
  )
  const byStart = new Map<number, StoredSleep['data'][]>()
  for (const { data, recorded_at } of rows) byStart.getOrInsert(recorded_at.getTime(), []).push(data)
  return byStart
}

const isOwn = (session: HealthConnectSession): boolean => session.activity.source === 'sleep_as_android'

/**
 * Hands the `health_connect` sleep at a start to Sleep as Android, in one statement. The row keeps its id, so
 * its notes, comments and people stay with it. A row another app wrote last trades what that app's records hold
 * for the session's own title, end and data, and keeps every other key, such as one a deduction rule filled in.
 * A deleted row stays deleted, with the content it had. Answers whether another app had taken the row over.
 */
const claimRow = async (user: string, start: Date, sessions: HealthConnectSession[]): Promise<boolean> => {
  const own = sessions.findLast(isOwn)?.activity
  if (!own) return false
  const copiedKeys = sessions.filter((s) => !isOwn(s)).flatMap((s) => Object.keys(s.activity.data ?? {}))
  const { rows } = await query<{ overwritten: boolean }>(
    user,
    `WITH claimed AS (
       SELECT a.id, a.data->'metadata'->>'dataOrigin' IS DISTINCT FROM $3 AS overwritten,
              a.deleted_at IS NULL AND a.data->'metadata'->>'dataOrigin' IS DISTINCT FROM $3 AS refill
         FROM activities a
        WHERE a.source = 'health_connect' AND a.activity_type = 'sleep' AND a.external_id IS NULL
          AND a.start_time = $1
          AND NOT EXISTS (SELECT 1 FROM activities own
                           WHERE own.source = 'sleep_as_android' AND own.external_id = $2)
     )
     UPDATE activities a
        SET source = 'sleep_as_android',
            external_id = $2,
            title = CASE WHEN c.refill THEN $4 ELSE a.title END,
            end_time = CASE WHEN c.refill THEN $5 ELSE a.end_time END,
            data = CASE WHEN c.refill THEN (COALESCE(a.data, '{}'::jsonb) - $6::text[]) || $7::jsonb
                        ELSE a.data END
       FROM claimed c
      WHERE a.id = c.id
     RETURNING c.overwritten`,
    [
      start,
      sleepAsAndroidExternalId(start),
      SLEEP_AS_ANDROID_HC_ORIGIN,
      own.title ?? null,
      own.end_time ?? null,
      copiedKeys,
      JSON.stringify(own.data ?? {}),
    ],
  )
  return rows.some((row) => row.overwritten)
}

/**
 * A session the user deleted takes along the copies stored after that: they were one row, and would come back as
 * new ones. A copy that was already there when the user deleted the session is one they kept.
 */
const deleteCopiesOfDeleted = async (user: string, start: Date): Promise<void> => {
  await query(
    user,
    `UPDATE activities copy SET deleted_at = own.deleted_at
       FROM activities own
      WHERE own.source = 'sleep_as_android' AND own.deleted_at IS NOT NULL
        AND own.start_time = $1
        AND copy.source = 'health_connect' AND copy.activity_type = 'sleep' AND copy.external_id IS NULL
        AND copy.start_time = own.start_time AND copy.deleted_at IS NULL
        AND copy.created_at > own.deleted_at`,
    [start],
  )
}

/** Whether the record itself cannot be stored: a value the database refuses, or one of a shape we cannot read. */
const isAboutTheRecord = (error: unknown): boolean =>
  error instanceof TypeError ||
  error instanceof RangeError ||
  /^2[23]/.test(String((error as { code?: unknown } | null)?.code ?? ''))

/**
 * Runs one step of a session, and answers whether it was stored. An error about the record itself is logged
 * and passed over, as it would come back at every start. Any other is thrown, so the run stops and the next
 * start tries again.
 */
const attempt = async (user: string, start: Date, step: () => Promise<unknown>): Promise<boolean> => {
  try {
    await step()
    return true
  } catch (error) {
    if (!isAboutTheRecord(error)) throw error
    console.warn(
      `⚠️ Sleep as Android history of ${user}: a record of ${start.toISOString()} was skipped:`,
      error,
    )
    return false
  }
}

/** Moves the session at one start and stores every record there again, each on its own row. */
const splitSession = async (
  user: string,
  start: Date,
  records: StoredSleep['data'][],
): Promise<{ failed: number; overwritten: boolean }> => {
  let failed = 0
  let overwritten = false
  const claimed = await attempt(user, start, async () => {
    const sessions = records.flatMap((data) => healthConnectSession('SleepSessionRecord', data) ?? [])
    overwritten = await claimRow(user, start, sessions)
  })
  // Stored again without its own row, a session would stand next to the row that holds its notes.
  if (!claimed) return { failed: 1, overwritten }
  for (const data of records) {
    const stored = await attempt(user, start, () =>
      storeHealthConnectActivity(user, 'SleepSessionRecord', data),
    )
    if (!stored) failed++
  }
  await deleteCopiesOfDeleted(user, start)
  return { failed, overwritten }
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
): Promise<{ failed: number; overwritten: number; sessions: number; skipped: boolean }> => {
  const counts = { failed: 0, overwritten: 0, sessions: 0 }
  await ensureSchemaMigrationsTable(await getDbForUser(user))
  const applied = await query(user, `SELECT 1 FROM schema_migrations WHERE name = $1`, [MARKER])
  if (applied.rows.length > 0) return { ...counts, skipped: true }

  let starts = await nextStarts(user, null)
  while (starts.length > 0) {
    const records = await storedSleepsAt(user, starts)
    for (const start of starts) {
      const { failed, overwritten } = await splitSession(user, start, records.get(start.getTime()) ?? [])
      counts.failed += failed
      if (overwritten) counts.overwritten++
    }
    // A row that only changed source is not written again above, but can now outrank what hid it.
    await materializeSupersededOnDays(
      user,
      daysCovered(starts.map((start_time) => ({ activity_type: 'sleep', start_time }))),
    )
    counts.sessions += starts.length
    starts = await nextStarts(user, starts.at(-1)!)
  }
  await query(user, `INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING`, [MARKER])
  return { ...counts, skipped: false }
}
