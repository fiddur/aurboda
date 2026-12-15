import type { ActivityCondition, ActivityFeatureCondition, ActivityFeatures } from '@aurboda/api-spec'

import type {
  CategorisableActivity,
  DeductionEngineDeps,
  EnrichOptions,
  EvaluationWindow,
  MatchedActivity,
  RetypeChange,
  TimeRange,
} from './deduction-engine.ts'
import type { ActivityNotifier } from './deduction-queue.ts'

import { findActivitiesByFeature, getActivityFeatures } from '../db/activity-features.ts'
import { query } from '../db/connection.ts'
import {
  deleteStaleRuleActivities,
  expandActivityTypes,
  getActivityById,
  getActivityTypeDefinition,
  getMediaPlays,
  getOverrideForActivity,
  insertDeductionRuleRun,
  listLivePersonIds,
  upsertActivity,
} from '../db/index.ts'
import { activityGroupRowsSql } from '../db/people.ts'
import { auditWarn } from './audit-log.ts'
import { computeEnrichPatch } from './deduction-engine.ts'
import { activityTypeTitleNames, ruleTitleChange } from './deduction-title.ts'
import { getPlaceVisits } from './locations.ts'
import { updateActivity } from './mutations.ts'
import { categoryPathMatchSql } from './screentime-sql.ts'
import { markWorkoutHoursDirty } from './training-load/dirty.ts'

const DEFAULT_SPAN_MS = 60 * 60 * 1000

/** Overlap of an activity with [start, end]; one without an end lasts DEFAULT_SPAN_MS. */
const overlapsSql = (startParam: string, endParam: string, alias = ''): string => {
  const column = (name: string) => (alias ? `${alias}.${name}` : name)
  return `${column('start_time')} < ${endParam}
       AND COALESCE(${column('end_time')}, ${column('start_time')} + interval '${DEFAULT_SPAN_MS} milliseconds') > ${startParam}`
}

const getActivities = async (
  user: string,
  activityType: string,
  window: EvaluationWindow,
): Promise<TimeRange[]> => {
  const types = await expandActivityTypes(user, [activityType])
  const result = await query(
    user,
    `SELECT start_time, end_time FROM activities
     WHERE activity_type = ANY($1)
       AND deleted_at IS NULL
       AND ${overlapsSql('$2', '$3')}
     ORDER BY start_time`,
    [types, window.start, window.end],
  )
  return result.rows.map((r) => ({
    end: (r.end_time as Date) ?? new Date((r.start_time as Date).getTime() + DEFAULT_SPAN_MS),
    start: r.start_time as Date,
  }))
}

const getScreentime = async (
  user: string,
  category: string[],
  window: EvaluationWindow,
): Promise<TimeRange[]> => {
  // Read from the screentime activities populated by the sync/backfill
  // pipeline. Category hierarchy is matched via path-prefix on the joined
  // string: `category=['Work']` matches activities whose category_path is
  // 'Work' or begins with 'Work > '. This is safer than the old
  // productivity.resolved_category @> array-containment check, which could
  // accidentally match records where the category appeared mid-path.
  const categoryPath = category.join(' > ')
  const result = await query(
    user,
    `SELECT start_time, end_time FROM activities
     WHERE deleted_at IS NULL
       AND superseded_by IS NULL
       AND end_time IS NOT NULL
       AND start_time < $3
       AND end_time > $2
       AND ${categoryPathMatchSql(1)}
     ORDER BY start_time`,
    [categoryPath, window.start, window.end],
  )
  return result.rows.map((r) => ({
    end: r.end_time as Date,
    start: r.start_time as Date,
  }))
}

