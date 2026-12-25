/**
 * Activity read operations. Uses pure merge logic from `./merge.ts` to collapse
 * cross-source and same-type duplicates at query time.
 */
import { exerciseTypeNames } from '@aurboda/api-spec'

import type { ActivityType } from '../../schema.ts'
import type { Activity, MergedActivity } from '../types.ts'

import { UUID_RE } from '../../utils.ts'
import { buildBucketExpr } from '../bucket-expr.ts'
import { query } from '../connection.ts'
import { effectiveData, effectiveType } from '../effective-type.ts'
import { mapActivityRow } from '../row-mappers.ts'
import { findMergedGroupForActivity, mergeOverlappingActivities } from './merge.ts'

/**
 * SELECT column list for an activities row. The `override_target_ids` is
 * built from the `activity_override_targets` join table via a correlated
 * subquery; NULL when the row has no targets and is normalised to
 * `undefined` by the row mapper.
 *
 * `alias` defaults to the unqualified table name; pass `'a'` (or any other
 * alias) when joining.
 */
export const activityColumns = (alias: string = 'activities'): string =>
  `${alias}.id, ${alias}.source, ${alias}.external_id, ${alias}.activity_type, ${alias}.start_time, ${alias}.end_time, ${alias}.title, ${alias}.data, ${alias}.deleted_at, ${alias}.superseded_by,
  (SELECT array_agg(target_id) FROM activity_override_targets WHERE override_id = ${alias}.id) AS override_target_ids`

const ACTIVITY_COLUMNS_BARE = activityColumns()
const ACTIVITY_COLUMNS_ALIAS = activityColumns('a')

/**
 * Find all non-deleted activities of the same type that belong to the same merge group
 * as the given activity. Uses transitive merge logic (via mergeOverlappingActivities +
 * findMergedGroupForActivity) to guarantee consistency with the day view.
 *
 * Queries a wide time window (activity's day +/- 12h) and runs the merge algorithm
 * to find the full transitive chain.
 */
export const getOverlappingActivities = async (user: string, activity: Activity): Promise<Activity[]> => {
  const activityTime = activity.start_time.getTime()
  const windowStart = new Date(activityTime - 12 * 60 * 60 * 1000)
  const windowEnd = new Date(activityTime + 24 * 60 * 60 * 1000)

  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE activity_type = $1
       AND deleted_at IS NULL
       AND start_time >= $2
       AND start_time <= $3
     ORDER BY start_time`,
    [activity.activity_type, windowStart, windowEnd],
  )

  const rawActivities = result.rows.map(mapActivityRow)
  const merged = mergeOverlappingActivities(rawActivities)

  return findMergedGroupForActivity(merged, rawActivities, activity.id!)
}

export const getActivityById = async (
  user: string,
  id: string,
  includeDeleted = false,
): Promise<Activity | null> => {
  if (!UUID_RE.test(id)) return null
  const deletedClause = includeDeleted ? '' : ' AND deleted_at IS NULL'
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE id = $1${deletedClause}`,
    [id],
  )

  if (result.rows.length === 0) {
    return null
  }

  return mapActivityRow(result.rows[0])
}

/** Live activities still running (no end, `data.in_progress` true), whatever their start; newest first. */
export const getRunningActivities = async (user: string, limit = 50): Promise<Activity[]> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE deleted_at IS NULL
       AND end_time IS NULL
       AND data->>'in_progress' = 'true'
     ORDER BY start_time DESC
     LIMIT $1`,
    [limit],
  )
  return result.rows.map(mapActivityRow)
}

/**
 * Fetch the `source` for each given activity id (deleted rows included).
 * Lightweight lookup used by services to validate override-target shape
 * before insert. Returns rows in arbitrary order; missing ids are simply
 * absent from the result.
 */
export const getActivitySourcesByIds = async (
  user: string,
  ids: readonly string[],
): Promise<{ id: string; source: string }[]> => {
  if (ids.length === 0) return []
  const result = await query<{ id: string; source: string }>(
    user,
    `SELECT id, source FROM activities WHERE id = ANY($1)`,
    [ids],
  )
  return result.rows
}

/**
 * Find the active aurboda override row that targets the given synced
 * activity, if any. Used by updateActivity to update an existing override in
 * place instead of creating duplicates.
 */
export const getOverrideForActivity = async (user: string, targetId: string): Promise<Activity | null> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE id = (SELECT override_id FROM activity_override_targets WHERE target_id = $1 LIMIT 1)
       AND deleted_at IS NULL
     LIMIT 1`,
    [targetId],
  )
  if (result.rows.length === 0) return null
  return mapActivityRow(result.rows[0])
}

