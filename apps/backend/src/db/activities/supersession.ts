/**
 * Persisted supersession: materialize winner/loser relationships into the
 * `superseded_by` column so chart/trend queries can exclude duplicates with a
 * simple SQL filter instead of re-running the merge algorithm on every query.
 */
import type { Activity, MergedActivity } from '../types.ts'

import { ensureSchemaMigrationsTable, getDbForUser, query } from '../connection.ts'
import { mapActivityRow } from '../row-mappers.ts'
import { byStartThenLongest, getEffectivePriority, mergeOverlappingActivities } from './merge.ts'
import { activityColumns, fetchCategoryMap } from './queries.ts'

/** Window (half-day) used when materializing supersession around a given time. */
const MATERIALIZE_WINDOW_MS = 12 * 60 * 60 * 1000

/** How far back a row reaching into a window may start and still be merged with it (a month-long period). */
const CONTEXT_LOOKBACK_MS = 31 * 24 * 60 * 60 * 1000

/** A row this long covers a whole local day, even one shortened by a DST change. */
const DAY_ROW_MIN_MS = 20 * 60 * 60 * 1000

const isDayRow = (a: Activity): boolean =>
  a.end_time !== undefined && a.end_time.getTime() - a.start_time.getTime() >= DAY_ROW_MIN_MS

const overlaps = (a: Activity, b: Activity): boolean =>
  a.start_time.getTime() < (b.end_time ?? b.start_time).getTime() &&
  b.start_time.getTime() < (a.end_time ?? a.start_time).getTime()

const byRank = (a: Activity, b: Activity): number =>
  getEffectivePriority(b) - getEffectivePriority(a) ||
  byStartThenLongest(a, b) ||
  (a.id ?? '').localeCompare(b.id ?? '')

/**
 * For a merged group of whole-day rows, each row's superseder: the highest-ranked member that overlaps
 * it and ranks above it, or undefined when it stays live. Days are counted once each: consecutive day
 * rows that only touch all stay live, and a second source over some of their days supersedes only the
 * days it covers. Reading only a row's overlapping neighbours keeps its mark the same in every
 * materialize window that holds the same group. Undefined for a group with any shorter row.
 */
export const dayRowSuperseders = (members: Activity[]): Map<Activity, Activity | undefined> | undefined => {
  if (members.length < 2 || !members.every(isDayRow)) return undefined
  const ranked = members.toSorted(byRank)
  return new Map(
    members.map((row) => [
      row,
      ranked.find((other) => other !== row && byRank(other, row) < 0 && overlaps(other, row)),
    ]),
  )
}

/**
 * A member can be superseded while its id is also the merged group's `m.id`: the merge's winner and
 * the top-ranked row overlapping it need not be the same row.
 */
const groupMarks = (
  m: MergedActivity,
  sourceIds: string[],
  rowsById: Map<string, Activity>,
): [string, string | null][] => {
  const members = sourceIds.map((sid) => rowsById.get(sid))
  const superseders = members.every((r) => r !== undefined)
    ? dayRowSuperseders(members as Activity[])
    : undefined
  return sourceIds.map((sid, i) => {
    if (superseders) return [sid, superseders.get(members[i]!)?.id ?? null]
    return [sid, sid === m.id ? null : (m.id ?? null)]
  })
}

const computeDesiredSupersession = (
  raw: Activity[],
  merged: MergedActivity[],
  rowsById: Map<string, Activity>,
): Map<string, string | null> => {
  const desired = new Map<string, string | null>()
  // Index every source_id → its owning merged activity so the fallback loop
  // below stays O(n) instead of O(n*m) on large backfill windows.
  const ownerBySourceId = new Map<string, MergedActivity>()
  for (const m of merged) {
    if (!m.id) continue
    desired.set(m.id, null)
    if (!m.source_ids) continue
    for (const [sid, mark] of groupMarks(m, m.source_ids, rowsById)) {
      ownerBySourceId.set(sid, m)
      desired.set(sid, mark)
    }
  }
  // Raw activities that weren't picked up by any merged group (e.g. generic
  // exercises absorbed into a different-type activity) get their winner too.
  for (const a of raw) {
    if (!a.id || desired.has(a.id)) continue
    const owner = ownerBySourceId.get(a.id)
    desired.set(a.id, owner?.id && owner.id !== a.id ? owner.id : null)
  }
  return desired
}