const getActivitiesWithData = async (
  user: string,
  activityType: string,
  field: string,
  operator: string,
  value: string | number | boolean | undefined,
  window: EvaluationWindow,
): Promise<TimeRange[]> => {
  // Sanitize field name to prevent injection (only allow snake_case identifiers)
  if (!/^[a-z][a-z0-9_]*$/.test(field)) return []

  const types = await expandActivityTypes(user, [activityType])
  let whereClause: string
  const params: unknown[] = [types, window.start, window.end]

  switch (operator) {
    case 'eq':
      whereClause = `AND data->>'${field}' = $4`
      params.push(String(value))
      break
    case 'neq':
      whereClause = `AND (data->>'${field}' IS NULL OR data->>'${field}' != $4)`
      params.push(String(value))
      break
    case 'exists':
      whereClause = `AND data ? '${field}'`
      break
    case 'not_exists':
      whereClause = `AND (data IS NULL OR NOT data ? '${field}')`
      break
    default:
      return []
  }

  const result = await query(
    user,
    `SELECT start_time, end_time FROM activities
     WHERE activity_type = ANY($1)
       AND deleted_at IS NULL
       AND ${overlapsSql('$2', '$3')}
       ${whereClause}
     ORDER BY start_time`,
    params,
  )
  return result.rows.map((r) => ({
    end: (r.end_time as Date) ?? new Date((r.start_time as Date).getTime() + DEFAULT_SPAN_MS),
    start: r.start_time as Date,
  }))
}

const escapeLike = (s: string) => s.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')

/**
 * Activities matching an `activity` condition (type incl. descendants, data filters, title).
 * With `retypeTo`, only rows a retype may change: not already of that type, not produced by
 * a rule, and not superseded or overridden — so an overridden synced row is reached through
 * its override, which is itself a candidate.
 */
const findActivities = async (
  user: string,
  condition: ActivityCondition,
  window: EvaluationWindow,
  retypeTo?: string,
): Promise<MatchedActivity[]> => {
  const types = await expandActivityTypes(user, [condition.activity_type])
  const params: unknown[] = [types, window.start, window.end]
  const whereClauses: string[] = []

  for (const filter of condition.data_filters ?? []) {
    if (!/^[a-z][a-z0-9_]*$/.test(filter.field)) return []

    switch (filter.operator) {
      case 'eq':
        whereClauses.push(`AND data->>'${filter.field}' = $${params.length + 1}`)
        params.push(String(filter.value))
        break
      case 'neq':
        whereClauses.push(
          `AND (data->>'${filter.field}' IS NULL OR data->>'${filter.field}' != $${params.length + 1})`,
        )
        params.push(String(filter.value))
        break
      case 'exists':
        whereClauses.push(`AND data ? '${filter.field}'`)
        break
      case 'not_exists':
        whereClauses.push(`AND (data IS NULL OR NOT data ? '${filter.field}')`)
        break
    }
  }

  const title = condition.title?.trim().toLowerCase()
  if (title) {
    if (condition.match_mode === 'exact') {
      params.push(title)
      whereClauses.push(`AND LOWER(TRIM(title)) = $${params.length}`)
    } else {
      params.push(`%${escapeLike(title)}%`)
      whereClauses.push(`AND LOWER(title) LIKE $${params.length}`)
    }
  }

  if (retypeTo) {
    params.push(retypeTo)
    whereClauses.push(`AND activity_type != $${params.length}
       AND source != 'deduction-rule'
       AND superseded_by IS NULL
       AND NOT EXISTS (SELECT 1 FROM activity_override_targets t WHERE t.target_id = activities.id)`)
  }

  const result = await query(
    user,
    `SELECT id, start_time, end_time FROM activities
     WHERE activity_type = ANY($1)
       AND deleted_at IS NULL
       AND ${overlapsSql('$2', '$3')}
       ${whereClauses.join(' ')}
     ORDER BY start_time`,
    params,
  )
  return result.rows.map((r) => ({
    end: (r.end_time as Date) ?? new Date((r.start_time as Date).getTime() + DEFAULT_SPAN_MS),
    id: r.id as string,
    start: r.start_time as Date,
  }))
}