export const getBucketStarts = async (
  user: string,
  ids: string[],
  bucketSize: string,
  tz = 'UTC',
): Promise<Map<string, Date>> => {
  if (ids.length === 0) return new Map()
  const bucket = buildBucketExpr(bucketSize, 'start_time', 1, tz)
  const result = await query<{ bucket_start: Date; id: string }>(
    user,
    `SELECT id, ${bucket.expr} AS bucket_start FROM activities WHERE id = ANY($${bucket.params.length + 1})`,
    [...bucket.params, ids],
  )
  return new Map(result.rows.map((row) => [row.id, row.bucket_start]))
}

export type DataFilter = { field: string; value: string | null }

/** `AND …` clauses matching `data` JSONB fields, pushing values onto `params`. Invalid field names are skipped. */
const dataFilterClauses = (dataFilters: DataFilter[] | undefined, params: unknown[]): string => {
  let clauses = ''
  for (const filter of dataFilters ?? []) {
    if (!/^[a-z][a-z0-9_]*$/.test(filter.field)) continue
    if (filter.value === null) {
      clauses += `\n       AND (data->>'${filter.field}' IS NULL OR data->>'${filter.field}' = '')`
    } else {
      params.push(filter.value)
      clauses += `\n       AND data->>'${filter.field}' = $${params.length}`
    }
  }
  return clauses
}

/** A row retyped by a live override is returned under the override's type only. */
export const getActivities = async (
  user: string,
  activityType: ActivityType | ActivityType[],
  start: Date,
  end: Date,
  dataFilters?: DataFilter[],
  deductionRuleId?: string,
  categoryMap?: Map<string, string>,
  routeId?: string,
  category?: string,
): Promise<MergedActivity[]> => {
  const types = Array.isArray(activityType) ? activityType : [activityType]
  const params: unknown[] = [types, start, end]

  let filterClauses = dataFilterClauses(dataFilters, params)

  if (deductionRuleId) {
    params.push(deductionRuleId)
    const n = params.length
    filterClauses += `\n       AND (data->>'rule_id' = $${n} OR data->>'_enriched_by' = $${n} OR data->>'_retyped_by' = $${n} OR data->>'_titled_by' = $${n})`
  }

  if (routeId) {
    params.push(routeId)
    filterClauses += `\n       AND id IN (SELECT activity_id FROM activity_routes WHERE route_id = $${params.length})`
  }

  if (category) {
    params.push(category)
    // On the effective data, so a synced row resolves to its override's categories and both rows
    // stay in the merge.
    filterClauses += `\n       AND ${effectiveData('activities')}->'run_categories' @> jsonb_build_array(jsonb_build_object('category', $${params.length}::text))`
  }

  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE activity_type = ANY($1) AND start_time >= $2 AND start_time <= $3
       AND deleted_at IS NULL
       AND ${effectiveType('activities')} = ANY($1)${filterClauses}
     ORDER BY start_time`,
    params,
  )

  const activities = result.rows.map(mapActivityRow)

  return mergeOverlappingActivities(activities, categoryMap)
}

/**
 * The closest non-deleted activity of `activityType` starting strictly before (`'previous'`) or
 * after (`'next'`) `time`, skipping `excludeIds`, optionally matching `dataFilters`.
 */
export const findAdjacentActivity = async (
  user: string,
  activityType: string,
  direction: 'previous' | 'next',
  time: Date,
  excludeIds: string[],
  dataFilters?: DataFilter[],
): Promise<Activity | null> => {
  const params: unknown[] = [activityType, time, excludeIds]
  const filterClauses = dataFilterClauses(dataFilters, params)
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE activity_type = $1 AND start_time ${direction === 'next' ? '>' : '<'} $2
       AND id <> ALL($3::uuid[]) AND deleted_at IS NULL${filterClauses}
     ORDER BY start_time ${direction === 'next' ? 'ASC' : 'DESC'}
     LIMIT 1`,
    params,
  )
  return result.rows.length > 0 ? mapActivityRow(result.rows[0]) : null
}

