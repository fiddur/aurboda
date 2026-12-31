/** Triggers supersession materialization on writes that may change the merge topology. */
import format from 'pg-format'

import type { Queryable } from '../pool.ts'
import type { Activity, ActivityUpdate, LegacyMatch } from '../types.ts'

import { normalizeItemValue } from '../../services/activity-measures.ts'
import { UUID_RE } from '../../utils.ts'
import { query, withUserTransaction } from '../connection.ts'
import { buildDynamicUpdate, type UpdateEntry } from '../dynamic-update.ts'
import { copyActivityNoteLinksIn } from '../note-links.ts'
import { reanchorNotes } from '../notes.ts'
import { copyActivityPeopleIn } from '../people.ts'
import { type InsertedActivityKey, mapActivityRow, mapInsertedActivityKey } from '../row-mappers.ts'
import { isSupersedable } from './merge.ts'
import { activityColumns, getActivityById } from './queries.ts'
import { daysCovered, materializeSuperseded, materializeSupersededOnDays } from './supersession.ts'

/**
 * Replace `sourceIds` with the merged activity in one transaction: the originals
 * are soft-deleted first, then the merged row is written, the originals' notes
 * are re-anchored onto it, and it is with everyone they were with.
 * `idx_activities_type_time` ignores `deleted_at`, so a row of the merged row's
 * source that already holds its (type, start_time) slot — the earliest original,
 * when it was created by hand — becomes the merged activity instead of colliding
 * with a duplicate INSERT (#1251).
 */
export const insertMergedActivity = async (
  user: string,
  merged: Activity,
  sourceIds: string[],
): Promise<string> =>
  withUserTransaction(user, async (tx) => {
    await query(
      tx,
      `UPDATE activities SET deleted_at = NOW() WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`,
      [sourceIds],
    )
    const existing = await query<{ id: string }>(
      tx,
      `SELECT id FROM activities
        WHERE source = $1 AND external_id IS NULL AND activity_type = $2 AND start_time = $3
          AND id = ANY($4::uuid[])
        LIMIT 1`,
      [merged.source, merged.activity_type, merged.start_time, sourceIds],
    )
    let id: string
    if (existing.rows.length > 0) {
      id = existing.rows[0].id
      await query(
        tx,
        `UPDATE activities SET end_time = $2, title = $3, data = $4, deleted_at = NULL, superseded_by = NULL
          WHERE id = $1`,
        [id, merged.end_time ?? null, merged.title ?? null, merged.data ?? null],
      )
    } else {
      const inserted = await query<{ id: string }>(
        tx,
        `INSERT INTO activities (id, source, activity_type, start_time, end_time, title, data)
         VALUES (COALESCE($1, gen_random_uuid()), $2, $3, $4, $5, $6, $7)
         RETURNING id`,
        [
          merged.id ?? null,
          merged.source,
          merged.activity_type,
          merged.start_time,
          merged.end_time ?? null,
          merged.title ?? null,
          merged.data ?? null,
        ],
      )
      id = inserted.rows[0].id
    }
    const others = sourceIds.filter((sourceId) => sourceId !== id)
    await reanchorNotes(tx, 'activity', others, id)
    await copyActivityPeopleIn(tx, others, id)
    await copyActivityNoteLinksIn(tx, others, id)
    return id
  })

/**
 * Another app writes a Sleep as Android session back to Health Connect with the same start. An edit of one of
 * the two is an edit of the night, so it targets the other as well: an edit that changed the type or moved the
 * times no longer covers the other by overlapping it. Answers the starts at which a sleep was linked.
 */
export const linkSleepCopiesToEdits = async (db: Queryable | string, starts: Date[]): Promise<Date[]> => {
  if (starts.length === 0) return []
  const { rows } = await query<{ start_time: Date }>(
    db,
    `WITH pairs AS (
       SELECT own.id AS own_id, copy.id AS copy_id, own.start_time
         FROM activities own
         JOIN activities copy ON copy.start_time = own.start_time
        WHERE own.source = 'sleep_as_android' AND own.activity_type = 'sleep'
          AND copy.source = 'health_connect' AND copy.activity_type = 'sleep' AND copy.external_id IS NULL
          AND own.start_time = ANY($1::timestamptz[])
     ), missing AS (
       SELECT own_id AS edited_id, copy_id AS target_id, start_time FROM pairs
       UNION ALL
       SELECT copy_id, own_id, start_time FROM pairs
     ), linked AS (
       INSERT INTO activity_override_targets (override_id, target_id)
       SELECT link.override_id, m.target_id
         FROM missing m
         JOIN activity_override_targets link ON link.target_id = m.edited_id
         JOIN activities edit ON edit.id = link.override_id AND edit.deleted_at IS NULL
       ON CONFLICT DO NOTHING
       RETURNING target_id
     )
     SELECT DISTINCT m.start_time FROM missing m JOIN linked USING (target_id)`,
    [starts],
  )
  return rows.map((row) => row.start_time)
}

/**
 * Insert an aurboda override row that supersedes one or more synced
 * activities. Each `target_id` becomes a row in `activity_override_targets`;
 * cross-merge picks the override as winner whenever any group member is
 * a target. Re-materializes supersession.
 *
 * `targetIds` is non-empty (an override with no targets is just a regular
 * aurboda activity). The
 * UNIQUE constraint on `target_id` rejects an override that tries to claim
 * a target already overridden by someone else; the caller catches the
 * unique-violation and either reuses the existing override or aborts.
 *
 * Reuses an existing aurboda row at the same `(activity_type, start_time)`
 * if one already exists — the legacy partial-unique index
 * `idx_activities_type_time` would otherwise reject the INSERT, and
 * pre-#735 single-target overrides may have left aurboda rows whose join
 * links don't cover all of today's merge-group members. The reuse path
 * updates the row's fields with the new input and attaches the new
 * targets via `ON CONFLICT DO NOTHING`.
 */
