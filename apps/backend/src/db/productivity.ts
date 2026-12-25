import format from 'pg-format'

import type { Queryable } from './pool.ts'
import type { ProductivityRecord } from './types.ts'

import { query } from './connection.ts'

/**
 * Convert a JS string array to a PostgreSQL array literal.
 *
 * pg-format's %L treats JS arrays as sub-tuples for multi-row VALUES,
 * so we must serialize TEXT[] columns ourselves before formatting.
 *
 * Examples:
 *   ['TV']                       → '{TV}'
 *   ['Work', 'Programming']      → '{Work,Programming}'
 *   ['has "quotes"', 'a,comma']  → '{"has \\"quotes\\"","a,comma"}'
 *   null / undefined              → null
 */
export const toPgArray = (arr: string[] | null | undefined): string | null => {
  if (arr == null) return null

  const escaped = arr.map((s) => {
    // Quote the element if it contains special chars, is empty, or looks like a keyword
    if (s === '' || /[{},"\\\s]/.test(s) || s.toUpperCase() === 'NULL') {
      return '"' + s.replaceAll('\\', '\\\\').replaceAll('"', '\\"') + '"'
    }
    return s
  })

  return '{' + escaped.join(',') + '}'
}

export const insertProductivity = async (
  user: string | Queryable,
  records: ProductivityRecord[],
  {
    preserveHeartbeats = false,
    ruleTimedOut = false,
  }: {
    preserveHeartbeats?: boolean
    /** Keep a stored category over a shallower or missing one, unless the title it came from changed. */
    ruleTimedOut?: boolean
  } = {},
) => {
  if (records.length === 0) return 0

  const values = records.map((r) => [
    r.source || 'rescuetime',
    r.start_time,
    r.end_time,
    r.activity,
    r.browser_segments?.length === 0 ? null : r.title || null,
    r.category,
    r.productivity,
    r.duration_sec,
    r.is_mobile || false,
    r.device_name ?? '',
    toPgArray(r.resolved_category) ?? null,
    JSON.stringify(r.browser_segments) ?? null,
  ])

  // An empty array clears the title and browser details for this foreground event.
  // Later heartbeats can extend the duration while the redaction stays in place.
  const result = await query(
    user,
    format(
      `INSERT INTO productivity (source, start_time, end_time, activity, title, category, productivity, duration_sec, is_mobile, device_name, resolved_category, browser_segments)
       VALUES %L
       ON CONFLICT (source, start_time, activity, device_name) DO UPDATE SET
         end_time = ${preserveHeartbeats ? 'GREATEST(EXCLUDED.end_time, productivity.end_time)' : 'EXCLUDED.end_time'},
         title = CASE WHEN EXCLUDED.browser_segments = '[]' OR productivity.browser_segments = '[]' THEN NULL
                      WHEN EXCLUDED.browser_segments IS NULL AND productivity.browser_segments IS NOT NULL
                      THEN productivity.title ELSE EXCLUDED.title END,
         category = EXCLUDED.category,
         productivity = EXCLUDED.productivity,
         duration_sec = ${preserveHeartbeats ? 'GREATEST(EXCLUDED.duration_sec, productivity.duration_sec)' : 'EXCLUDED.duration_sec'},
         resolved_category = CASE WHEN productivity.browser_segments = '[]' OR
                                       (EXCLUDED.browser_segments IS NULL AND productivity.browser_segments IS NOT NULL)${
                                         ruleTimedOut
                                           ? ` OR
                                       (EXCLUDED.title IS NOT DISTINCT FROM productivity.title AND
                                        COALESCE(cardinality(productivity.resolved_category), 0) >
                                        COALESCE(cardinality(EXCLUDED.resolved_category), 0))`
                                           : ''
                                       }
                                  THEN productivity.resolved_category ELSE EXCLUDED.resolved_category END,
         browser_segments = CASE WHEN productivity.browser_segments = '[]' THEN productivity.browser_segments
                                 ELSE COALESCE(EXCLUDED.browser_segments, productivity.browser_segments) END
       WHERE productivity.deleted_at IS NULL
         ${
           preserveHeartbeats
             ? `AND (EXCLUDED.end_time > productivity.end_time OR (
                productivity.browser_segments IS DISTINCT FROM '[]' AND (
                  EXCLUDED.browser_segments = '[]' OR (
                    EXCLUDED.end_time = productivity.end_time AND EXCLUDED.browser_segments IS NOT NULL AND
                    (EXCLUDED.title, EXCLUDED.browser_segments) IS DISTINCT FROM (productivity.title, productivity.browser_segments)
                  )
                )
              ))`
             : ''
         }`,
      values,
    ),
  )
  return result.rowCount ?? 0
}

export interface UploadedInterval {
  activity: string
  title?: string
  start: Date
  end: Date
  has_tab_details?: boolean
}

// A row inside an uploaded event of the same app and title is a piece an earlier agent stored from
// a clipped read; the event's own row was replaced through the conflict key. The second of slack
// covers the piece's end, which was stored from a duration rounded to whole seconds. With tab details
// the title is not compared: the agent may have blanked or cleaned it while the pieces kept the raw one.
export const supersedeClippedProductivity = async (
  user: string | Queryable,
  deviceName: string,
  events: UploadedInterval[],
) => {
  if (events.length === 0) return 0

  const values = events.map((e) => [
    e.activity,
    e.title || null,
    e.start.toISOString(),
    e.end.toISOString(),
    e.has_tab_details === true,
  ])
  const from = events.reduce((least, e) => (e.start < least ? e.start : least), events[0].start)
  const to = events.reduce((most, e) => (e.end > most ? e.end : most), events[0].end)

  // The batch's whole range gives the planner an index range; per-event bounds from VALUES alone
  // planned a scan of the device's entire history.
  const result = await query(
    user,
    format(
      `UPDATE productivity p SET deleted_at = NOW()
       FROM (VALUES %L) AS e(activity, title, start_time, end_time, has_tab_details)
       WHERE p.source = 'activitywatch'
         AND p.device_name = $1
         AND p.deleted_at IS NULL
         AND p.start_time > $2 AND p.start_time < $3
         AND p.activity = e.activity
         AND (e.has_tab_details::BOOLEAN OR p.title IS NOT DISTINCT FROM e.title::TEXT)
         AND p.start_time > e.start_time::TIMESTAMPTZ
         AND p.start_time < e.end_time::TIMESTAMPTZ
         AND p.end_time <= e.end_time::TIMESTAMPTZ + INTERVAL '1 second'`,
      values,
    ),
    [deviceName, from, to],
  )
  return result.rowCount ?? 0
}

export const getProductivity = async (
  user: string,
  start: Date,
  end: Date,
  intervals = false,
): Promise<ProductivityRecord[]> => {
  const result = await query(
    user,
    `SELECT id, source, start_time, end_time, activity, title, ${intervals ? 'NULL AS browser_segments' : 'browser_segments'}, category, productivity, duration_sec, is_mobile, device_name, resolved_category
     FROM ${intervals ? 'productivity_intervals' : 'productivity'}
     WHERE start_time >= $1 AND start_time <= $2
       AND deleted_at IS NULL
     ORDER BY start_time`,
    [start, end],
  )

  return result.rows.map((row) => ({
    activity: row.activity,
    browser_segments: row.browser_segments ?? undefined,
    category: row.category,
    device_name: row.device_name || undefined,
    duration_sec: row.duration_sec,
    end_time: new Date(row.end_time),
    id: row.id,
    is_mobile: row.is_mobile,
    productivity: row.productivity,
    resolved_category: row.resolved_category || undefined,
    source: row.source,
    start_time: new Date(row.start_time),
    title: row.title || undefined,
  }))
}

export const getProductivityById = async (user: string, id: string): Promise<ProductivityRecord | null> => {
  const result = await query(
    user,
    `SELECT id, source, start_time, end_time, activity, title, browser_segments, category, productivity, duration_sec, is_mobile, device_name, resolved_category
     FROM productivity
     WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  )

  if (result.rows.length === 0) return null
  const row = result.rows[0]
  return {
    activity: row.activity,
    browser_segments: row.browser_segments ?? undefined,
    category: row.category,
    device_name: row.device_name || undefined,
    duration_sec: row.duration_sec,
    end_time: new Date(row.end_time),
    id: row.id,
    is_mobile: row.is_mobile,
    productivity: row.productivity,
    resolved_category: row.resolved_category || undefined,
    source: row.source,
    start_time: new Date(row.start_time),
    title: row.title || undefined,
  }
}

export const deleteProductivityRecord = async (user: string, id: string): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE productivity SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL`,
    [id],
  )

  return (result.rowCount ?? 0) > 0
}

export const restoreProductivityRecord = async (user: string, id: string): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE productivity SET deleted_at = NULL WHERE id = $1 AND deleted_at IS NOT NULL`,
    [id],
  )

  return (result.rowCount ?? 0) > 0
}

/** Used after category rules change to recategorize all records. */
export const batchUpdateResolvedCategory = async (
  user: string,
  updates: Array<{ id: string; resolved_category: string[] | null }>,
) => {
  if (updates.length === 0) return

  // Convert JS arrays to PostgreSQL array literals; pg-format %L treats
  // JS arrays as sub-tuples, which produces invalid TEXT[] values.
  const values = updates.map((u) => [u.id, toPgArray(u.resolved_category)])

  await query(
    user,
    format(
      `UPDATE productivity AS p
       SET resolved_category = v.resolved_category::TEXT[]
       FROM (VALUES %L) AS v(id, resolved_category)
       WHERE p.id = v.id::UUID`,
      values,
    ),
  )
}

/**
 * Get distinct app/title combinations with their resolved categories and usage stats.
 *
 * Groups by (activity, title, resolved_category) so that e.g. "firefox" opened to
 * a Netflix page appears separately from "firefox" opened to GitHub — making it
 * clear why a browser app shows up under a particular category. Browser time a
 * device reports by tab is listed by site instead of title.
 *
 * Useful for category management UI: shows what's matched and what isn't, with
 * enough context to understand why.
 */
export const getDistinctApps = async (
  user: string,
  categoryPath?: string[],
): Promise<
  Array<{
    activity: string
    title?: string
    is_site?: true
    resolved_category?: string[]
    total_duration_sec: number
    record_count: number
    last_seen: Date
  }>
> => {
  const result = await query(
    user,
    `SELECT activity, COALESCE(context, title) AS title, (context IS NOT NULL) AS is_site, resolved_category,
            SUM(duration_sec)::int AS total_duration_sec,
            COUNT(*)::int AS record_count,
            MAX(start_time) AS last_seen
     FROM productivity_intervals
     WHERE deleted_at IS NULL
       ${categoryPath ? 'AND resolved_category[1:cardinality($1::text[])] = $1::text[]' : ''}
     GROUP BY activity, COALESCE(context, title), (context IS NOT NULL), resolved_category
     ORDER BY MAX(start_time) DESC`,
    categoryPath ? [categoryPath] : [],
  )

  return result.rows.map((row) => ({
    activity: row.activity,
    ...(row.is_site ? { is_site: true as const } : {}),
    last_seen: new Date(row.last_seen as string),
    record_count: row.record_count,
    resolved_category: row.resolved_category || undefined,
    title: row.title || undefined,
    total_duration_sec: row.total_duration_sec,
  }))
}

export const getUncategorizedAppTitles = async (
  user: string,
  start: Date,
  end: Date,
): Promise<
  Array<{
    activity: string
    title?: string
    is_site?: true
    total_duration_sec: number
    record_count: number
    last_seen: Date
  }>
> => {
  const result = await query(
    user,
    `SELECT activity, COALESCE(context, title) AS title, (context IS NOT NULL) AS is_site,
            SUM(duration_sec)::int AS total_duration_sec,
            COUNT(*)::int AS record_count,
            MAX(start_time) AS last_seen
     FROM productivity_intervals
     WHERE deleted_at IS NULL AND resolved_category IS NULL
       AND start_time >= $1 AND start_time <= $2
     GROUP BY activity, COALESCE(context, title), (context IS NOT NULL)`,
    [start, end],
  )

  return result.rows.map((row) => ({
    activity: row.activity,
    ...(row.is_site ? { is_site: true as const } : {}),
    last_seen: new Date(row.last_seen as string),
    record_count: row.record_count,
    title: row.title || undefined,
    total_duration_sec: row.total_duration_sec,
  }))
}

export interface ProductivityBucketRow {
  bucket_start: Date
  resolved_category: string[] | null
  total_sec: number
  record_count: number
}

/**
 * Used for the horizontal timeline stacked bar chart.
 *
 * Uses date_bin with timezone support for DST-correct bucket alignment.
 */
export const getProductivityBucketed = async (
  user: string,
  start: Date,
  end: Date,
  interval: string,
  tz: string = 'UTC',
): Promise<ProductivityBucketRow[]> => {
  const result = await query(
    user,
    `SELECT
       date_bin($3::interval, start_time AT TIME ZONE $4, ($1 AT TIME ZONE $4)::timestamp) AT TIME ZONE $4 AS bucket_start,
       resolved_category,
       SUM(duration_sec)::int AS total_sec,
       COUNT(*)::int AS record_count
     FROM productivity_intervals
     WHERE start_time >= $1 AND start_time < $2 AND deleted_at IS NULL
     GROUP BY bucket_start, resolved_category
     ORDER BY bucket_start`,
    [start, end, interval, tz],
  )

  return result.rows.map((row) => ({
    bucket_start: new Date(row.bucket_start as string),
    record_count: row.record_count as number,
    resolved_category: row.resolved_category || null,
    total_sec: row.total_sec as number,
  }))
}

/** Returns only what categorization needs, to minimize memory usage. */
export const getAllProductivityForCategorization = async (
  user: string,
): Promise<
  Array<{
    id: string
    activity: string
    title?: string
    has_segments: boolean
    resolved_category: string[] | null
  }>
> => {
  const result = await query(
    user,
    `SELECT id, activity, title, browser_segments IS NOT NULL AS has_segments, resolved_category
       FROM productivity WHERE deleted_at IS NULL`,
  )

  return result.rows.map((row) => ({
    activity: row.activity,
    has_segments: row.has_segments,
    id: row.id,
    resolved_category: row.resolved_category ?? null,
    title: row.title || undefined,
  }))
}