export interface ActivityFieldValueRow {
  value: string
  count: number
  last_used: Date
}

/**
 * Values a data field has taken. An item path (`sets.exercise`) reads the key off each object item
 * of the list field, comparing trimmed and case-insensitively, spelled as most recently used;
 * `count` is then the number of activities using the value.
 */
export const getActivityFieldValues = async (
  user: string,
  activityTypes: string[],
  field: string,
  limit = 200,
): Promise<ActivityFieldValueRow[]> => {
  const dot = field.indexOf('.')
  const result =
    dot === -1
      ? await query(
          user,
          `SELECT btrim(data->>$2) AS value, COUNT(*)::int AS count, MAX(start_time) AS last_used
     FROM activities
     WHERE activity_type = ANY($1) AND deleted_at IS NULL AND btrim(data->>$2) <> ''
     GROUP BY 1
     ORDER BY last_used DESC, value
     LIMIT $3`,
          [activityTypes, field, limit],
        )
      : await query(
          user,
          `SELECT (array_agg(btrim(item->>$3) ORDER BY a.start_time DESC))[1] AS value,
            COUNT(DISTINCT a.id)::int AS count, MAX(a.start_time) AS last_used
     FROM activities a,
          jsonb_array_elements(CASE WHEN jsonb_typeof(a.data->$2) = 'array' THEN a.data->$2 ELSE '[]'::jsonb END) item
     WHERE a.activity_type = ANY($1) AND a.deleted_at IS NULL AND jsonb_typeof(item) = 'object'
       AND btrim(COALESCE(item->>$3, '')) <> ''
     GROUP BY lower(btrim(item->>$3))
     ORDER BY last_used DESC, value
     LIMIT $4`,
          [activityTypes, field.slice(0, dot), field.slice(dot + 1), limit],
        )
  return result.rows.map((row) => ({
    count: row.count,
    last_used: new Date(row.last_used),
    value: row.value,
  }))
}

/**
 * Get sleep sessions that overlap with a date range.
 * Uses date overlap logic so overnight sleep (starting 11pm, ending 7am)
 * appears on the wake-up day rather than the start day.
 */
export const getSleepSessions = async (user: string, start: Date, end: Date): Promise<MergedActivity[]> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE activity_type = 'sleep'
       AND start_time < $2
       AND (end_time >= $1 OR end_time IS NULL)
       AND deleted_at IS NULL
     ORDER BY start_time`,
    [start, end],
  )

  const activities = result.rows.map(mapActivityRow)

  return mergeOverlappingActivities(activities)
}

/** Look up a non-deleted activity by its provider identity, e.g. `('gravl', 'gravl-workout-<uuid>')`. */
export const findActivityByExternalId = async (
  user: string,
  source: string,
  externalId: string,
): Promise<Activity | null> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_ALIAS}
     FROM activities a
     WHERE a.source = $1 AND a.external_id = $2 AND a.deleted_at IS NULL
     LIMIT 1`,
    [source, externalId],
  )
  return result.rows.length > 0 ? mapActivityRow(result.rows[0]) : null
}

export const getLiveCalendarEvents = async (
  user: string,
  calendarName: string,
): Promise<{ external_id: string; start_time: Date; end_time: Date | null }[]> => {
  const result = await query<{ external_id: string; start_time: Date; end_time: Date | null }>(
    user,
    `SELECT external_id, start_time, end_time FROM activities
      WHERE source = 'calendar' AND deleted_at IS NULL AND external_id IS NOT NULL
        AND data->>'calendar_name' = $1`,
    [calendarName],
  )
  return result.rows
}

/**
 * Callers use it to tell "we deliberately removed this" from "we have never seen
 * this" — `findActivityByExternalId` returns null for both.
 */