export const insertOverride = async (
  user: string,
  targetIds: string[],
  override: Omit<Activity, 'source' | 'override_target_ids'>,
): Promise<Activity | null> => {
  if (targetIds.length === 0) {
    throw new Error('insertOverride requires at least one target id')
  }
  const committed = await withUserTransaction(user, async (tx) => {
    // Look for an existing aurboda row at the same (type, start_time),
    // including soft-deleted ones. The partial unique index
    // `idx_activities_type_time` doesn't filter on `deleted_at`, so a
    // soft-deleted aurboda row (e.g. from a prior "revert to source") still
    // occupies the (source, type, start_time) slot. INSERTing a fresh row
    // would 23505 — instead, revive the soft-deleted row by clearing
    // `deleted_at` and overwriting its fields with the new input.
    const existing = await query(
      tx,
      `SELECT id, source, external_id, activity_type, start_time, end_time, title, data, deleted_at, superseded_by
         FROM activities
        WHERE source = 'aurboda'
          AND activity_type = $1
          AND start_time = $2
        LIMIT 1`,
      [override.activity_type, override.start_time],
    )

    let row: Record<string, unknown>
    if (existing.rows.length > 0) {
      // Update the existing row's fields with the new input. `start_time`
      // is part of the lookup key so doesn't change; every other field is
      // overwritten. `deleted_at = NULL` revives a soft-deleted override.
      const updated = await query(
        tx,
        `UPDATE activities SET
           end_time = $2,
           title = $3,
           data = $4,
           deleted_at = NULL
         WHERE id = $1
         RETURNING id, source, external_id, activity_type, start_time, end_time, title, data, deleted_at, superseded_by`,
        [
          existing.rows[0].id,
          override.end_time ?? null,
          override.title ?? null,
          override.data ? JSON.stringify(override.data) : null,
        ],
      )
      row = updated.rows[0]
    } else {
      const inserted = await query(
        tx,
        `INSERT INTO activities (source, activity_type, start_time, end_time, title, data)
         VALUES ('aurboda', $1, $2, $3, $4, $5)
         RETURNING id, source, external_id, activity_type, start_time, end_time, title, data, deleted_at, superseded_by`,
        [
          override.activity_type,
          override.start_time,
          override.end_time ?? null,
          override.title ?? null,
          override.data ? JSON.stringify(override.data) : null,
        ],
      )
      // Nothing was written, so committing the empty transaction equals rolling it back.
      if (inserted.rows.length === 0) return null
      row = inserted.rows[0]
    }
    const overrideId = row.id as string
    // Bulk insert target links via VALUES ($1, $2), ($1, $3), …
    // ON CONFLICT DO NOTHING handles the reuse path where some of the
    // requested targets are already linked from a prior edit.
    const valueClauses = targetIds.map((_, i) => `($1, $${i + 2})`).join(', ')
    await query(
      tx,
      `INSERT INTO activity_override_targets (override_id, target_id) VALUES ${valueClauses}
       ON CONFLICT DO NOTHING`,
      [overrideId, ...targetIds],
    )
    const sleeps = await query<{ start_time: Date }>(
      tx,
      `SELECT start_time FROM activities WHERE id = ANY($1::uuid[]) AND activity_type = 'sleep'`,
      [targetIds],
    )
    await linkSleepCopiesToEdits(
      tx,
      sleeps.rows.map((sleep) => sleep.start_time),
    )
    // Re-read targets so the returned row reflects the full link set
    // (including any pre-existing links on the reused row).
    const allTargets = await query<{ ids: string[] | null }>(
      tx,
      `SELECT array_agg(target_id) AS ids FROM activity_override_targets WHERE override_id = $1`,
      [overrideId],
    )
    return { ids: allTargets.rows[0]?.ids ?? targetIds, row }
  })
  if (!committed) return null
  await materializeSuperseded(user, override.start_time)
  return mapActivityRow({ ...committed.row, override_target_ids: committed.ids })
}

export interface UpsertActivityResult {
  /** Undefined when the conflicting row is soft-deleted, which is left untouched. */
  id: string | undefined
  changed: boolean
}

/**
 * `overwrite` (the default) lets the incoming row replace type and title. `fill_in` is for a
 * copy of another source's activity (a Health Connect session stored under the provider's
 * identity, #1831): it may replace a generic `exercise` type with a specific one and fill an
 * empty title, but never replaces what the provider wrote.
 */
export interface UpsertActivityOptions {
  onConflict?: 'overwrite' | 'fill_in'
}

const conflictType = (mode: UpsertActivityOptions['onConflict']): string =>
  mode === 'fill_in'
    ? `CASE WHEN activities.activity_type = 'exercise' AND EXCLUDED.activity_type <> 'exercise'
            THEN EXCLUDED.activity_type ELSE activities.activity_type END`
    : 'EXCLUDED.activity_type'

const conflictTitle = (mode: UpsertActivityOptions['onConflict']): string =>
  mode === 'fill_in'
    ? `CASE WHEN activities.title IS NULL OR activities.title = ''
            THEN COALESCE(EXCLUDED.title, activities.title) ELSE activities.title END`
    : 'EXCLUDED.title'

