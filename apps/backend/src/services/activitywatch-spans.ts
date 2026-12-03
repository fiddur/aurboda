import { createHash } from 'node:crypto'

import type { Queryable } from '../db/pool.ts'
import type { Activity, ProductivityRecord, ScreentimeCategory } from '../db/types.ts'

import { query } from '../db/connection.ts'
import {
  buildScreentimeActivitySpans,
  MERGE_GAP_MS,
  MIN_SPAN_MS,
  spansToActivities,
} from './screentime-activities.ts'

type Window = { start: Date; end: Date }
interface StoredSpan {
  id: string
  external_id: string
  activity_type: string
  category_id: string | null
  category_path: string
  start_time: Date
  end_time: Date
  device_name: string
  deleted: boolean
  protected: boolean
}

const derived = "source = 'activitywatch' AND external_id IS NOT NULL AND data ? 'category_path'"
const legacyDerived = `${derived} AND NOT (data ? 'device_name')`

// Each user has a separate database. Hold its lock through commit so imports and
// rebuilds on different API processes cannot reconcile the same rows concurrently.
export const lockActivityWatchSpans = (tx: Queryable) =>
  query(tx, "SELECT pg_advisory_xact_lock(hashtext('aurboda:activitywatch:spans'))")

const adoptLegacyDevices = async (tx: Queryable) => {
  // The partial index tracks spans missing a device. Once it is empty, routine
  // uploads can skip the migration without scanning the activity history.
  const pending = await query(tx, `SELECT 1 FROM activities WHERE ${legacyDerived} LIMIT 1`)
  if (!pending.rows.length) return false

  // Attribute legacy spans to the device that recorded the start. Rebuild all
  // devices afterward because an old span may contain data from several devices.
  await query(
    tx,
    `
    UPDATE activities a SET data = jsonb_set(a.data, '{device_name}', to_jsonb(COALESCE((
      SELECT p.device_name FROM productivity p WHERE p.source = 'activitywatch'
        AND p.start_time = a.start_time
      ORDER BY (array_to_string(p.resolved_category, ' > ') = a.data->>'category_path') DESC NULLS LAST,
               p.device_name, p.id LIMIT 1
    ), ''::text)))
    WHERE ${legacyDerived}`,
  )
  return true
}

// Expand to a genuine break in observations on either side. Existing materialized
// spans shortcut long chains. Raw records alone may bridge a boundary before they
// reach the minimum duration needed to have an activity at all.
const completeWindow = async (tx: Queryable, device: string, initial: Window): Promise<Window> => {
  let bounds = initial
  for (;;) {
    const from = new Date(bounds.start.getTime() - MERGE_GAP_MS)
    const to = new Date(bounds.end.getTime() + MERGE_GAP_MS)
    const result = await query<{ start: Date; end: Date }>(
      tx,
      `
      SELECT least($2::timestamptz, min(start_time)) AS start, greatest($3::timestamptz, max(end_time)) AS end
      FROM (
        SELECT start_time, end_time FROM productivity
          WHERE source = 'activitywatch' AND device_name = $1 AND deleted_at IS NULL
            AND resolved_category IS NOT NULL AND start_time <= $5 AND end_time >= $4
        UNION ALL
        SELECT start_time, end_time FROM activities WHERE ${derived}
          AND data->>'device_name' = $1 AND start_time <= $5 AND end_time >= $4
      ) observations`,
      [device, bounds.start, bounds.end, from, to],
    )
    const next = result.rows[0]
    if (+next.start === +bounds.start && +next.end === +bounds.end) return bounds
    bounds = next
  }
}

const storedSpans = async (tx: Queryable, device: string, bounds?: Window): Promise<StoredSpan[]> => {
  const result = await query<StoredSpan>(
    tx,
    `
    SELECT id, external_id, activity_type, start_time, end_time, data->>'category_id' AS category_id,
           data->>'category_path' AS category_path,
           data->>'device_name' AS device_name, deleted_at IS NOT NULL AS deleted,
           ((deleted_at IS NOT NULL AND data->>'aw_retired_at' IS DISTINCT FROM extract(epoch FROM deleted_at)::text)
            OR EXISTS (SELECT 1 FROM activity_override_targets WHERE target_id = a.id)
            OR EXISTS (SELECT 1 FROM notes WHERE entity_type = 'activity' AND entity_id = a.id::text)
            OR EXISTS (SELECT 1 FROM note_links WHERE entity_type = 'activity' AND entity_id = a.id)) AS protected
      FROM activities a WHERE ${derived} AND data->>'device_name' = $1
        ${bounds ? 'AND start_time <= $3 AND end_time >= $2' : ''}
      ORDER BY start_time, id FOR UPDATE OF a`,
    bounds ? [device, bounds.start, bounds.end] : [device],
  )
  return result.rows
}