const getScrobbles = async (
  user: string,
  artist: string[] | undefined,
  track: string | undefined,
  matchMode: 'exact' | 'contains',
  durationSeconds: number,
  window: EvaluationWindow,
): Promise<TimeRange[]> => {
  const params: unknown[] = [window.start, window.end]
  const whereClauses: string[] = [
    `source = 'lastfm'`,
    `record_type = 'scrobble'`,
    `recorded_at >= $1`,
    `recorded_at < $2`,
  ]

  if (artist && artist.length > 0) {
    if (matchMode === 'exact') {
      params.push(artist.map((a) => a.toLowerCase().trim()))
      whereClauses.push(`LOWER(data->>'artist') = ANY($${params.length})`)
    } else {
      const artistClauses = artist.map((a) => {
        params.push(`%${escapeLike(a.toLowerCase().trim())}%`)
        return `LOWER(data->>'artist') LIKE $${params.length}`
      })
      whereClauses.push(`(${artistClauses.join(' OR ')})`)
    }
  }

  if (track) {
    if (matchMode === 'exact') {
      params.push(track.toLowerCase().trim())
      whereClauses.push(`LOWER(data->>'track') = $${params.length}`)
    } else {
      params.push(`%${escapeLike(track.toLowerCase().trim())}%`)
      whereClauses.push(`LOWER(data->>'track') LIKE $${params.length}`)
    }
  }

  const result = await query(
    user,
    `SELECT recorded_at FROM raw_records
     WHERE ${whereClauses.join(' AND ')}
     ORDER BY recorded_at ASC`,
    params,
  )

  const durationMs = durationSeconds * 1000
  return result.rows.map((r) => ({
    end: new Date((r.recorded_at as Date).getTime() + durationMs),
    start: r.recorded_at as Date,
  }))
}

const getLocationVisits = async (
  user: string,
  locationName: string,
  window: EvaluationWindow,
): Promise<TimeRange[]> => {
  const visits = await getPlaceVisits(user, window.start, window.end)
  return visits.filter((v) => v.name === locationName).map((v) => ({ end: v.end_time, start: v.start_time }))
}

const enrichTargetRows = async (user: string, activityType: string, range: TimeRange) =>
  (
    await query(
      user,
      `SELECT id, data, start_time, end_time FROM activities
       WHERE activity_type = $1
         AND deleted_at IS NULL
         AND ${overlapsSql('$2', '$3')}
       ORDER BY start_time`,
      [activityType, range.start, range.end],
    )
  ).rows

const getEnrichTargets = async (
  user: string,
  activityType: string,
  ranges: TimeRange[],
): Promise<string[]> => {
  const ids = new Set<string>()
  for (const range of ranges) {
    for (const row of await enrichTargetRows(user, activityType, range)) ids.add(row.id as string)
  }
  return [...ids]
}

const getRetypedByRule = async (
  user: string,
  ruleId: string,
  activityType: string,
  window: EvaluationWindow,
): Promise<string[]> => {
  const result = await query<{ id: string }>(
    user,
    `SELECT id FROM activities
     WHERE activity_type = $1
       AND data->>'_retyped_by' = $2
       AND deleted_at IS NULL
       AND superseded_by IS NULL
       AND NOT EXISTS (SELECT 1 FROM activity_override_targets t WHERE t.target_id = activities.id)
       AND ${overlapsSql('$3', '$4')}
     ORDER BY start_time`,
    [activityType, ruleId, window.start, window.end],
  )
  return result.rows.map((row) => row.id)
}

/**
 * A pair (activity, person) is decided once per rule and recorded in `rule_activity_people`, so a
 * person taken off by hand stays off. A group with a link no rule added (`added`) has its people
 * set by hand and gets nobody. Every pair is decided against the state before this call's own writes.
 * The rule id is compared as text: the preview's rule id is no uuid, and a dry run writes nothing.
 * No notification: people are no rule condition, so nothing re-evaluates.
 */