/**
 * Upsert that reports whether it wrote anything. An identical re-upsert fails the
 * `IS DISTINCT FROM` guard, so it neither rewrites the row nor counts as a change:
 * deduction rules notify only on a change, so re-evaluating a settled window does not
 * re-trigger evaluation.
 */
export const upsertActivity = async (
  user: string,
  activity: Activity,
  { onConflict }: UpsertActivityOptions = {},
): Promise<UpsertActivityResult> => {
  const type = conflictType(onConflict)
  const title = conflictTitle(onConflict)
  let writtenId: string | undefined
  if (activity.external_id) {
    // Upsert by external_id (for sourced data like calendar events, Oura tags, lastfm)
    const result = await query(
      user,
      `INSERT INTO activities (id, source, external_id, activity_type, start_time, end_time, title, data)
       VALUES (COALESCE($1, gen_random_uuid()), $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (source, external_id) WHERE external_id IS NOT NULL DO UPDATE SET
         activity_type = ${type},
         start_time = EXCLUDED.start_time,
         end_time = EXCLUDED.end_time,
         title = ${title},
         data = COALESCE(activities.data, '{}'::jsonb) || EXCLUDED.data
       WHERE activities.deleted_at IS NULL
         AND (activities.activity_type, activities.start_time, activities.end_time, activities.title, activities.data)
             IS DISTINCT FROM
             (${type}, EXCLUDED.start_time, EXCLUDED.end_time, ${title},
              COALESCE(activities.data, '{}'::jsonb) || EXCLUDED.data)
       RETURNING id`,
      [
        activity.id,
        activity.source,
        activity.external_id,
        activity.activity_type,
        activity.start_time,
        activity.end_time,
        activity.title,
        activity.data,
      ],
    )
    writtenId = result.rows[0]?.id as string | undefined
  } else {
    // Upsert by type + time (for sync data without external_id)
    const result = await query(
      user,
      `INSERT INTO activities (id, source, activity_type, start_time, end_time, title, data)
       VALUES (COALESCE($1, gen_random_uuid()), $2, $3, $4, $5, $6, $7)
       ON CONFLICT (source, activity_type, start_time) WHERE external_id IS NULL DO UPDATE SET
         end_time = EXCLUDED.end_time,
         title = ${title},
         data = COALESCE(activities.data, '{}'::jsonb) || EXCLUDED.data
       WHERE activities.deleted_at IS NULL
         AND (activities.end_time, activities.title, activities.data)
             IS DISTINCT FROM
             (EXCLUDED.end_time, ${title}, COALESCE(activities.data, '{}'::jsonb) || EXCLUDED.data)
       RETURNING id`,
      [
        activity.id,
        activity.source,
        activity.activity_type,
        activity.start_time,
        activity.end_time,
        activity.title,
        activity.data,
      ],
    )
    writtenId = result.rows[0]?.id as string | undefined
  }

  if (!writtenId) return { changed: false, id: await findLiveConflictingId(user, activity) }

  // Materialize superseded_by so chart/trend queries exclude cross-source duplicates.
  // Skipped for activity types that don't participate in merging (see isSupersedable).
  if (isSupersedable(activity)) {
    await materializeSupersededOnDays(user, daysCovered([activity]))
  }

  return { changed: true, id: writtenId }
}

const findLiveConflictingId = async (user: string, activity: Activity): Promise<string | undefined> => {
  const result = activity.external_id
    ? await query(
        user,
        `SELECT id FROM activities WHERE source = $1 AND external_id = $2 AND deleted_at IS NULL`,
        [activity.source, activity.external_id],
      )
    : await query(
        user,
        `SELECT id FROM activities
         WHERE source = $1 AND activity_type = $2 AND start_time = $3
           AND external_id IS NULL AND deleted_at IS NULL`,
        [activity.source, activity.activity_type, activity.start_time],
      )
  return result.rows[0]?.id as string | undefined
}

/**
 * The live hand-logged rows at one instant: the one the `(source, activity_type, start_time)`
 * index holds (`external_id` NULL) and the separate same-instant events stored under `manual:`.
 */
export const findSameInstantManualActivities = async (
  user: string,
  key: Pick<Activity, 'source' | 'activity_type' | 'start_time'>,
): Promise<Activity[]> => {
  const result = await query(
    user,
    `SELECT ${activityColumns()} FROM activities
     WHERE source = $1 AND activity_type = $2 AND start_time = $3
       AND (external_id IS NULL OR external_id LIKE 'manual:%') AND deleted_at IS NULL
     ORDER BY external_id NULLS FIRST, id`,
    [key.source, key.activity_type, key.start_time],
  )
  return result.rows.map(mapActivityRow)
}

export const insertActivity = async (
  user: string,
  activity: Activity,
  options?: UpsertActivityOptions,
): Promise<string> => (await upsertActivity(user, activity, options)).id as string

/**
 * Bulk insert / upsert a batch of activities. Returns the persisted
 * `(source, external_id|null, activity_type, start_time, id)` tuple per
 * input row so callers (e.g. Health Connect ingest) can attach notes or
 * other linked rows by id afterwards. A row identical to the stored one fails the
 * same `IS DISTINCT FROM` guard as `upsertActivity` and is not rewritten, but its key
 * is still returned: screentime rebuilds keep only the returned ids.
 */