/** Diff desired against current state and collect the rows that need UPDATEs. */
const diffSupersessionChanges = (
  raw: Activity[],
  desired: Map<string, string | null>,
): { toClear: string[]; toLoserByWinner: Map<string, string[]> } => {
  const toLoserByWinner = new Map<string, string[]>()
  const toClear: string[] = []
  for (const a of raw) {
    if (!a.id) continue
    const want = desired.get(a.id) ?? null
    const have = a.superseded_by ?? null
    if (want === have) continue
    if (want === null) {
      toClear.push(a.id)
    } else {
      toLoserByWinner.getOrInsert(want, []).push(a.id)
    }
  }
  return { toClear, toLoserByWinner }
}

/**
 * Persist winner/loser relationships in `superseded_by` for all activities in the
 * merge window around `aroundTime`. Reuses the same merge pipeline as the
 * timeline/daily-summary view so the two stay consistent.
 *
 * Rows that started before the window and reach into it (touching its start counts) take part in
 * the merge as context but are never written here: without them a long row, such as a period that
 * started days earlier, is invisible to the later windows it covers, and any write there would clear
 * the marks of the rows it supersedes. Only rows starting inside the window are diffed and updated;
 * an in-window loser may point at a context row.
 *
 * Idempotent: running twice produces the same result. Safe to call after any
 * upsert/delete/update that could change the merge topology.
 *
 * Chart and trend queries exclude rows with `superseded_by IS NOT NULL`.
 */
export const materializeSuperseded = async (user: string, aroundTime: Date): Promise<void> => {
  // Biased forward (12h back, 24h ahead) so syncs arriving after the physical
  // activity still find their earlier counterparts from other sources, and a
  // session crossing midnight UTC is covered from either boundary.
  const windowStart = new Date(aroundTime.getTime() - MATERIALIZE_WINDOW_MS)
  const windowEnd = new Date(aroundTime.getTime() + 2 * MATERIALIZE_WINDOW_MS)
  const contextStart = new Date(windowStart.getTime() - CONTEXT_LOOKBACK_MS)

  const result = await query(
    user,
    `SELECT ${activityColumns()}, start_time >= $1 AS in_window
     FROM activities
     WHERE deleted_at IS NULL
       AND start_time <= $2
       AND (start_time >= $1 OR (start_time >= $3 AND end_time >= $1))
     ORDER BY start_time`,
    [windowStart, windowEnd, contextStart],
  )

  const all = result.rows.map(mapActivityRow)
  const windowRows = all.filter((_, i) => result.rows[i].in_window === true)
  if (windowRows.length === 0) return

  const categoryMap = await fetchCategoryMap(user)
  const merged = mergeOverlappingActivities(all, categoryMap)
  const rowsById = new Map(all.flatMap((a) => (a.id ? [[a.id, a] as const] : [])))
  const desired = computeDesiredSupersession(windowRows, merged, rowsById)
  const { toClear, toLoserByWinner } = diffSupersessionChanges(windowRows, desired)

  for (const [winner, losers] of toLoserByWinner) {
    await query(user, `UPDATE activities SET superseded_by = $1 WHERE id = ANY($2::uuid[])`, [winner, losers])
  }
  if (toClear.length > 0) {
    await query(user, `UPDATE activities SET superseded_by = NULL WHERE id = ANY($1::uuid[])`, [toClear])
  }
}