export const findDeletedActivityByExternalId = async (
  user: string,
  source: string,
  externalId: string,
): Promise<Activity | null> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_ALIAS}
     FROM activities a
     WHERE a.source = $1 AND a.external_id = $2 AND a.deleted_at IS NOT NULL
     LIMIT 1`,
    [source, externalId],
  )
  return result.rows.length > 0 ? mapActivityRow(result.rows[0]) : null
}

export interface ActivityRowState {
  id: string
  /** Deleted here: an import must not bring it back. */
  deleted: boolean
  start_time: Date
  end_time: Date | null
}

/** Each stored row of the source by external id, live or deleted here; an id never stored is absent. */
export const findActivityRowsByExternalIds = async (
  user: string,
  source: string,
  externalIds: string[],
): Promise<Map<string, ActivityRowState>> => {
  if (externalIds.length === 0) return new Map()
  const result = await query(
    user,
    `SELECT external_id, id, deleted_at IS NOT NULL AS deleted, start_time, end_time
       FROM activities
      WHERE source = $1 AND external_id = ANY($2::text[])`,
    [source, externalIds],
  )
  return new Map(
    result.rows.map((row) => [
      row.external_id as string,
      {
        deleted: row.deleted as boolean,
        end_time: (row.end_time as Date | null) ?? null,
        id: row.id as string,
        start_time: row.start_time as Date,
      },
    ]),
  )
}

/** Whether each external id is stored, and whether it was deleted here; an id never stored is absent. */
export const findActivityStatesByExternalIds = async (
  user: string,
  source: string,
  externalIds: string[],
): Promise<Map<string, 'live' | 'deleted'>> =>
  new Map(
    [...(await findActivityRowsByExternalIds(user, source, externalIds))].map(([externalId, row]) => [
      externalId,
      row.deleted ? 'deleted' : 'live',
    ]),
  )

export interface ActivityTrackState {
  activity_id: string
  deleted: boolean
  start_time: Date
  end_time: Date | null
  /** Of its best track (any source): full resolution, a simplified outline only, or no track. */
  track: 'full' | 'approximate' | 'none'
  /**
   * Whether its detail (the samples of its file or streams) was read: marked `detail_synced`, or, for a row
   * stored before that mark, its source has time series inside its window.
   */
  detail: boolean
  /** Marked `route_checked`: its file was read and makes no route, so it cannot replace a coarse one. */
  route_checked: boolean
}

/**
 * Each stored external id's row, whether it was deleted here, how good its track is and whether its detail was
 * read; an id never stored is absent.
 */
export const findActivityTrackStatesByExternalIds = async (
  user: string,
  source: string,
  externalIds: string[],
): Promise<Map<string, ActivityTrackState>> => {
  if (externalIds.length === 0) return new Map()
  const result = await query(
    user,
    `SELECT a.external_id, a.id, a.deleted_at IS NOT NULL AS deleted, a.start_time, a.end_time, t.full,
            COALESCE(a.data @> '{"detail_synced": true}'::jsonb, false) OR EXISTS (
              SELECT 1 FROM time_series s
               WHERE s.source = a.source
                 AND s.time BETWEEN a.start_time AND COALESCE(a.end_time, a.start_time)
            ) AS detail,
            COALESCE(a.data @> '{"route_checked": true}'::jsonb, false) AS route_checked
       FROM activities a
       LEFT JOIN LATERAL (
         SELECT bool_or(full_resolution) AS full FROM activity_tracks WHERE activity_id = a.id
       ) t ON true
      WHERE a.source = $1 AND a.external_id = ANY($2::text[])`,
    [source, externalIds],
  )
  return new Map(
    result.rows.map((row) => [
      row.external_id as string,
      {
        activity_id: row.id as string,
        deleted: row.deleted as boolean,
        detail: row.detail === true,
        end_time: (row.end_time as Date | null) ?? null,
        route_checked: row.route_checked === true,
        start_time: row.start_time as Date,
        track: row.full === null ? 'none' : row.full ? 'full' : 'approximate',
      },
    ]),
  )
}

/** The live activity of the source whose start is closest to `time`, within `toleranceMs` either way. */
export const findLiveActivityNear = async (
  user: string,
  source: string,
  time: Date,
  toleranceMs: number,
): Promise<Activity | null> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE source = $1 AND deleted_at IS NULL AND start_time BETWEEN $2 AND $3
     ORDER BY ABS(EXTRACT(EPOCH FROM (start_time - $4::timestamptz))), id
     LIMIT 1`,
    [source, new Date(time.getTime() - toleranceMs), new Date(time.getTime() + toleranceMs), time],
  )
  return result.rows.length > 0 ? mapActivityRow(result.rows[0]) : null
}