export const insertActivities = async (
  user: string,
  activities: Activity[],
  { onConflict }: UpsertActivityOptions = {},
): Promise<InsertedActivityKey[]> => {
  if (activities.length === 0) return []
  const type = conflictType(onConflict)
  const title = conflictTitle(onConflict)

  // Split into external_id and non-external_id batches for different conflict targets
  const withExtIdAll = activities.filter((a) => a.external_id)
  const withoutExtIdAll = activities.filter((a) => !a.external_id)

  // Dedupe within each batch by the SQL conflict key. Postgres' ON CONFLICT
  // DO UPDATE can only touch each existing row once per command, so a batch
  // containing two rows that hit the same key (e.g. an HC sync that re-sends
  // the same ExerciseSessionRecord, or two records sharing
  // (source, activity_type, start_time)) raises 21000. Last write wins,
  // matching the upsert semantics callers already rely on.
  const withExtIdMap = new Map<string, Activity>()
  for (const a of withExtIdAll) withExtIdMap.set(`${a.source}|${a.external_id}`, a)
  const withExtId = Array.from(withExtIdMap.values())

  const withoutExtIdMap = new Map<string, Activity>()
  for (const a of withoutExtIdAll) {
    withoutExtIdMap.set(`${a.source}|${a.activity_type}|${a.start_time.getTime()}`, a)
  }
  const withoutExtId = Array.from(withoutExtIdMap.values())

  const inserted: InsertedActivityKey[] = []

  if (withExtId.length > 0) {
    const values = withExtId.map((a) => [
      a.id ?? null,
      a.source,
      a.external_id!,
      a.activity_type,
      a.start_time,
      a.end_time ?? null,
      a.title ?? null,
      a.data ?? null,
    ])
    const result = await query(
      user,
      format(
        `WITH v AS (
           SELECT v.id::uuid AS id, v.source, v.external_id, v.activity_type,
                  v.start_time::timestamptz AS start_time, v.end_time::timestamptz AS end_time,
                  v.title, v.data::jsonb AS data
           FROM (VALUES %L) AS v(id, source, external_id, activity_type, start_time, end_time, title, data)
         ), written AS (
           INSERT INTO activities (id, source, external_id, activity_type, start_time, end_time, title, data)
           SELECT COALESCE(v.id, gen_random_uuid()), v.source, v.external_id, v.activity_type,
                  v.start_time, v.end_time, v.title, v.data
           FROM v
           ON CONFLICT (source, external_id) WHERE external_id IS NOT NULL DO UPDATE SET
             activity_type = ${type},
             start_time = EXCLUDED.start_time,
             end_time = EXCLUDED.end_time,
             title = ${title},
             data = COALESCE(activities.data, '{}'::jsonb) || EXCLUDED.data
           WHERE activities.deleted_at IS NULL
             AND (activities.activity_type, activities.start_time, activities.end_time, activities.title, activities.data)
                 IS DISTINCT FROM
                 (${type}, EXCLUDED.start_time, EXCLUDED.end_time, ${title},
                  COALESCE(activities.data, '{}'::jsonb) || EXCLUDED.data)
           RETURNING id, source, external_id, activity_type, start_time
         )
         SELECT * FROM written
         UNION ALL
         SELECT a.id, a.source, a.external_id, a.activity_type, a.start_time
         FROM activities a JOIN v ON a.source = v.source AND a.external_id = v.external_id
         WHERE a.deleted_at IS NULL AND NOT EXISTS (SELECT 1 FROM written w WHERE w.id = a.id)`,
        values,
      ),
    )
    for (const row of result.rows) {
      inserted.push(mapInsertedActivityKey(row))
    }
  }

  if (withoutExtId.length > 0) {
    const values = withoutExtId.map((a) => [
      a.id ?? null,
      a.source,
      a.activity_type,
      a.start_time,
      a.end_time ?? null,
      a.title ?? null,
      a.data ?? null,
    ])
    const result = await query(
      user,
      format(
        `WITH v AS (
           SELECT v.id::uuid AS id, v.source, v.activity_type,
                  v.start_time::timestamptz AS start_time, v.end_time::timestamptz AS end_time,
                  v.title, v.data::jsonb AS data
           FROM (VALUES %L) AS v(id, source, activity_type, start_time, end_time, title, data)
         ), written AS (
           INSERT INTO activities (id, source, activity_type, start_time, end_time, title, data)
           SELECT COALESCE(v.id, gen_random_uuid()), v.source, v.activity_type,
                  v.start_time, v.end_time, v.title, v.data
           FROM v
           ON CONFLICT (source, activity_type, start_time) WHERE external_id IS NULL DO UPDATE SET
             end_time = EXCLUDED.end_time,
             title = ${title},
             data = COALESCE(activities.data, '{}'::jsonb) || EXCLUDED.data
           WHERE activities.deleted_at IS NULL
             AND (activities.end_time, activities.title, activities.data)
                 IS DISTINCT FROM
                 (EXCLUDED.end_time, ${title}, COALESCE(activities.data, '{}'::jsonb) || EXCLUDED.data)
           RETURNING id, source, external_id, activity_type, start_time
         )
         SELECT * FROM written
         UNION ALL
         SELECT a.id, a.source, a.external_id, a.activity_type, a.start_time
         FROM activities a
         JOIN v ON a.source = v.source AND a.activity_type = v.activity_type AND a.start_time = v.start_time
         WHERE a.external_id IS NULL AND a.deleted_at IS NULL
           AND NOT EXISTS (SELECT 1 FROM written w WHERE w.id = a.id)`,
        values,
      ),
    )
    for (const row of result.rows) {
      inserted.push(mapInsertedActivityKey(row))
    }
  }

  // Activities from non-mergeable sources (e.g. ical) short-circuit the check.
  await materializeSupersededOnDays(
    user,
    daysCovered(
      activities.filter(isSupersedable).map((a) => ({
        activity_type: a.activity_type,
        end_time: a.end_time && new Date(a.end_time),
        start_time: new Date(a.start_time),
      })),
    ),
  )

  return inserted
}