const addActivityPeople = async (
  user: string,
  ruleId: string,
  activityIds: string[],
  personIds: string[],
  dryRun = false,
): Promise<string[]> => {
  if (activityIds.length === 0 || personIds.length === 0) return []
  const decisions = `targets AS (SELECT DISTINCT unnest($1::uuid[]) AS id),
    ${activityGroupRowsSql('targets')},
    undecided AS (
      SELECT t.id AS activity_id, p.id AS person_id
        FROM targets t CROSS JOIN unnest($2::uuid[]) p(id)
       WHERE NOT EXISTS (
         SELECT 1 FROM group_rows g JOIN rule_activity_people r ON r.activity_id = g.row_id
          WHERE g.target_id = t.id AND r.person_id = p.id AND r.rule_id::text = $3::text)
    ),
    set_by_hand AS (
      SELECT DISTINCT g.target_id FROM group_rows g
        JOIN activity_people ap ON ap.activity_id = g.row_id
        JOIN people p ON p.id = ap.person_id AND p.deleted_at IS NULL
       WHERE NOT EXISTS (
         SELECT 1 FROM group_rows g2 JOIN rule_activity_people r ON r.activity_id = g2.row_id
          WHERE g2.target_id = g.target_id AND r.person_id = ap.person_id AND r.added)
    ),
    to_link AS (
      SELECT u.activity_id, u.person_id FROM undecided u
       WHERE NOT EXISTS (SELECT 1 FROM set_by_hand h WHERE h.target_id = u.activity_id)
         AND NOT EXISTS (
           SELECT 1 FROM group_rows g JOIN activity_people ap ON ap.activity_id = g.row_id
            WHERE g.target_id = u.activity_id AND ap.person_id = u.person_id)
    )`
  const result = await query<{ activity_id: string }>(
    user,
    dryRun
      ? `WITH RECURSIVE ${decisions} SELECT DISTINCT activity_id FROM to_link`
      : `WITH RECURSIVE ${decisions},
         recorded AS (
           INSERT INTO rule_activity_people (rule_id, activity_id, person_id, added)
           SELECT $3::text::uuid, u.activity_id, u.person_id,
                  EXISTS (SELECT 1 FROM to_link l
                           WHERE l.activity_id = u.activity_id AND l.person_id = u.person_id)
             FROM undecided u
           ON CONFLICT DO NOTHING
         ),
         inserted AS (
           INSERT INTO activity_people (activity_id, person_id)
           SELECT activity_id, person_id FROM to_link
           ON CONFLICT DO NOTHING RETURNING activity_id
         )
         SELECT DISTINCT activity_id FROM inserted`,
    [activityIds, personIds, ruleId],
  )
  return result.rows.map((row) => row.activity_id)
}

const enrichActivities = async (
  user: string,
  activityType: string,
  ranges: TimeRange[],
  data: Record<string, unknown>,
  ruleId: string,
  options: EnrichOptions = {},
): Promise<string[]> => {
  if (ranges.length === 0 || (Object.keys(data).length === 0 && !options.dataFor)) return []

  const seen = new Set<string>()
  const enrichedIds: string[] = []

  for (const range of ranges) {
    for (const row of await enrichTargetRows(user, activityType, range)) {
      const activityId = row.id as string
      if (seen.has(activityId)) continue
      seen.add(activityId)

      const start = row.start_time as Date
      const span = { end: (row.end_time as Date) ?? new Date(start.getTime() + DEFAULT_SPAN_MS), start }
      const activityData = options.dataFor ? { ...data, ...options.dataFor(span) } : data
      const patch = computeEnrichPatch(
        (row.data as Record<string, unknown>) ?? {},
        activityData,
        ruleId,
        options.overwriteKeys,
      )
      if (!patch) continue

      await query(
        user,
        `UPDATE activities SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb WHERE id = $1`,
        [activityId, JSON.stringify(patch)],
      )
      enrichedIds.push(activityId)
    }
  }

  return enrichedIds
}

const retypeActivity = async (
  user: string,
  id: string,
  change: RetypeChange,
  notifier?: ActivityNotifier,
): Promise<boolean> => {
  const current = await getActivityById(user, id)
  if (!current) return false
  const existing = current.data ?? {}
  const fill = Object.fromEntries(
    Object.entries(change.output_data ?? {}).filter(
      ([key]) => existing[key] === undefined || existing[key] === null,
    ),
  )
  const result = await updateActivity(
    user,
    id,
    {
      activity_type: change.activity_type,
      data: { ...fill, _retyped_by: change.rule_id },
      ...(change.title ? { title: change.title } : {}),
    },
    notifier && ((u, type, start, end) => notifier(u, type, start, end, change.rule_id)),
  )
  if (!result.success) {
    auditWarn(user, 'deduction', `Rule could not retype activity ${id}`, {
      error: result.error,
      rule_id: change.rule_id,
    })
  }
  return result.success
}