/** The live activities of the source starting within `toleranceMs` of `time` either way, the closest start first. */
export const findLiveActivitiesNear = async (
  user: string,
  source: string,
  time: Date,
  toleranceMs: number,
): Promise<Activity[]> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE source = $1 AND deleted_at IS NULL AND start_time BETWEEN $2 AND $3
     ORDER BY ABS(EXTRACT(EPOCH FROM (start_time - $4::timestamptz))), id`,
    [source, new Date(time.getTime() - toleranceMs), new Date(time.getTime() + toleranceMs), time],
  )
  return result.rows.map(mapActivityRow)
}

const GENERIC_EXERCISE_TYPES = ['other_workout', 'exercise']

export interface EquivalentActivityScope {
  /** Only activities of this source. */
  source?: string
  /** Not the activities whose external id starts with this. */
  not_external_id_prefix?: string
}
const EXERCISE_TYPES = ['exercise', ...exerciseTypeNames]

/**
 * A live activity of any source that is the same session as the given one: its start and its end are each within
 * `toleranceMs`, and its type is the same, or one of the two is a generic workout and the other a workout too
 * (so a sleep only matches a sleep). The closest wins. `scope` narrows it to one source, or past one kind of id.
 */
export const findEquivalentActivity = async (
  user: string,
  activity: { activity_type: string; start_time: Date; end_time: Date },
  toleranceMs = 60_000,
  scope: EquivalentActivityScope = {},
): Promise<{ id: string; source: string; start_time: Date } | null> => {
  const { activity_type: type, end_time: end, start_time: start } = activity
  const result = await query<{ id: string; source: string; start_time: Date }>(
    user,
    `SELECT id, source, start_time FROM activities
      WHERE deleted_at IS NULL
        AND ($7::text IS NULL OR source = $7)
        AND ($8::text IS NULL OR NOT starts_with(COALESCE(external_id, ''), $8))
        AND start_time BETWEEN $1::timestamptz - $3::float8 * interval '1 millisecond'
                           AND $1::timestamptz + $3::float8 * interval '1 millisecond'
        AND end_time BETWEEN $2::timestamptz - $3::float8 * interval '1 millisecond'
                         AND $2::timestamptz + $3::float8 * interval '1 millisecond'
        AND (activity_type = $4
             OR ((activity_type = ANY($5::text[]) OR $4 = ANY($5::text[]))
                 AND activity_type = ANY($6::text[]) AND $4 = ANY($6::text[])))
      ORDER BY abs(extract(epoch FROM start_time - $1::timestamptz))
             + abs(extract(epoch FROM end_time - $2::timestamptz)), id
      LIMIT 1`,
    [
      start,
      end,
      toleranceMs,
      type,
      GENERIC_EXERCISE_TYPES,
      EXERCISE_TYPES,
      scope.source ?? null,
      scope.not_external_id_prefix ?? null,
    ],
  )
  return result.rows[0] ?? null
}

export interface EquivalentCandidate {
  key: string
  kind: 'workout' | 'sleep'
  activity_type: string
  start_time: Date
  end_time: Date
}

/**
 * The keys of the candidates that a live activity of `source`, whose external id does not start with
 * `notExternalIdPrefix`, already is: for a workout, one `findEquivalentActivity` finds within `toleranceMs`; for a
 * sleep, a sleep overlapping it by more than half of the shorter of the two. One query for all of them.
 */
export const findEquivalentsInSource = async (
  user: string,
  source: string,
  notExternalIdPrefix: string,
  candidates: EquivalentCandidate[],
  toleranceMs = 60_000,
): Promise<Set<string>> => {
  if (candidates.length === 0) return new Set()
  const result = await query<{ key: string }>(
    user,
    `SELECT c.key
       FROM unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[])
            AS c(key, kind, activity_type, start_time, end_time)
      WHERE (c.kind = 'workout' AND EXISTS (
              SELECT 1 FROM activities a
               WHERE a.deleted_at IS NULL AND a.source = $6
                 AND NOT starts_with(COALESCE(a.external_id, ''), $7)
                 AND a.start_time BETWEEN c.start_time - $8::float8 * interval '1 millisecond'
                                      AND c.start_time + $8::float8 * interval '1 millisecond'
                 AND a.end_time BETWEEN c.end_time - $8::float8 * interval '1 millisecond'
                                    AND c.end_time + $8::float8 * interval '1 millisecond'
                 AND (a.activity_type = c.activity_type
                      OR ((a.activity_type = ANY($9::text[]) OR c.activity_type = ANY($9::text[]))
                          AND a.activity_type = ANY($10::text[]) AND c.activity_type = ANY($10::text[])))))
         OR (c.kind = 'sleep' AND EXISTS (
              SELECT 1 FROM activities a
               WHERE a.deleted_at IS NULL AND a.source = $6 AND a.activity_type = 'sleep'
                 AND NOT starts_with(COALESCE(a.external_id, ''), $7)
                 AND a.start_time < c.end_time AND a.end_time > c.start_time
                 AND 2 * EXTRACT(EPOCH FROM LEAST(a.end_time, c.end_time) - GREATEST(a.start_time, c.start_time))
                     > LEAST(EXTRACT(EPOCH FROM a.end_time - a.start_time),
                             EXTRACT(EPOCH FROM c.end_time - c.start_time))))`,
    [
      candidates.map((c) => c.key),
      candidates.map((c) => c.kind),
      candidates.map((c) => c.activity_type),
      candidates.map((c) => c.start_time),
      candidates.map((c) => c.end_time),
      source,
      notExternalIdPrefix,
      toleranceMs,
      GENERIC_EXERCISE_TYPES,
      EXERCISE_TYPES,
    ],
  )
  return new Set(result.rows.map((row) => row.key))
}

/** The non-deleted activity carrying this Garmin activity id, merged rows included; the newest wins. */
export const findActivityByGarminActivityId = async (
  user: string,
  garminActivityId: number,
): Promise<Activity | null> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_ALIAS}
     FROM activities a
     WHERE a.data->>'garmin_activity_id' = $1 AND a.deleted_at IS NULL
     ORDER BY a.start_time DESC
     LIMIT 1`,
    [String(garminActivityId)],
  )
  return result.rows.length > 0 ? mapActivityRow(result.rows[0]) : null
}