/** SQL: whether two rows are a Sleep as Android session and the copy another app wrote back at the same start. */
const isSessionAndCopy = (a: string, b: string): string => {
  const isSession = (row: string) => `${row}.source = 'sleep_as_android'`
  const isCopy = (row: string) => `${row}.source = 'health_connect' AND ${row}.external_id IS NULL`
  return `(${a}.start_time = ${b}.start_time AND ${a}.activity_type = 'sleep' AND ${b}.activity_type = 'sleep'
    AND ((${isSession(a)} AND ${isCopy(b)}) OR (${isCopy(a)} AND ${isSession(b)})))`
}

/** Takes the other one of a Sleep as Android session and its copy along: to the user they are one night. */
export const deleteActivity = async (user: string, id: string): Promise<boolean> => {
  if (!UUID_RE.test(id)) return false
  const result = await query(
    user,
    `WITH deleted AS (
       UPDATE activities SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL
       RETURNING source, external_id, activity_type, start_time
     ), other AS (
       UPDATE activities a SET deleted_at = NOW() FROM deleted d
        WHERE a.deleted_at IS NULL AND ${isSessionAndCopy('a', 'd')}
     )
     SELECT 1 FROM deleted`,
    [id],
  )

  return result.rows.length > 0
}

/**
 * Deletes a Sleep as Android session or copy at one of [starts] that was stored after the user deleted the
 * other one, which would bring the night back. One that was there before the deletion is left alone. Answers
 * the starts of the deleted ones.
 */
export const deleteArrivalsOfDeletedSleeps = async (user: string, starts: Date[]): Promise<Date[]> => {
  if (starts.length === 0) return []
  const { rows } = await query<{ start_time: Date }>(
    user,
    `UPDATE activities a SET deleted_at = d.deleted_at
       FROM activities d
      WHERE a.start_time = ANY($1::timestamptz[]) AND a.deleted_at IS NULL
        AND a.created_at > d.deleted_at AND ${isSessionAndCopy('a', 'd')}
      RETURNING a.start_time`,
    [starts],
  )
  return rows.map((row) => row.start_time)
}