/** `materializeSuperseded` once per UTC day one of `times` falls on, around its noon. */
export const materializeSupersededOnDays = async (user: string, times: Date[]): Promise<void> => {
  const days = new Set<number>()
  for (const time of times) {
    const d = new Date(time)
    d.setUTCHours(12, 0, 0, 0)
    days.add(d.getTime())
  }
  for (const t of days) {
    await materializeSuperseded(user, new Date(t))
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The times to materialize around after writing or deleting [rows]: each start, and for a row longer
 * than a day every later day it covers (up to the context lookback), so a long row such as a period
 * re-marks the rows of all its days, not only those of its first. A sleep can also outrank
 * one that started before it, which past midnight UTC is a row of the day before.
 */
export const daysCovered = (
  rows: { start_time: Date; end_time?: Date | null; activity_type?: string }[],
): Date[] =>
  rows.flatMap((row) => {
    const start = row.start_time.getTime()
    const end = Math.min(row.end_time?.getTime() ?? start, start + CONTEXT_LOOKBACK_MS)
    const times = [new Date(start)]
    if (row.activity_type === 'sleep') times.unshift(new Date(start - DAY_MS))
    for (let t = start + DAY_MS; t < end; t += DAY_MS) times.push(new Date(t))
    return times
  })

/**
 * Backfill supersession for every day that contains activities for this user.
 * Intended as a one-off migration after the column is introduced, but safe to
 * re-run at any time — it calls `materializeSuperseded` per day.
 */
export const backfillSuperseded = async (user: string): Promise<{ days: number }> => {
  const result = await query(
    user,
    `SELECT DISTINCT date_trunc('day', start_time AT TIME ZONE 'UTC') AS day
       FROM activities
      WHERE deleted_at IS NULL
      ORDER BY day`,
  )
  let days = 0
  for (const row of result.rows) {
    const day = row.day as Date
    // Materialize at noon UTC so ±12h covers the full day.
    const noon = new Date(day.getTime() + 12 * 60 * 60 * 1000)
    await materializeSuperseded(user, noon)
    days++
  }
  return { days }
}

const REMATERIALIZE_MARKER = 'rematerialize_superseded_v1'

/**
 * #1490 changed which touching same-type sessions merge, and marks materialized under the old rule
 * stay until a write in their window re-materializes it. Runs `backfillSuperseded` once per user,
 * recorded in `schema_migrations`. Not part of `migrateSchema`, whose fingerprint gate would skip it
 * on databases already current; the marker is written only after a full backfill, so a failed run is
 * retried by the next caller.
 */
export const rematerializeSupersededOnce = async (
  user: string,
): Promise<{ days: number; skipped: boolean }> => {
  await ensureSchemaMigrationsTable(await getDbForUser(user))
  const applied = await query(user, `SELECT 1 FROM schema_migrations WHERE name = $1`, [REMATERIALIZE_MARKER])
  if (applied.rows.length > 0) return { days: 0, skipped: true }

  const { days } = await backfillSuperseded(user)
  await query(user, `INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING`, [
    REMATERIALIZE_MARKER,
  ])
  return { days, skipped: false }
}

const DAY_ROWS_MARKER = 'rematerialize_day_rows_v2'

/**
 * Consecutive whole-day rows from one source stopped superseding each other (#2422), and day rows
 * outside another source's partial period stopped being superseded by it (#2478); the marks set
 * before that stay until a write in their window re-materializes it. Re-materializes the
 * day of every superseded whole-day row once per user, recorded like `rematerializeSupersededOnce`.
 */
export const rematerializeDayRowsOnce = async (user: string): Promise<{ days: number; skipped: boolean }> => {
  await ensureSchemaMigrationsTable(await getDbForUser(user))
  const applied = await query(user, `SELECT 1 FROM schema_migrations WHERE name = $1`, [DAY_ROWS_MARKER])
  if (applied.rows.length > 0) return { days: 0, skipped: true }

  const result = await query(
    user,
    `SELECT DISTINCT date_trunc('day', start_time AT TIME ZONE 'UTC') AS day
       FROM activities
      WHERE deleted_at IS NULL
        AND superseded_by IS NOT NULL
        AND end_time - start_time >= make_interval(secs => $1)
      ORDER BY day`,
    [DAY_ROW_MIN_MS / 1000],
  )
  const days = result.rows.map((row) => new Date((row.day as Date).getTime() + MATERIALIZE_WINDOW_MS))
  for (const noon of days) await materializeSuperseded(user, noon)
  await query(user, `INSERT INTO schema_migrations (name) VALUES ($1) ON CONFLICT DO NOTHING`, [
    DAY_ROWS_MARKER,
  ])
  return { days: days.length, skipped: false }
}