/**
 * Get activities that have a garmin_activity_id but haven't had their
 * per-second detail data synced yet. Includes merged activities (source may be
 * 'health_connect' or 'aurboda' after merging).
 */
export const getActivitiesNeedingDetail = async (
  user: string,
  { forceAll = false, limit = 10 }: { forceAll?: boolean; limit?: number } = {},
): Promise<Activity[]> => {
  const detailFilter = forceAll ? '' : "AND (a.data->>'detail_synced') IS DISTINCT FROM 'true'"
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_ALIAS}
     FROM activities a
     JOIN activity_type_definitions atd ON a.activity_type = atd.name
     WHERE atd.display_category IN ('exercise', 'meditation')
       AND a.data->>'garmin_activity_id' IS NOT NULL
       ${detailFilter}
       AND a.deleted_at IS NULL
     ORDER BY a.start_time DESC
     LIMIT $1`,
    [limit],
  )

  return result.rows.map(mapActivityRow)
}

/** Garmin strength activities whose exercise sets have not been read yet, newest first. */
export const getGarminActivitiesNeedingSets = async (
  user: string,
  { forceAll = false, limit = 10 }: { forceAll?: boolean; limit?: number } = {},
): Promise<Activity[]> => {
  const setsFilter = forceAll ? '' : "AND (a.data->>'garmin_sets_synced') IS DISTINCT FROM 'true'"
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_ALIAS}
     FROM activities a
     WHERE a.source = 'garmin'
       AND a.activity_type = 'strength_training'
       AND a.data->>'garmin_activity_id' IS NOT NULL
       ${setsFilter}
       AND a.deleted_at IS NULL
     ORDER BY a.start_time DESC
     LIMIT $1`,
    [limit],
  )

  return result.rows.map(mapActivityRow)
}

