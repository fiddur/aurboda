import type { BrowserSegment } from '@aurboda/api-spec'

import format from 'pg-format'

import type { Queryable } from './pool.ts'

import { query } from './connection.ts'
import { toPgArray } from './productivity.ts'

export interface ProductivitySegmentSource {
  id: string
  activity: string
  title?: string
  start_time: Date
  duration_sec: number
  browser_segments?: BrowserSegment[]
}

export interface ProductivitySegmentRow {
  productivity_id: string
  start_time: Date
  end_time: Date
  duration_sec: number
  title?: string
  context?: string
  resolved_category: string[] | null
}

export const getProductivitySegmentSources = async (
  tx: Queryable,
  ids: string[],
): Promise<ProductivitySegmentSource[]> => {
  if (ids.length === 0) return []
  const result = await query(
    tx,
    `SELECT id, activity, title, start_time, duration_sec, browser_segments
       FROM productivity WHERE id = ANY($1::uuid[])`,
    [ids],
  )
  return result.rows.map((row) => ({
    activity: row.activity,
    browser_segments: row.browser_segments ?? undefined,
    duration_sec: row.duration_sec,
    id: row.id,
    start_time: new Date(row.start_time),
    title: row.title || undefined,
  }))
}

export const getProductivitySegments = async (
  tx: string | Queryable,
  ids: string[],
): Promise<ProductivitySegmentRow[]> => {
  if (ids.length === 0) return []
  const result = await query(
    tx,
    `SELECT productivity_id, start_time, end_time, duration_sec, title, context, resolved_category
       FROM productivity_segments WHERE productivity_id = ANY($1::uuid[])
      ORDER BY productivity_id, start_time`,
    [ids],
  )
  return result.rows.map((row) => ({
    context: row.context ?? undefined,
    duration_sec: row.duration_sec,
    end_time: new Date(row.end_time),
    productivity_id: row.productivity_id,
    resolved_category: row.resolved_category ?? null,
    start_time: new Date(row.start_time),
    title: row.title ?? undefined,
  }))
}

/** Replaces every stored part of the records in `ids` with `rows`. */
export const replaceProductivitySegments = async (
  tx: Queryable,
  ids: string[],
  rows: ProductivitySegmentRow[],
): Promise<void> => {
  if (ids.length === 0) return
  await query(tx, `DELETE FROM productivity_segments WHERE productivity_id = ANY($1::uuid[])`, [ids])
  if (rows.length === 0) return
  await query(
    tx,
    format(
      `INSERT INTO productivity_segments
         (productivity_id, start_time, end_time, duration_sec, title, context, resolved_category)
       VALUES %L`,
      rows.map((row) => [
        row.productivity_id,
        row.start_time.toISOString(),
        row.end_time.toISOString(),
        row.duration_sec,
        row.title ?? null,
        row.context ?? null,
        toPgArray(row.resolved_category),
      ]),
    ),
  )
}

/**
 * Records of one upload that have or had segments. `browser_segments` never returns to NULL once
 * set, so this finds every record that may hold stored parts.
 */
export const getSegmentedProductivityIds = async (
  tx: Queryable,
  deviceName: string,
  startTimes: Date[],
): Promise<string[]> => {
  if (startTimes.length === 0) return []
  const result = await query<{ id: string }>(
    tx,
    `SELECT id FROM productivity
      WHERE source = 'activitywatch' AND device_name = $1 AND start_time = ANY($2::timestamptz[])
        AND deleted_at IS NULL AND browser_segments IS NOT NULL`,
    [deviceName, startTimes],
  )
  return result.rows.map((row) => row.id)
}