/**
 * Reads the winning rows and writes through the same update path as a manual edit, so a synced
 * activity gets an override whose title a re-sync leaves alone. A synced row that already has an
 * override is skipped whatever its `superseded_by` says: `updateActivity` would write to the
 * override, and the override is read and decided on as its own row.
 */
const retitleActivities = async (
  user: string,
  activityType: string,
  ranges: TimeRange[],
  field: string,
  ruleId: string,
  dryRun = false,
  notifier?: ActivityNotifier,
): Promise<string[]> => {
  if (ranges.length === 0) return []
  const definition = await getActivityTypeDefinition(user, activityType)
  const typeNames = activityTypeTitleNames(activityType, definition?.display_name)

  const seen = new Set<string>()
  const changedIds: string[] = []
  for (const range of ranges) {
    const result = await query(
      user,
      `SELECT id, source, title, data FROM activities
       WHERE activity_type = $1
         AND deleted_at IS NULL
         AND superseded_by IS NULL
         AND ${overlapsSql('$2', '$3')}
       ORDER BY start_time`,
      [activityType, range.start, range.end],
    )

    for (const row of result.rows) {
      const id = row.id as string
      if (seen.has(id)) continue
      seen.add(id)
      if (row.source !== 'aurboda' && (await getOverrideForActivity(user, id))) continue

      const change = ruleTitleChange(
        { data: row.data as Record<string, unknown> | null, title: row.title as string | null },
        field,
        ruleId,
        typeNames,
      )
      if (!change) continue
      if (dryRun) {
        changedIds.push(id)
        continue
      }

      const updated = await updateActivity(
        user,
        id,
        change,
        notifier && ((u, type, start, end) => notifier(u, type, start, end, ruleId)),
      )
      if (updated.success) {
        changedIds.push(id)
      } else {
        auditWarn(user, 'deduction', `Rule could not retitle activity ${id}`, {
          error: updated.error,
          rule_id: ruleId,
        })
      }
    }
  }
  return changedIds
}

const findActivitiesByFeatureCondition = async (
  user: string,
  condition: ActivityFeatureCondition,
  window: EvaluationWindow,
): Promise<(MatchedActivity & { value: number })[]> => {
  const types = await expandActivityTypes(user, [condition.activity_type])
  return findActivitiesByFeature(user, types, condition.feature, condition.operator, condition.value, window)
}

/** An override has no features of its own: they stay under the synced row it overrides. */
const getFeaturesOfActivity = async (user: string, activityId: string): Promise<ActivityFeatures | null> => {
  const result = await query<{ activity_id: string }>(
    user,
    `SELECT f.activity_id FROM activity_features f
     WHERE f.activity_id = $1
        OR f.activity_id IN (SELECT target_id FROM activity_override_targets WHERE override_id = $1)
     ORDER BY (f.activity_id = $1) DESC
     LIMIT 1`,
    [activityId],
  )
  const featureId = result.rows[0]?.activity_id
  return featureId ? getActivityFeatures(user, featureId) : null
}

const getCategorisableActivities = async (
  user: string,
  activityType: string,
  ruleId: string,
  window: EvaluationWindow,
): Promise<CategorisableActivity[]> => {
  const types = await expandActivityTypes(user, [activityType])
  const result = await query(
    user,
    `SELECT id, start_time, end_time, data, is_primary FROM (
       SELECT a.id, a.start_time, a.end_time, a.data,
              (a.activity_type = ANY($1)
               AND a.superseded_by IS NULL
               AND NOT EXISTS (SELECT 1 FROM activity_override_targets ot
                               JOIN activities o ON o.id = ot.override_id AND o.deleted_at IS NULL
                               WHERE ot.target_id = a.id)) AS is_primary,
              (jsonb_typeof(a.data->'run_categories') = 'array'
               AND a.data->'run_categories' @> jsonb_build_array(jsonb_build_object('rule_id', $4::text))) AS has_entry
       FROM activities a
       WHERE a.deleted_at IS NULL
         AND ${overlapsSql('$2', '$3', 'a')}
     ) candidates
     WHERE is_primary OR has_entry
     ORDER BY start_time`,
    [types, window.start, window.end, ruleId],
  )
  return result.rows.map((r) => {
    const start = r.start_time as Date
    return {
      data: (r.data as Record<string, unknown> | null) ?? null,
      end: (r.end_time as Date) ?? new Date(start.getTime() + DEFAULT_SPAN_MS),
      id: r.id as string,
      primary: r.is_primary as boolean,
      start,
    }
  })
}

