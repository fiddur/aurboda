import { createHash } from 'node:crypto'

import type { Queryable } from '../db/pool.ts'
import type { Activity, ProductivityRecord, ScreentimeCategory } from '../db/types.ts'

import { query } from '../db/connection.ts'
import { maxOf, minOf } from './numeric-extremes.ts'
import {
  buildScreentimeActivitySpans,
  MERGE_GAP_MS,
  MIN_SPAN_MS,
  spansToActivities,
} from './screentime-activities.ts'

export type SpanWindow = { start: Date; end: Date }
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
  annotated: boolean
}

const derived = "source = 'activitywatch' AND external_id IS NOT NULL AND data ? 'category_path'"
const legacyDerived = `${derived} AND NOT (data ? 'device_name')`

// Each user has a separate database. Hold its lock through commit so imports and
// rebuilds on different API processes cannot reconcile the same rows concurrently.
export const lockActivityWatchSpans = (tx: Queryable) =>
  query(tx, "SELECT pg_advisory_xact_lock(hashtext('aurboda:activitywatch:spans'))")

export const hasLegacyActivityWatchSpans = async (tx: Queryable) =>
  (await query(tx, `SELECT 1 FROM activities WHERE ${legacyDerived} LIMIT 1`)).rows.length > 0

// Attribute legacy spans to the device that recorded the start. Rebuild all
// devices afterward because an old span may contain data from several devices.
// System code soft-deleted legacy spans without a marker, so every legacy
// tombstone counts as retired rather than as a user's deletion.
const adoptLegacyDevices = (tx: Queryable) =>
  query(
    tx,
    `
    UPDATE activities a SET data = jsonb_set(a.data, '{device_name}', to_jsonb(COALESCE((
      SELECT p.device_name FROM productivity p WHERE p.source = 'activitywatch'
        AND p.start_time = a.start_time
      ORDER BY (array_to_string(p.resolved_category, ' > ') = a.data->>'category_path') DESC NULLS LAST,
               p.device_name, p.id LIMIT 1
    ), ''::text))) || CASE WHEN a.deleted_at IS NOT NULL AND NOT (a.data ? 'aw_retired_at')
      THEN jsonb_build_object('aw_retired_at', extract(epoch FROM a.deleted_at)::text) ELSE '{}'::jsonb END
    WHERE ${legacyDerived}`,
  )