/** Find nearby same-type activities for merge suggestions. */
export const getNearbyActivities = async (
  user: string,
  activityId: string,
  activityType: string,
  startTime: Date,
  endTime: Date | undefined,
  hoursWindow: number,
): Promise<Activity[]> => {
  const windowMs = hoursWindow * 60 * 60 * 1000
  const windowStart = new Date(startTime.getTime() - windowMs)
  const windowEnd = new Date((endTime ?? startTime).getTime() + windowMs)

  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE activity_type = $1
       AND id != $2
       AND deleted_at IS NULL
       AND start_time >= $3
       AND start_time <= $4
     ORDER BY start_time`,
    [activityType, activityId, windowStart, windowEnd],
  )

  return result.rows.map(mapActivityRow)
}

/**
 * Used to preemptively detect unique constraint violations before changing an
 * activity's type.
 */
export const checkActivityConflict = async (
  user: string,
  source: string,
  activityType: string,
  startTime: Date,
  excludeId: string,
): Promise<boolean> => {
  const result = await query(
    user,
    `SELECT 1 FROM activities
     WHERE source = $1 AND activity_type = $2 AND start_time = $3
       AND id != $4 AND deleted_at IS NULL
     LIMIT 1`,
    [source, activityType, startTime, excludeId],
  )
  return result.rows.length > 0
}

/** Get activities by display category (e.g., 'exercise' gets all exercise types). */
export const getActivitiesByCategory = async (
  user: string,
  displayCategory: string,
  start: Date,
  end: Date,
  categoryMap?: Map<string, string>,
): Promise<MergedActivity[]> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_ALIAS}
     FROM activities a
     JOIN activity_type_definitions atd ON a.activity_type = atd.name
     WHERE atd.display_category = $1 AND a.start_time >= $2 AND a.start_time <= $3
       AND a.deleted_at IS NULL
     ORDER BY a.start_time`,
    [displayCategory, start, end],
  )
  const activities = result.rows.map(mapActivityRow)
  return mergeOverlappingActivities(activities, categoryMap)
}

/** Start of the earliest non-deleted activity of any of `activityTypes`. */
export const getEarliestActivityStart = async (
  user: string,
  activityTypes: string[],
): Promise<Date | undefined> => {
  if (activityTypes.length === 0) return undefined
  const result = await query<{ earliest: Date | null }>(
    user,
    `SELECT MIN(start_time) AS earliest FROM activities WHERE activity_type = ANY($1) AND deleted_at IS NULL`,
    [activityTypes],
  )
  return result.rows[0]?.earliest ?? undefined
}

/**
 * Whole calendar days in `tz` from the start of the latest live activity of `activityType` that starts on or before
 * calendar day `day` (YYYY-MM-DD) to that day: 0 when it starts that day, undefined when there is none.
 */
export const getDaysSinceActivity = async (
  user: string,
  activityType: string,
  day: string,
  tz: string,
): Promise<number | undefined> => {
  const result = await query<{ days: number | null }>(
    user,
    `SELECT ($2::date - (MAX(start_time) AT TIME ZONE $3::text)::date) AS days
       FROM activities
      WHERE activity_type = $1
        AND deleted_at IS NULL
        AND superseded_by IS NULL
        AND start_time < (($2::date + 1)::timestamp AT TIME ZONE $3::text)`,
    [activityType, day, tz],
  )
  const days = result.rows[0]?.days
  return days === null || days === undefined ? undefined : Number(days)
}

/**
 * Unlike getActivityTypeNames (which reads from definitions), this reads actual data.
 * A recursive loose index scan over `idx_activities_not_deleted`: one index probe per
 * distinct type instead of the full scan a plain `SELECT DISTINCT` needs.
 */
export const getAllActivityTypeNames = async (user: string): Promise<string[]> => {
  const result = await query(
    user,
    `WITH RECURSIVE t(activity_type) AS (
       (SELECT activity_type FROM activities WHERE deleted_at IS NULL ORDER BY activity_type LIMIT 1)
       UNION ALL
       SELECT (SELECT a.activity_type FROM activities a
                WHERE a.deleted_at IS NULL AND a.activity_type > t.activity_type
                ORDER BY a.activity_type LIMIT 1)
       FROM t WHERE t.activity_type IS NOT NULL
     )
     SELECT activity_type FROM t WHERE activity_type IS NOT NULL`,
  )
  return result.rows.map((r) => r.activity_type as string)
}