const getActivityData = async (user: string, activityId: string): Promise<Record<string, unknown> | null> => {
  const result = await query(user, `SELECT data FROM activities WHERE id = $1 AND deleted_at IS NULL`, [
    activityId,
  ])
  if (result.rows.length === 0) return null
  return (result.rows[0].data as Record<string, unknown> | null) ?? {}
}

const patchActivityData = async (
  user: string,
  activityId: string,
  patch: Record<string, unknown>,
  expectedCategories: unknown,
): Promise<boolean> => {
  const result = await query(
    user,
    `UPDATE activities SET data = COALESCE(data, '{}'::jsonb) || $2::jsonb
     WHERE id = $1 AND data->'run_categories' IS NOT DISTINCT FROM $3::jsonb`,
    [
      activityId,
      JSON.stringify(patch),
      expectedCategories === undefined ? null : JSON.stringify(expectedCategories),
    ],
  )
  return (result.rowCount ?? 0) > 0
}

const getEarliestActivityTime = async (user: string): Promise<Date | null> => {
  const result = await query(
    user,
    `SELECT MIN(start_time) AS earliest FROM activities WHERE deleted_at IS NULL`,
  )
  return (result.rows[0]?.earliest as Date) ?? null
}

/**
 * `markWorkoutHours` marks the training load hours of a rule's output dirty when the evaluation
 * really inserts, changes or removes one; retypes and retitles go through `updateActivity`, which
 * marks them itself.
 */
export const createDefaultEngineDeps = (
  notifier?: ActivityNotifier,
  markWorkoutHours: typeof markWorkoutHoursDirty = markWorkoutHoursDirty,
): DeductionEngineDeps => ({
  addActivityPeople,
  deleteStaleRuleActivities: async (user, ruleId, windowStart, windowEnd, keepIds) => {
    const deleted = await deleteStaleRuleActivities(user, ruleId, windowStart, windowEnd, keepIds)
    await markWorkoutHours(user, deleted)
    return deleted.length
  },
  enrichActivities,
  getActivities,
  getActivitiesWithData,
  findActivities,
  findActivitiesByFeature: findActivitiesByFeatureCondition,
  getActivityData,
  getActivityFeatures: getFeaturesOfActivity,
  getCategorisableActivities,
  getEarliestActivityTime,
  getEnrichTargets,
  getLocationVisits,
  getRetypedByRule,
  getMediaPlays,
  getScrobbles,
  getScreentime,
  insertActivity: async (user, activity) => {
    // An unchanged re-upsert must not notify: the notification re-runs the other rules,
    // whose own unchanged re-upserts would notify back, forever.
    const { changed, id } = await upsertActivity(user, activity)
    if (changed) await markWorkoutHours(user, [activity])
    if (notifier && changed) {
      const ruleIdValue = activity.data?.rule_id
      const ruleId = typeof ruleIdValue === 'string' ? ruleIdValue : undefined
      notifier(
        user,
        activity.activity_type,
        activity.start_time,
        activity.end_time ?? activity.start_time,
        ruleId,
      )
    }
    return { changed, id }
  },
  insertRuleRun: insertDeductionRuleRun,
  listLivePersonIds,
  patchActivityData,
  retitleActivities: (user, activityType, ranges, field, ruleId, dryRun) =>
    retitleActivities(user, activityType, ranges, field, ruleId, dryRun, notifier),
  retypeActivity: (user, id, change) => retypeActivity(user, id, change, notifier),
})