export const softDeleteActivityByExternalId = async (
  user: string,
  source: string,
  externalId: string,
): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE activities SET deleted_at = NOW() WHERE source = $1 AND external_id = $2 AND deleted_at IS NULL`,
    [source, externalId],
  )

  return (result.rowCount ?? 0) > 0
}

/**
 * Soft-delete the live activities of `source` with these external ids, and re-materialize supersession on their
 * days, so a row of another source one of them superseded shows again. Answers how many.
 */
export const softDeleteActivitiesByExternalIds = async (
  user: string,
  source: string,
  externalIds: string[],
): Promise<number> => {
  if (externalIds.length === 0) return 0
  const result = await query<{ start_time: Date; end_time: Date | null }>(
    user,
    `UPDATE activities SET deleted_at = NOW()
      WHERE source = $1 AND external_id = ANY($2::text[]) AND deleted_at IS NULL
      RETURNING start_time, end_time`,
    [source, externalIds],
  )
  await materializeSupersededOnDays(user, daysCovered(result.rows))
  return result.rows.length
}

/**
 * Soft-delete the live calendar events with these external ids, marked so that
 * `restoreCalendarEventsBackInFeed` can tell them from events the user deleted. Answers how many.
 */
export const softDeleteCalendarEventsRemovedFromFeed = async (
  user: string,
  externalIds: string[],
): Promise<number> => {
  if (externalIds.length === 0) return 0
  const result = await query(
    user,
    `UPDATE activities
        SET deleted_at = NOW(), data = COALESCE(data, '{}'::jsonb) || '{"removed_from_feed": true}'::jsonb
      WHERE source = 'calendar' AND external_id = ANY($1::text[]) AND deleted_at IS NULL`,
    [externalIds],
  )
  return result.rowCount ?? 0
}

/**
 * Undo `softDeleteCalendarEventsRemovedFromFeed` for the events with these external ids. An event deleted any
 * other way stays deleted. Answers how many came back.
 */
export const restoreCalendarEventsBackInFeed = async (
  user: string,
  externalIds: string[],
): Promise<number> => {
  if (externalIds.length === 0) return 0
  const result = await query(
    user,
    `UPDATE activities SET deleted_at = NULL, data = data - 'removed_from_feed'
      WHERE source = 'calendar' AND external_id = ANY($1::text[])
        AND deleted_at IS NOT NULL AND data ? 'removed_from_feed'`,
    [externalIds],
  )
  return result.rowCount ?? 0
}

/**
 * Soft-delete the live sleeps of `source` whose external id starts with `externalIdPrefix`, whose start lies in
 * `[start, end]` and whose raw record of `rawRecord.record_type` carries `rawRecord.installation_hash` as
 * `data.installation_hash` (or, having none, `rawRecord.device_id` as `data.device_id`), except those in `keep`;
 * re-materializes supersession on their days and answers how many.
 */
export const softDeleteSourceSleepsInSpan = async (
  user: string,
  source: string,
  externalIdPrefix: string,
  span: { start: Date; end: Date },
  keep: string[],
  rawRecord: { record_type: string; device_id: string; installation_hash: string },
): Promise<number> => {
  const result = await query<{ start_time: Date; end_time: Date | null }>(
    user,
    `UPDATE activities SET deleted_at = NOW()
      WHERE source = $1 AND activity_type = 'sleep' AND deleted_at IS NULL
        AND starts_with(external_id, $2)
        AND start_time >= $3 AND start_time <= $4
        AND NOT (external_id = ANY($5::text[]))
        AND EXISTS (
          SELECT 1 FROM raw_records r
           WHERE r.source = $1 AND r.record_type = $6 AND r.external_id = activities.external_id
             AND (r.data->>'installation_hash' = $8
                  OR (r.data->>'installation_hash' IS NULL AND r.data->>'device_id' = $7)))
      RETURNING start_time, end_time`,
    [
      source,
      externalIdPrefix,
      span.start,
      span.end,
      keep,
      rawRecord.record_type,
      rawRecord.device_id,
      rawRecord.installation_hash,
    ],
  )
  await materializeSupersededOnDays(user, daysCovered(result.rows))
  return result.rows.length
}

/**
 * Soft-delete the live rows of `source` without an external id that start at `startTime` as one of `activityTypes`,
 * e.g. a synced sleep its source has deleted. The tombstone keeps a later upsert of the same slot from reviving it.
 */
export const softDeleteSourceActivitiesAt = async (
  user: string,
  source: string,
  startTime: Date,
  activityTypes: string[],
): Promise<number> => {
  const result = await query(
    user,
    `UPDATE activities SET deleted_at = NOW()
      WHERE source = $1 AND external_id IS NULL AND start_time = $2 AND activity_type = ANY($3::text[])
        AND deleted_at IS NULL`,
    [source, startTime, activityTypes],
  )
  return result.rowCount ?? 0
}

export interface CoveringActivityKey {
  external_id: string
  external_id_prefix: string
}

/**
 * Soft-delete the live activities of `source` that a live row of one of `covering` takes in:
 * another external id with the same prefix, and a span inside the covering row's. The tombstone
 * keeps a later upsert of the same external id from bringing the row back.
 */
export const softDeleteActivitiesCoveredBy = async (
  user: string,
  source: string,
  covering: CoveringActivityKey[],
): Promise<number> => {
  if (covering.length === 0) return 0
  const result = await query(
    user,
    `UPDATE activities a SET deleted_at = NOW()
       FROM unnest($2::text[], $3::text[]) AS k(external_id, external_id_prefix)
       JOIN activities f ON f.source = $1 AND f.external_id = k.external_id AND f.deleted_at IS NULL
      WHERE a.source = $1 AND a.deleted_at IS NULL
        AND starts_with(a.external_id, k.external_id_prefix) AND a.external_id <> k.external_id
        AND a.start_time >= f.start_time AND a.end_time <= f.end_time`,
    [source, covering.map((c) => c.external_id), covering.map((c) => c.external_id_prefix)],
  )
  return result.rowCount ?? 0
}

/**
 * Undo the retraction of an empty import (`data.sets = []` and no Health
 * Connect `metadata`, the same footprint `retractEmptyGravlImport` matches).
 * Any other tombstone — a row the user deleted, a Health Connect session —
 * stays deleted.
 */
export const restoreEmptyImportTombstone = async (
  user: string,
  source: string,
  externalId: string,
): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE activities SET deleted_at = NULL
     WHERE source = $1 AND external_id = $2 AND deleted_at IS NOT NULL
       AND data->'sets' = '[]'::jsonb AND NOT (data ? 'metadata')
     RETURNING id`,
    [source, externalId],
  )

  return result.rows.length > 0
}

/**
 * Undo the removal of a row that holds no logged set (no `data.sets`, or an
 * empty one), whatever else its data carries — the Health Connect copy of an
 * External Gravl round-trip is restored once sets are logged onto it. A row
 * that already carried sets when it was deleted was deleted by the user and
 * stays deleted.
 */