/** Used to get "tag-like" activities (everything except sleep/exercise). */
export const getActivitiesExcludingCategories = async (
  user: string,
  excludeCategories: string[],
  start: Date,
  end: Date,
): Promise<Activity[]> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_ALIAS}
     FROM activities a
     LEFT JOIN activity_type_definitions atd ON a.activity_type = atd.name
     WHERE a.deleted_at IS NULL
       AND a.start_time >= $1 AND a.start_time <= $2
       AND (atd.display_category IS NULL OR atd.display_category != ALL($3))
     ORDER BY a.start_time`,
    [start, end, excludeCategories],
  )
  return result.rows.map(mapActivityRow)
}

/**
 * Get all non-sleep activities for a time range, with overlapping same-type activities merged.
 * Used by the daily summary to build a unified activity timeline.
 *
 * Activity types flagged `show_on_timeline = false` (music scrobbles, screentime,
 * location visits) are excluded — they're high-volume, low-signal-per-row and
 * have their own dedicated tracks/summaries.
 */
export const getNonSleepActivitiesMerged = async (
  user: string,
  start: Date,
  end: Date,
  categoryMap?: Map<string, string>,
): Promise<MergedActivity[]> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_ALIAS}
     FROM activities a
     LEFT JOIN activity_type_definitions atd ON a.activity_type = atd.name
     WHERE a.deleted_at IS NULL
       AND a.start_time >= $1 AND a.start_time <= $2
       AND (atd.display_category IS NULL OR atd.display_category != 'sleep_rest')
       AND COALESCE(atd.show_on_timeline, TRUE) = TRUE
     ORDER BY a.start_time`,
    [start, end],
  )
  const activities = result.rows.map(mapActivityRow)
  return mergeOverlappingActivities(activities, categoryMap)
}

/** Get screentime activities for a date range, unmerged (each span is a separate record). */
export const getScreentimeActivities = async (user: string, start: Date, end: Date): Promise<Activity[]> => {
  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE activity_type = 'screentime'
       AND deleted_at IS NULL
       AND start_time >= $1 AND start_time <= $2
     ORDER BY start_time`,
    [start, end],
  )
  return result.rows.map(mapActivityRow)
}

/** Fetch a small category map (name -> display_category) for cross-source merge eligibility. */
export const fetchCategoryMap = async (user: string): Promise<Map<string, string>> => {
  const result = await query(user, `SELECT name, display_category FROM activity_type_definitions`)
  return new Map(result.rows.map((r) => [r.name as string, r.display_category as string]))
}

/**
 * Every activity starting in a date range, all types, as the activity pages show them: synced rows
 * an override replaced, cross-source duplicates and generic exercises are folded into the activity
 * that won the merge, so a retyped row counts under its new type only.
 */
export const getEffectiveActivitiesInRange = async (
  user: string,
  start: Date,
  end: Date,
): Promise<MergedActivity[]> => {
  const [result, categoryMap] = await Promise.all([
    query(
      user,
      `SELECT ${ACTIVITY_COLUMNS_BARE}
       FROM activities WHERE deleted_at IS NULL AND start_time >= $1 AND start_time <= $2
       ORDER BY start_time`,
      [start, end],
    ),
    fetchCategoryMap(user),
  ])
  return mergeOverlappingActivities(result.rows.map(mapActivityRow), categoryMap)
}

/** Find a mergeable activity of the same type near a given time.
 *  When matchData is provided, only matches activities whose data contains all the same key-value pairs. */
export const findMergeableActivity = async (
  user: string,
  activityType: string,
  startTime: Date,
  mergeSpanSeconds: number,
  source?: string,
  matchData?: Record<string, unknown>,
): Promise<Activity | null> => {
  const windowStart = new Date(startTime.getTime() - mergeSpanSeconds * 1000)
  const params: unknown[] = [activityType, windowStart, startTime]
  let nextParam = 4

  const clauses: string[] = []
  if (source) {
    clauses.push(`AND source = $${nextParam++}`)
    params.push(source)
  }
  if (matchData && Object.keys(matchData).length > 0) {
    clauses.push(`AND data @> $${nextParam++}::jsonb`)
    params.push(JSON.stringify(matchData))
  }

  const result = await query(
    user,
    `SELECT ${ACTIVITY_COLUMNS_BARE}
     FROM activities
     WHERE activity_type = $1
       AND deleted_at IS NULL
       AND (
         (end_time IS NOT NULL AND end_time >= $2 AND end_time <= $3)
         OR (end_time IS NULL AND start_time >= $2 AND start_time <= $3)
       )${clauses.join(' ')}
     ORDER BY COALESCE(end_time, start_time) DESC
     LIMIT 1`,
    params,
  )
  if (result.rows.length === 0) return null
  return mapActivityRow(result.rows[0])
}