const loadRecords = async (tx: Queryable, device: string, bounds?: Window) => {
  const result = await query<ProductivityRecord>(
    tx,
    `
    SELECT source, start_time, end_time, activity, duration_sec, device_name, resolved_category
      FROM productivity WHERE source = 'activitywatch' AND device_name = $1 AND deleted_at IS NULL
        AND resolved_category IS NOT NULL ${bounds ? 'AND start_time <= $3 AND end_time >= $2' : ''}
      ORDER BY start_time`,
    bounds ? [device, bounds.start, bounds.end] : [device],
  )
  return result.rows
}

type DesiredSpan = Activity & {
  end_time: Date
  external_id: string
  data: { category_id?: string; category_path: string; device_name: string }
}

const intersect = (a: { start_time: Date; end_time: Date }, b: { start_time: Date; end_time: Date }) =>
  a.start_time < b.end_time && a.end_time > b.start_time

const externalId = (start: Date, suffix: string) => `activitywatch_${start.getTime()}_${suffix}`
const deviceCategorySuffix = (device: string, category: string) =>
  createHash('sha256')
    .update(JSON.stringify([device, category]))
    .digest('hex')

const uncovered = (
  span: DesiredSpan,
  barriers: StoredSpan[],
  matchesCategory: (row: StoredSpan) => boolean,
): Window[] => {
  const parts: Window[] = []
  let start = span.start_time
  for (const row of barriers) {
    if (!intersect(span, row) || !matchesCategory(row)) continue
    if (row.start_time > start) parts.push({ start, end: row.start_time })
    if (row.end_time > start) start = row.end_time
  }
  if (start < span.end_time) parts.push({ start, end: span.end_time })
  return parts.filter((part) => +part.end - +part.start >= MIN_SPAN_MS)
}

const desiredSpans = (
  records: ProductivityRecord[],
  categories: ScreentimeCategory[],
  device: string,
  barriers: StoredSpan[],
) => {
  const spans = spansToActivities(buildScreentimeActivitySpans(records, categories))
  const protectedKeys = new Set(barriers.map((row) => row.external_id))
  return spans.flatMap((activity) => {
    const categoryPath = String(activity.data!.category_path)
    const sameType = categories.filter((category) => category.activity_type_name === activity.activity_type)
    const category = sameType.find((c) => c.name.join(' > ') === categoryPath)
    const span: DesiredSpan = {
      ...activity,
      external_id: activity.external_id!,
      end_time: activity.end_time!,
      data: {
        ...activity.data,
        ...(category ? { category_id: category.id } : {}),
        category_path: categoryPath,
        device_name: device,
      },
    }
    const hashedSuffix = deviceCategorySuffix(device, category?.id ?? categoryPath)
    const suffix = !device && category && sameType.length === 1 ? activity.activity_type : hashedSuffix

    // Names can change without changing a category's ID. Rows from earlier
    // versions have only the path or a key derived from the ID or stable type.
    const matchesCategory = (row: StoredSpan) => {
      if (row.category_id) return row.category_id === category?.id
      if (row.category_path === categoryPath) return true
      if (!category) return false
      return (
        row.external_id === externalId(row.start_time, hashedSuffix) ||
        (sameType.length === 1 && row.external_id === externalId(row.start_time, activity.activity_type))
      )
    }

    return (
      uncovered(span, barriers, matchesCategory)
        .map(({ start, end }) => ({
          ...span,
          start_time: start,
          end_time: end,
          external_id: externalId(start, suffix),
        }))
        // Soft-deleted spans still own their keys in the unique index.
        .filter((candidate) => !protectedKeys.has(candidate.external_id))
    )
  })
}