export const restoreSetlessTombstone = async (
  user: string,
  source: string,
  externalId: string,
): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE activities SET deleted_at = NULL
     WHERE source = $1 AND external_id = $2 AND deleted_at IS NOT NULL
       AND (data->'sets' IS NULL OR data->'sets' = '[]'::jsonb)
     RETURNING id`,
    [source, externalId],
  )

  return result.rows.length > 0
}

/**
 * Also clears the mark of `softDeleteCalendarEventsRemovedFromFeed`, or a later delete by the user would not stick,
 * and brings back what `deleteActivity` took along.
 */
export const restoreActivity = async (user: string, id: string): Promise<boolean> => {
  if (!UUID_RE.test(id)) return false
  const result = await query(
    user,
    `WITH restored AS (
       UPDATE activities
          SET deleted_at = NULL,
              data = CASE WHEN data ? 'removed_from_feed' THEN data - 'removed_from_feed' ELSE data END
        WHERE id = $1 AND deleted_at IS NOT NULL
        RETURNING source, external_id, activity_type, start_time
     ), other AS (
       UPDATE activities a SET deleted_at = NULL FROM restored r
        WHERE a.deleted_at IS NOT NULL AND ${isSessionAndCopy('a', 'r')}
     )
     SELECT 1 FROM restored`,
    [id],
  )

  return result.rows.length > 0
}

export const updateActivity = async (
  user: string,
  id: string,
  updates: ActivityUpdate,
): Promise<Activity | null> => {
  const fields: UpdateEntry[] = []
  if (updates.activity_type !== undefined) {
    fields.push({ column: 'activity_type', value: updates.activity_type })
  }
  if (updates.start_time !== undefined) fields.push({ column: 'start_time', value: updates.start_time })
  if (updates.end_time !== undefined) fields.push({ column: 'end_time', value: updates.end_time })
  if (updates.title !== undefined) fields.push({ column: 'title', value: updates.title })
  if (updates.data !== undefined) fields.push({ column: 'data', value: JSON.stringify(updates.data) })

  if (fields.length === 0) return getActivityById(user, id)

  const update = buildDynamicUpdate('activities', id, fields, {
    returning: activityColumns(),
  })
  if (!update) return getActivityById(user, id)

  const result = await query(user, update.sql, update.params)
  if (result.rows.length === 0) return null
  return mapActivityRow(result.rows[0])
}

/**
 * Delete a legacy Garmin activity (no `external_id`) that has the given
 * garmin_activity_id but a different activity_type. Used during re-sync to
 * prevent duplicates when the type mapping changes (e.g., meditation
 * activities previously imported as exercise). Rows keyed by `external_id`
 * are left alone: the external-id upsert overwrites `activity_type` in place,
 * and deleting them would also take the enriched Health Connect data and
 * any notes with them (#1080).
 */
export const deleteGarminActivityWithWrongType = async (
  user: string,
  garminActivityId: number,
  correctType: string,
): Promise<string | null> => {
  const result = await query(
    user,
    `DELETE FROM activities
     WHERE source = 'garmin'
       AND external_id IS NULL
       AND (data->>'garmin_activity_id')::bigint = $1
       AND activity_type != $2
       AND deleted_at IS NULL
     RETURNING id`,
    [garminActivityId, correctType],
  )
  return result.rows.length > 0 ? (result.rows[0].id as string) : null
}

const legacyMatchSql = (match: LegacyMatch, params: unknown[]): string => {
  switch (match.kind) {
    case 'garmin_activity_id':
      params.push(match.garmin_activity_id)
      return `source = 'garmin' AND (data->>'garmin_activity_id') = $${params.length}::text`
    case 'hc_client_record':
      params.push(match.data_origin, match.client_record_id)
      return `source = 'health_connect'
         AND data->'metadata'->>'dataOrigin' = $${params.length - 1}
         AND data->'metadata'->>'clientRecordId' = $${params.length}`
    case 'source_type_start':
      params.push(match.source, match.activity_type, match.start_time)
      return `source = $${params.length - 2} AND activity_type = $${params.length - 1} AND start_time = $${params.length}`
  }
}

/**
 * Claim a row written before external ids existed for the identity
 * `(source, external_id)`, so the following upsert enriches it instead of
 * creating a duplicate (#1080). Tries the matchers in order and re-sources the
 * first legacy row found (`external_id IS NULL`, not deleted, oldest first).
 * A no-op when a row for the identity already exists. Returns the adopted
 * row's id, or null when nothing was adopted.
 */
export const adoptLegacyActivity = async (
  user: string,
  identity: { source: string; external_id: string },
  matches: LegacyMatch[],
): Promise<string | null> => {
  for (const match of matches) {
    const params: unknown[] = [identity.source, identity.external_id]
    const where = legacyMatchSql(match, params)
    const result = await query(
      user,
      `UPDATE activities SET source = $1, external_id = $2
       WHERE id = (
         SELECT id FROM activities
         WHERE ${where}
           AND external_id IS NULL
           AND deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM activities existing WHERE existing.source = $1 AND existing.external_id = $2
           )
         ORDER BY created_at ASC
         LIMIT 1
       )
       RETURNING id`,
      params,
    )
    if (result.rows.length > 0) return result.rows[0].id as string
  }
  return null
}

/** Mark an activity's detail data as synced using JSONB merge (preserves existing data). */
export const markActivityDetailSynced = async (user: string, id: string): Promise<void> => {
  await query(user, `UPDATE activities SET data = data || '{"detail_synced": true}'::jsonb WHERE id = $1`, [
    id,
  ])
}

/** Merge keys into an activity's `data`, keeping the others. */
export const mergeActivityData = async (
  user: string,
  id: string,
  patch: Record<string, unknown>,
): Promise<void> => {
  await query(user, `UPDATE activities SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb WHERE id = $1`, [
    id,
    JSON.stringify(patch),
  ])
}

/**
 * Store the exercise sets read from Garmin. An earlier import's `sets` and `sets_source` go first,
 * so a re-read that finds none clears them.
 */
export const setGarminActivitySets = async (
  user: string,
  id: string,
  sets: Record<string, unknown>[],
): Promise<void> => {
  const patch =
    sets.length > 0 ? { garmin_sets_synced: true, sets, sets_source: 'garmin' } : { garmin_sets_synced: true }
  await query(
    user,
    `UPDATE activities
     SET data = (COALESCE(data, '{}'::jsonb) - 'sets' - 'sets_source' - 'garmin_sets_origin') || $2::jsonb
     WHERE id = $1`,
    [id, JSON.stringify(patch)],
  )
}

/**
 * Store the sets read from the activity's FIT file, unless the login's reader has already written
 * the row, whose result wins. The flag is left unset so that reader still visits the row.
 */
export const setGarminActivityFitSets = async (
  user: string,
  id: string,
  sets: Record<string, unknown>[],
): Promise<boolean> => {
  if (sets.length === 0) return false
  const result = await query(
    user,
    `UPDATE activities
     SET data = (COALESCE(data, '{}'::jsonb) - 'sets' - 'sets_source') || $2::jsonb
     WHERE id = $1
       AND activity_type = 'strength_training'
       AND (data->>'garmin_sets_synced') IS DISTINCT FROM 'true'`,
    [id, JSON.stringify({ garmin_sets_origin: 'fit', sets, sets_source: 'garmin' })],
  )
  return (result.rowCount ?? 0) > 0
}

export const hardDeleteActivitiesBySource = async (user: string, source: string): Promise<number> => {
  const result = await query(user, `DELETE FROM activities WHERE source = $1`, [source])
  return result.rowCount ?? 0
}

export const hardDeleteActivitiesByExternalIdPrefix = async (
  user: string,
  source: string,
  prefix: string,
): Promise<number> => {
  const result = await query(user, `DELETE FROM activities WHERE source = $1 AND external_id LIKE $2`, [
    source,
    `${prefix}%`,
  ])
  return result.rowCount ?? 0
}

export const updateActivityEndTimeByExternalId = async (
  user: string,
  externalId: string,
  endTime: Date,
): Promise<void> => {
  await query(user, `UPDATE activities SET end_time = $1 WHERE external_id = $2 AND deleted_at IS NULL`, [
    endTime,
    externalId,
  ])
}

/** Used when a user renames a programmatic tag via tag mappings. */
export const updateActivityTypeByTagKey = async (
  db: Queryable | string,
  tagKey: string,
  newActivityType: string,
): Promise<number> => {
  const result = await query(
    db,
    `UPDATE activities SET activity_type = $1 WHERE data->>'tag_key' = $2 AND deleted_at IS NULL`,
    [newActivityType, tagKey],
  )
  return result.rowCount ?? 0
}

/**
 * Rewrite `data.category_path` on screentime activities. Used when a screentime
 * category is renamed or moved (#652) so historical bars and chart breakdowns
 * stop showing the stale path. Matches by activity_type slug AND old path
 * string — slug isolates this category's activities (multiple categories can
 * share a slug via convergence; we only want the ones whose path string is
 * the old value). `external_id` carries the old path too, so it stays as the
 * historical fingerprint and is intentionally not touched here.
 */
export const updateScreentimeActivityCategoryPath = async (
  user: string,
  activityType: string,
  oldCategoryPath: string,
  newCategoryPath: string,
): Promise<number> => {
  if (oldCategoryPath === newCategoryPath) return 0
  const result = await query(
    user,
    `UPDATE activities
       SET data = jsonb_set(data, '{category_path}', to_jsonb($3::text))
     WHERE activity_type = $1
       AND data->>'category_path' = $2
       AND deleted_at IS NULL`,
    [activityType, oldCategoryPath, newCategoryPath],
  )
  return result.rowCount ?? 0
}

/**
 * Rewrite one item value of a list field (`sets[].exercise`) on every live activity of the
 * given types, matching trimmed and case-insensitively; item order and other keys are kept.
 */
export const rewriteItemValue = async (
  user: string,
  activityTypes: string[],
  listField: string,
  itemKey: string,
  source: string,
  target: string,
): Promise<number> => {
  const normalizedSource = normalizeItemValue(source)
  if (activityTypes.length === 0 || normalizedSource === undefined) return 0
  const result = await query(
    user,
    `UPDATE activities a
        SET data = jsonb_set(a.data, ARRAY[$2::text], (
          SELECT jsonb_agg(
                   CASE WHEN jsonb_typeof(item) = 'object' AND lower(btrim(item->>($3::text))) = $4
                        THEN jsonb_set(item, ARRAY[$3::text], to_jsonb($5::text))
                        ELSE item END
                   ORDER BY ord)
            FROM jsonb_array_elements(a.data->($2::text)) WITH ORDINALITY AS t(item, ord)))
      WHERE a.activity_type = ANY($1)
        AND a.deleted_at IS NULL
        AND jsonb_typeof(a.data->($2::text)) = 'array'
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(a.data->($2::text)) i
           WHERE jsonb_typeof(i) = 'object' AND lower(btrim(i->>($3::text))) = $4
             AND i->>($3::text) IS DISTINCT FROM $5
        )`,
    [activityTypes, listField, itemKey, normalizedSource, target.trim()],
  )
  return result.rowCount ?? 0
}

/** Handles both legacy activity_type_key and HC exerciseTypeName fields. */
export const migrateExerciseTypes = async (user: string): Promise<number> => {
  // Step 1: activity_type_key path (legacy)
  const r1 = await query(
    user,
    `UPDATE activities
     SET activity_type = data->>'activity_type_key',
         data = data - 'activity_type_key'
     WHERE activity_type = 'exercise'
       AND data->>'activity_type_key' IS NOT NULL
       AND data->>'activity_type_key' != 'unknown'
       AND deleted_at IS NULL`,
  )

  // Step 2: exerciseTypeName path (Health Connect)
  const r2 = await query(
    user,
    `UPDATE activities
     SET activity_type = data->>'exerciseTypeName'
     WHERE activity_type = 'exercise'
       AND data->>'exerciseTypeName' IS NOT NULL
       AND data->>'exerciseTypeName' NOT IN ('other_workout', 'unknown')
       AND deleted_at IS NULL
       AND NOT EXISTS (
         SELECT 1 FROM activities a2
         WHERE a2.source = activities.source
           AND a2.activity_type = activities.data->>'exerciseTypeName'
           AND a2.start_time = activities.start_time
           AND a2.external_id IS NULL
           AND a2.id != activities.id
       )`,
  )

  return (r1.rowCount ?? 0) + (r2.rowCount ?? 0)
}