// Expand to a genuine break in observations on either side. Existing materialized
// spans shortcut long chains. Raw records alone may bridge a boundary before they
// reach the minimum duration needed to have an activity at all.
const completeWindow = async (tx: Queryable, device: string, initial: SpanWindow): Promise<SpanWindow> => {
  let bounds = initial
  for (;;) {
    const from = new Date(bounds.start.getTime() - MERGE_GAP_MS)
    const to = new Date(bounds.end.getTime() + MERGE_GAP_MS)
    const result = await query<{ start: Date; end: Date }>(
      tx,
      `
      SELECT least($2::timestamptz, min(start_time)) AS start, greatest($3::timestamptz, max(end_time)) AS end
      FROM (
        SELECT start_time, end_time FROM productivity p
          WHERE source = 'activitywatch' AND device_name = $1 AND deleted_at IS NULL
            AND (resolved_category IS NOT NULL OR EXISTS (
              SELECT 1 FROM productivity_segments s WHERE s.productivity_id = p.id
            )) AND start_time <= $5 AND end_time >= $4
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

const storedSpans = async (tx: Queryable, device: string, bounds?: SpanWindow): Promise<StoredSpan[]> => {
  const result = await query<StoredSpan>(
    tx,
    `
    SELECT id, external_id, activity_type, start_time, end_time, data->>'category_id' AS category_id,
           data->>'category_path' AS category_path,
           data->>'device_name' AS device_name, deleted_at IS NOT NULL AS deleted,
           CASE WHEN deleted_at IS NOT NULL
             THEN data->>'aw_retired_at' IS DISTINCT FROM extract(epoch FROM deleted_at)::text
             ELSE n.annotated
           END AS protected, n.annotated
      FROM activities a CROSS JOIN LATERAL (SELECT
             EXISTS (SELECT 1 FROM activity_override_targets WHERE target_id = a.id)
               OR EXISTS (SELECT 1 FROM notes WHERE entity_type = 'activity' AND entity_id = a.id::text)
               OR EXISTS (SELECT 1 FROM note_links WHERE entity_type = 'activity' AND entity_id = a.id)
             AS annotated) n
     WHERE ${derived} AND data->>'device_name' = $1
        ${bounds ? 'AND start_time <= $3 AND end_time >= $2' : ''}
      ORDER BY start_time, id FOR UPDATE OF a`,
    bounds ? [device, bounds.start, bounds.end] : [device],
  )
  return result.rows
}

const loadRecords = async (tx: Queryable, device: string, bounds?: SpanWindow) => {
  const result = await query<ProductivityRecord>(
    tx,
    `
    SELECT source, start_time, end_time, activity, duration_sec, device_name, resolved_category, is_segment
      FROM productivity_intervals WHERE source = 'activitywatch' AND device_name = $1 AND deleted_at IS NULL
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
  produced: Set<string>,
): SpanWindow[] => {
  const parts: SpanWindow[] = []
  let start = span.start_time
  for (const row of barriers) {
    if (!intersect(span, row) || !matchesCategory(row)) continue
    produced.add(row.id)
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
  const activities = spansToActivities(buildScreentimeActivitySpans(records, categories))
  const protectedKeys = new Set(barriers.map((row) => row.external_id))
  const produced = new Set<string>()
  const spans = activities.flatMap((activity) => {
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
      uncovered(span, barriers, matchesCategory, produced)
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
  return { produced, spans }
}

type Interval = { start_time: Date; end_time: Date }
type WrittenRow = Interval & { id: string }
type MatchableSpan = Interval & { external_id: string; data: { category_path: string } }
type MatchableRow = Interval & {
  id: string
  external_id: string
  category_path: string
  deleted: boolean
  annotated: boolean
}

const groupBy = <T>(items: T[], key: (item: T) => string) => {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const group = groups.get(key(item))
    if (group) group.push(item)
    else groups.set(key(item), [item])
  }
  return groups
}

const claimIntersecting = <R extends MatchableRow>(
  spans: MatchableSpan[],
  candidates: R[],
  matches: (R | undefined)[],
  claimed: Set<string>,
) => {
  const rowsByCategory = groupBy(candidates, (r) => r.category_path)
  const unmatched = spans.flatMap((span, index) => (matches[index] ? [] : [{ index, span }]))
  for (const [category, pending] of groupBy(unmatched, ({ span }) => span.data.category_path)) {
    const rows = rowsByCategory.get(category) ?? []
    pending.sort((a, b) => +a.span.start_time - +b.span.start_time)
    let cursor = 0
    for (const { index, span } of pending) {
      while (
        cursor < rows.length &&
        (claimed.has(rows[cursor].id) || rows[cursor].end_time <= span.start_time)
      ) {
        cursor++
      }
      for (let i = cursor; i < rows.length && rows[i].start_time < span.end_time; i++) {
        const row = rows[i]
        if (claimed.has(row.id) || !intersect(row, span)) continue
        matches[index] = row
        claimed.add(row.id)
        break
      }
    }
  }
}

// An exact key wins (deleted or live); then the first unclaimed retired row of
// the same category that intersects and carries a note or an override, so the
// annotation is revived rather than left on a tombstone; then the first live,
// unclaimed row of the same category that intersects. Rows arrive ordered by
// start_time.
export const matchStoredSpans = <R extends MatchableRow>(spans: MatchableSpan[], available: R[]) => {
  const byKey = new Map(available.map((r) => [r.external_id, r]))
  const claimed = new Set<string>()
  const matches: (R | undefined)[] = spans.map((span) => {
    const exact = byKey.get(span.external_id)
    if (exact) claimed.add(exact.id)
    return exact
  })
  claimIntersecting(
    spans,
    available.filter((r) => r.deleted && r.annotated),
    matches,
    claimed,
  )
  claimIntersecting(
    spans,
    available.filter((r) => !r.deleted),
    matches,
    claimed,
  )
  return { claimed, matches }
}

const extent = (windows: SpanWindow[]): SpanWindow | undefined => {
  const start = minOf(windows.map((w) => +w.start))
  const end = maxOf(windows.map((w) => +w.end))
  return start === undefined || end === undefined ? undefined : { end: new Date(end), start: new Date(start) }
}

export interface ReconcileResult {
  // Every span row inserted, updated (old and new extents) or retired lies inside it.
  changed: SpanWindow | undefined
  deduplicated: number
  legacy_pending: boolean
  removed: number
  upserted: number
}

const writeSpans = async (
  tx: Queryable,
  spans: DesiredSpan[],
  stored: StoredSpan[],
  produced: Set<string>,
) => {
  const available = stored.filter((r) => !r.protected)
  const { claimed, matches } = matchStoredSpans(spans, available)
  const writes = spans.map((span, index) => ({ span, existing: matches[index] }))
  let written: WrittenRow[] = []
  if (writes.length) {
    // Re-key an existing UUID when backfill moves the start earlier. Notes and
    // other references remain attached. Preserve other providers' data keys.
    // A protected legacy span can still own an old key after moving to another device.
    const result = await query<WrittenRow>(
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
             (a.data - 'aw_retired_at' - 'category_id' - 'score') || EXCLUDED.data)
      RETURNING id, start_time, end_time`,
      [JSON.stringify(writes.map(({ span, existing }) => ({ ...span, id: existing?.id })))],
    )
    written = result.rows
  }
  // A protected span stays frozen only while the records still produce it;
  // otherwise its minutes would also be counted by the span that replaced it.
  const stale = stored.filter((r) => !r.deleted && (r.protected ? !produced.has(r.id) : !claimed.has(r.id)))
  const retired = await query<WrittenRow>(
    tx,
    `
    UPDATE activities SET deleted_at = now(),
      data = data || jsonb_build_object('aw_retired_at', extract(epoch FROM now())::text)
    WHERE id = ANY($1::uuid[]) RETURNING id, start_time, end_time`,
    [stale.map((r) => r.id)],
  )
  const ids = new Set(retired.rows.map((r) => r.id))
  const spanKey = (start: Date, categoryPath: string) => JSON.stringify([+start, categoryPath])
  const desired = new Set(spans.map((span) => spanKey(span.start_time, span.data.category_path)))
  const deduplicated = stale.filter(
    (row) => ids.has(row.id) && desired.has(spanKey(row.start_time, row.category_path)),
  ).length
  const before = new Map(stored.map((row) => [row.id, row]))
  const previous = written.flatMap((row) => {
    const prior = before.get(row.id)
    return prior ? [prior] : []
  })
  const changed = extent(
    [...written, ...previous, ...retired.rows].map((row) => ({ end: row.end_time, start: row.start_time })),
  )
  return { changed, deduplicated, removed: ids.size - deduplicated, upserted: writes.length }
}

// A scoped call (an upload) never adopts legacy spans: adoption rebuilds every
// device's history, so it runs in the background after the upload commits.
export const reconcileActivityWatchSpans = async (
  tx: Queryable,
  categories: ScreentimeCategory[],
  scope?: { device: string; bounds: SpanWindow | undefined },
): Promise<ReconcileResult> => {
  const total: ReconcileResult = {
    changed: undefined,
    deduplicated: 0,
    legacy_pending: false,
    removed: 0,
    upserted: 0,
  }
  if (scope) {
    if (await hasLegacyActivityWatchSpans(tx)) return { ...total, legacy_pending: true }
    if (!scope.bounds) return total
  } else {
    await adoptLegacyDevices(tx)
  }
  const devices = scope
    ? [scope.device]
    : (
        await query<{ device: string }>(
          tx,
          `
    SELECT DISTINCT device_name AS device FROM productivity WHERE source = 'activitywatch'
      AND (resolved_category IS NOT NULL OR browser_segments IS NOT NULL) AND deleted_at IS NULL
    UNION SELECT DISTINCT data->>'device_name' AS device FROM activities WHERE ${derived} ORDER BY device`,
        )
      ).rows.map((r) => r.device)
  const changes: SpanWindow[] = []
  for (const device of devices) {
    const bounds = scope?.bounds ? await completeWindow(tx, device, scope.bounds) : undefined
    const stored = await storedSpans(tx, device, bounds)
    const records = await loadRecords(tx, device, bounds)
    const { produced, spans } = desiredSpans(
      records,
      categories,
      device,
      stored.filter((r) => r.protected),
    )
    const result = await writeSpans(tx, spans, stored, produced)
    total.deduplicated += result.deduplicated
    total.removed += result.removed
    total.upserted += result.upserted
    if (result.changed) changes.push(result.changed)
  }
  return { ...total, changed: extent(changes) }
}