const writeSpans = async (tx: Queryable, spans: DesiredSpan[], stored: StoredSpan[], cutoff?: Date) => {
  const available = stored.filter((r) => !r.protected)
  const byKey = new Map(available.map((r) => [r.external_id, r]))
  const claimed = new Set<string>()
  const writes = spans.map((span) => {
    const exact = byKey.get(span.external_id)
    if (exact) claimed.add(exact.id)
    return { span, existing: exact }
  })
  for (const write of writes) {
    if (write.existing) continue
    const existing = available.find(
      (row) =>
        !row.deleted &&
        !claimed.has(row.id) &&
        row.category_path === write.span.data.category_path &&
        intersect(row, write.span),
    )
    if (existing) {
      write.existing = existing
      claimed.add(existing.id)
    }
  }
  if (writes.length) {
    // Re-key an existing UUID when backfill moves the start earlier. Notes and
    // other references remain attached. Preserve other providers' data keys.
    // A protected legacy span can still own an old key after moving to another device.
    await query(
      tx,
      `
      INSERT INTO activities AS a (id, source, external_id, activity_type, start_time, end_time, data)
      SELECT coalesce(id, gen_random_uuid()), 'activitywatch', external_id, activity_type, start_time, end_time, data
        FROM jsonb_to_recordset($1) AS s(id uuid, external_id text, activity_type text, start_time timestamptz,
                                         end_time timestamptz, data jsonb)
       WHERE NOT EXISTS (
         SELECT 1 FROM activities existing
          WHERE existing.source = 'activitywatch' AND existing.external_id = s.external_id
            AND existing.id IS DISTINCT FROM s.id
       )
      ON CONFLICT (id) DO UPDATE SET external_id = EXCLUDED.external_id, activity_type = EXCLUDED.activity_type,
        start_time = EXCLUDED.start_time, end_time = EXCLUDED.end_time, deleted_at = NULL,
        data = (a.data - 'aw_retired_at' - 'category_id' - 'score') || EXCLUDED.data
      WHERE (a.external_id, a.activity_type, a.start_time, a.end_time, a.deleted_at, a.data) IS DISTINCT FROM
            (EXCLUDED.external_id, EXCLUDED.activity_type, EXCLUDED.start_time, EXCLUDED.end_time, NULL::timestamptz,
             (a.data - 'aw_retired_at' - 'category_id' - 'score') || EXCLUDED.data)`,
      [JSON.stringify(writes.map(({ span, existing }) => ({ ...span, id: existing?.id })))],
    )
  }
  const stale = available.filter((r) => !r.deleted && !claimed.has(r.id))
  const retired = await query<{ id: string }>(
    tx,
    `
    UPDATE activities SET deleted_at = now(),
      data = data || jsonb_build_object('aw_retired_at', extract(epoch FROM now())::text)
    WHERE id = ANY($1::uuid[]) AND ($2::timestamptz IS NULL OR created_at < $2) RETURNING id`,
    [stale.map((r) => r.id), cutoff ?? null],
  )
  const ids = new Set(retired.rows.map((r) => r.id))
  const deduplicated = stale.filter(
    (row) =>
      ids.has(row.id) &&
      spans.some(
        (span) => +row.start_time === +span.start_time && row.category_path === span.data.category_path,
      ),
  ).length
  return { deduplicated, removed: ids.size - deduplicated, upserted: writes.length }
}

export const reconcileActivityWatchSpans = async (
  tx: Queryable,
  categories: ScreentimeCategory[],
  scope?: { device: string; bounds: Window | undefined },
  cutoff?: Date,
) => {
  const migrated = await adoptLegacyDevices(tx)
  const total = { deduplicated: 0, removed: 0, upserted: 0 }
  // An unchanged upload only checks for legacy spans. Calls without a scope
  // explicitly rebuild all history, even after migration.
  if (scope && !scope.bounds && !migrated) return total
  const devices =
    scope && !migrated
      ? [scope.device]
      : (
          await query<{ device: string }>(
            tx,
            `
    SELECT DISTINCT device_name AS device FROM productivity WHERE source = 'activitywatch'
      AND resolved_category IS NOT NULL AND deleted_at IS NULL
    UNION SELECT DISTINCT data->>'device_name' AS device FROM activities WHERE ${derived} ORDER BY device`,
          )
        ).rows.map((r) => r.device)
  for (const device of devices) {
    const bounds = scope?.bounds && !migrated ? await completeWindow(tx, device, scope.bounds) : undefined
    const stored = await storedSpans(tx, device, bounds)
    const records = await loadRecords(tx, device, bounds)
    const spans = desiredSpans(
      records,
      categories,
      device,
      stored.filter((r) => r.protected),
    )
    const result = await writeSpans(tx, spans, stored, cutoff)
    total.deduplicated += result.deduplicated
    total.removed += result.removed
    total.upserted += result.upserted
  }
  return total
}
