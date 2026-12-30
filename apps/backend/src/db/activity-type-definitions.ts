import type {
  ActivityTypeDefinition,
  DataSchemaDefinition,
  DisplayCategory,
  StoredActivityTypeCatalog,
  Timer,
  TimerInput,
} from '@aurboda/api-spec'

import { hasDuplicateTimerIds } from '@aurboda/api-spec'

import type { Queryable } from './pool.ts'

import { httpError } from '../http-error.ts'
import {
  catalogAdoptionChain,
  findCatalogActivityType,
  getCatalogActivityType,
  loadActivityTypeCatalog,
} from '../services/activity-type-catalog.ts'
import { activityTypeKey, legacyActivityTypeKey } from '../services/activity-type-name.ts'
import { query, withUserTransaction } from './connection.ts'
import { markSuggestionsUnscanned } from './suggested-segments.ts'

const mapRow = (row: Record<string, unknown>): ActivityTypeDefinition => ({
  aliases: (row.aliases as string[]) ?? [],
  color: row.color as string,
  ...(row.data_schema != null ? { data_schema: row.data_schema as DataSchemaDefinition } : {}),
  display_category: row.display_category as DisplayCategory,
  display_name: row.display_name as string,
  ...(row.icon != null ? { icon: row.icon as string } : {}),
  is_builtin: row.is_builtin as boolean,
  name: row.name as string,
  ...(row.parent_type != null ? { parent_type: row.parent_type as string } : {}),
  show_on_timeline: (row.show_on_timeline as boolean) ?? true,
  timers: Array.isArray(row.timers) ? (row.timers as Timer[]) : [],
})

const SELECT_COLS =
  'name, display_name, display_category, color, icon, aliases, health_connect_record_type, health_connect_exercise_type, is_builtin, show_on_timeline, data_schema, parent_type, timers'

/** The timers with a new id for each that has none; throws on a repeated id. */
export const withTimerIds = (
  timers: TimerInput[],
  newId: () => string = () => crypto.randomUUID(),
): Timer[] => {
  if (hasDuplicateTimerIds(timers)) throw new Error('Timer ids must be unique')
  return timers.map((t) => ({ ...t, id: t.id ?? newId() }))
}

export const getActivityTypeDefinitions = async (user: string): Promise<ActivityTypeDefinition[]> => {
  const result = await query(
    user,
    `SELECT ${SELECT_COLS} FROM activity_type_definitions ORDER BY is_builtin DESC, name`,
  )
  return result.rows.map(mapRow)
}

export const getActivityTypeDefinition = async (
  db: Queryable | string,
  name: string,
): Promise<ActivityTypeDefinition | null> => {
  const result = await query(db, `SELECT ${SELECT_COLS} FROM activity_type_definitions WHERE name = $1`, [
    name,
  ])
  if (result.rows.length === 0) return null
  return mapRow(result.rows[0])
}

export const activityTypeExists = async (db: Queryable | string, name: string): Promise<boolean> => {
  const result = await query(db, `SELECT 1 FROM activity_type_definitions WHERE name = $1 LIMIT 1`, [name])
  return result.rows.length > 0
}

/** Ensure aliases always include the lowercased name. */
const normalizeAliases = (name: string, aliases: string[] = []): string[] => {
  const lowerName = name.toLowerCase()
  const uniqueAliases = new Set(aliases.map((a) => a.toLowerCase()))
  uniqueAliases.add(lowerName)
  return [...uniqueAliases]
}

/**
 * Validate a parent_type value for an insert or update. Throws on self-reference,
 * missing parent, or a change that would create a cycle.
 */
const validateParentTypeUpdate = async (
  user: string,
  name: string,
  candidateParent: string | null,
): Promise<void> => {
  if (candidateParent === null) return
  if (candidateParent === name) {
    throw httpError(400, 'parent_type cannot reference the type itself')
  }
  const parentExists = await activityTypeExists(user, candidateParent)
  if (!parentExists) throw httpError(400, `parent_type "${candidateParent}" does not exist`)
  if (await wouldCreateCycle(user, name, candidateParent)) {
    throw httpError(400, `setting parent_type to "${candidateParent}" would create a cycle`)
  }
}

/**
 * Check whether setting typeName's parent to candidateParent would introduce
 * a cycle. Walks candidateParent's ancestor chain via recursive CTE; if
 * typeName appears in that chain, the edge would close a loop.
 */
export async function wouldCreateCycle(
  db: string | Queryable,
  typeName: string,
  candidateParent: string,
): Promise<boolean> {
  const result = await query<{ name: string }>(
    db,
    `WITH RECURSIVE ancestors AS (
       SELECT name, parent_type FROM activity_type_definitions WHERE name = $1
       UNION
       SELECT atd.name, atd.parent_type
         FROM activity_type_definitions atd
         JOIN ancestors a ON atd.name = a.parent_type
     )
     SELECT name FROM ancestors WHERE name = $2 LIMIT 1`,
    [candidateParent, typeName],
  )
  return result.rows.length > 0
}

/** Does NOT include the parent itself. */
export const getDescendantTypes = async (user: string, parentName: string): Promise<string[]> => {
  const result = await query(
    user,
    `WITH RECURSIVE descendants AS (
       SELECT name FROM activity_type_definitions WHERE parent_type = $1
       UNION
       SELECT atd.name
         FROM activity_type_definitions atd
         JOIN descendants d ON atd.parent_type = d.name
     )
     SELECT name FROM descendants`,
    [parentName],
  )
  return result.rows.map((r) => r.name as string)
}

/**
 * Expand a list of activity type names to include all descendants.
 * Each input type is returned (whether it exists in the definitions table
 * or not) along with its recursive children. Returns deduplicated names.
 */
export const expandActivityTypes = async (user: string, types: string[]): Promise<string[]> => {
  if (types.length === 0) return []
  const result = await query(
    user,
    `WITH RECURSIVE tree AS (
       SELECT unnest($1::text[]) AS name
       UNION
       SELECT atd.name
         FROM activity_type_definitions atd
         JOIN tree t ON atd.parent_type = t.name
     )
     SELECT DISTINCT name FROM tree`,
    [types],
  )
  return result.rows.map((r) => r.name as string)
}

/** Input types without a definition row are still returned. */
export const expandAncestorTypes = async (user: string, types: string[]): Promise<string[]> => {
  if (types.length === 0) return []
  const result = await query(
    user,
    `WITH RECURSIVE tree AS (
       SELECT unnest($1::text[]) AS name
       UNION
       SELECT atd.parent_type
         FROM activity_type_definitions atd
         JOIN tree t ON atd.name = t.name
        WHERE atd.parent_type IS NOT NULL
     )
     SELECT DISTINCT name FROM tree`,
    [types],
  )
  return result.rows.map((r) => r.name as string)
}

interface NewActivityTypeDefinition {
  name: string
  display_name: string
  display_category: string
  color?: string
  icon?: string
  aliases?: string[]
  show_on_timeline?: boolean
  data_schema?: DataSchemaDefinition
  parent_type?: string
}

const insertDefinitionRow = async (
  db: Queryable | string,
  def: NewActivityTypeDefinition,
  onConflict: '' | 'ON CONFLICT (name) DO NOTHING',
): Promise<ActivityTypeDefinition | null> => {
  const aliases = normalizeAliases(def.name, def.aliases)
  if (def.parent_type) {
    if (def.parent_type === def.name) {
      throw httpError(400, 'parent_type cannot reference the type itself')
    }
    const parentExists = await activityTypeExists(db, def.parent_type)
    if (!parentExists) throw httpError(400, `parent_type "${def.parent_type}" does not exist`)
  }
  const result = await query(
    db,
    `INSERT INTO activity_type_definitions (name, display_name, display_category, color, icon, aliases, show_on_timeline, data_schema, parent_type)
     VALUES ($1, $2, $3, COALESCE($4, '#6b7280'), $5, $6, COALESCE($7, true), $8, $9)
     ${onConflict}
     RETURNING ${SELECT_COLS}`,
    [
      def.name,
      def.display_name,
      def.display_category,
      def.color ?? null,
      def.icon ?? null,
      aliases,
      def.show_on_timeline ?? null,
      def.data_schema ? JSON.stringify(def.data_schema) : null,
      def.parent_type ?? null,
    ],
  )
  return result.rows.length === 0 ? null : mapRow(result.rows[0])
}

export const insertActivityTypeDefinition = async (
  db: Queryable | string,
  def: NewActivityTypeDefinition,
): Promise<ActivityTypeDefinition> => {
  const row = await insertDefinitionRow(db, def, '')
  if (!row) throw new Error(`activity type "${def.name}" was not inserted`)
  return row
}

export const updateActivityTypeDefinition = async (
  user: string,
  name: string,
  updates: {
    display_name?: string
    display_category?: string
    color?: string
    icon?: string | null
    aliases?: string[]
    show_on_timeline?: boolean
    data_schema?: DataSchemaDefinition | null
    parent_type?: string | null
    timers?: TimerInput[]
  },
): Promise<ActivityTypeDefinition | null> => {
  const setClauses: string[] = []
  const values: unknown[] = []
  let paramIndex = 1

  if (updates.display_name !== undefined) {
    setClauses.push(`display_name = $${paramIndex++}`)
    values.push(updates.display_name)
  }
  if (updates.display_category !== undefined) {
    setClauses.push(`display_category = $${paramIndex++}`)
    values.push(updates.display_category)
  }
  if (updates.color !== undefined) {
    setClauses.push(`color = $${paramIndex++}`)
    values.push(updates.color)
  }
  if (updates.icon !== undefined) {
    setClauses.push(`icon = $${paramIndex++}`)
    values.push(updates.icon)
  }
  if (updates.aliases !== undefined) {
    setClauses.push(`aliases = $${paramIndex++}`)
    values.push(normalizeAliases(name, updates.aliases))
  }
  if (updates.show_on_timeline !== undefined) {
    setClauses.push(`show_on_timeline = $${paramIndex++}`)
    values.push(updates.show_on_timeline)
  }
  if (updates.data_schema !== undefined) {
    setClauses.push(`data_schema = $${paramIndex++}`)
    values.push(updates.data_schema ? JSON.stringify(updates.data_schema) : null)
  }
  if (updates.parent_type !== undefined) {
    await validateParentTypeUpdate(user, name, updates.parent_type)
    setClauses.push(`parent_type = $${paramIndex++}`)
    values.push(updates.parent_type)
  }
  if (updates.timers !== undefined) {
    setClauses.push(`timers = $${paramIndex++}`)
    values.push(JSON.stringify(withTimerIds(updates.timers)))
  }

  if (setClauses.length === 0) return getActivityTypeDefinition(user, name)

  setClauses.push(`updated_at = NOW()`)
  values.push(name)

  const result = await query(
    user,
    `UPDATE activity_type_definitions SET ${setClauses.join(', ')} WHERE name = $${paramIndex}
     RETURNING ${SELECT_COLS}`,
    values,
  )
  if (result.rows.length === 0) return null
  return mapRow(result.rows[0])
}

export const resolveActivityTypeByAlias = async (
  db: Queryable | string,
  alias: string,
): Promise<string | null> => {
  const lowerAlias = alias.toLowerCase()
  const result = await query(
    db,
    `SELECT name FROM activity_type_definitions WHERE $1 = ANY(aliases) LIMIT 1`,
    [lowerAlias],
  )
  if (result.rows.length === 0) return null
  return result.rows[0].name as string
}

/**
 * The user's type of that name: the existing one untouched, else created from the catalogue with its
 * catalogue ancestors. Null when neither exists.
 */
export const adoptCatalogActivityType = async (
  db: Queryable | string,
  name: string,
  catalog: StoredActivityTypeCatalog = loadActivityTypeCatalog(),
): Promise<ActivityTypeDefinition | null> => {
  const existing = await getActivityTypeDefinition(db, name)
  if (existing) return existing
  const chain = catalogAdoptionChain(catalog, name)
  if (chain.length === 0) return null
  // ON CONFLICT DO NOTHING makes concurrent first uses safe without a transaction, and keeps a type
  // the user already has, ancestors included, exactly as it is.
  for (const entry of chain) {
    const parent =
      entry.parent_type !== undefined && (await activityTypeExists(db, entry.parent_type))
        ? entry.parent_type
        : null
    await query(
      db,
      `INSERT INTO activity_type_definitions (name, display_name, display_category, color, icon, aliases, data_schema, parent_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (name) DO NOTHING`,
      [
        entry.name,
        entry.display_name,
        entry.display_category,
        entry.color,
        entry.icon,
        normalizeAliases(entry.name, entry.aliases),
        entry.data_schema ? JSON.stringify(entry.data_schema) : null,
        parent,
      ],
    )
  }
  return getActivityTypeDefinition(db, name)
}

/** True when the user has the type, adopting it from the built-in catalogue when it is a catalogue type not used yet. */
export const ensureActivityType = async (
  user: string,
  name: string,
  catalog: StoredActivityTypeCatalog = loadActivityTypeCatalog(),
): Promise<boolean> =>
  (await activityTypeExists(user, name)) || (await adoptCatalogActivityType(user, name, catalog)) !== null

/** The user's type a name resolves to, by its snake-cased name, an alias, or its transliterated or hashed key, without creating one. */
export const findActivityTypeForName = async (
  db: Queryable | string,
  displayName: string,
): Promise<string | null> => {
  const legacy = legacyActivityTypeKey(displayName)
  if (legacy !== 'unknown' && (await activityTypeExists(db, legacy))) return legacy
  const aliased = await resolveActivityTypeByAlias(db, displayName)
  if (aliased) return aliased
  const key = activityTypeKey(displayName)
  if (key !== legacy && (await activityTypeExists(db, key))) return key
  return null
}

/**
 * The type a record of the catalogue type `name` lands on, without splitting a type the user already has:
 * the user's type of that name, else the type it was merged into (which keeps it as an alias), else the
 * user's type one of the catalogue entry's aliases resolves to, else the catalogue type adopted. Null when
 * none exists.
 */
export const landCatalogActivityType = async (
  db: Queryable | string,
  name: string,
  catalog: StoredActivityTypeCatalog = loadActivityTypeCatalog(),
): Promise<string | null> => {
  if (await activityTypeExists(db, name)) return name
  const merged = await resolveActivityTypeByAlias(db, name)
  if (merged) return merged
  for (const alias of getCatalogActivityType(catalog, name)?.aliases ?? []) {
    const found = await findActivityTypeForName(db, alias)
    if (found) return found
  }
  return (await adoptCatalogActivityType(db, name, catalog))?.name ?? null
}

/**
 * Used during sync to ensure all incoming types get a definition. A tag (category `other`) whose name
 * matches a catalogue type lands on that type; other imports (Strava's exercises) are never redirected.
 */
export const resolveOrCreateActivityType = async (
  db: Queryable | string,
  displayName: string,
  displayCategory = 'other',
  catalog: StoredActivityTypeCatalog = loadActivityTypeCatalog(),
): Promise<string> => {
  const found = await findActivityTypeForName(db, displayName)
  if (found) return found

  if (displayCategory === 'other') {
    const entry = findCatalogActivityType(catalog, displayName)
    if (entry && (await adoptCatalogActivityType(db, entry.name, catalog))) return entry.name
  }

  // A failed insert would abort the caller's transaction, so a concurrent call that created the same name first is
  // met with ON CONFLICT and its row read back.
  const name = activityTypeKey(displayName)
  const created = await insertDefinitionRow(
    db,
    {
      aliases: [displayName.toLowerCase()],
      display_category: displayCategory,
      display_name: displayName,
      name,
    },
    'ON CONFLICT (name) DO NOTHING',
  )
  if (created) return created.name
  const existing = await getActivityTypeDefinition(db, name)
  if (!existing) throw new Error(`activity type "${name}" was neither created nor found`)
  return existing.name
}

export const getHealthConnectExerciseType = async (
  user: string,
  activityType: string,
): Promise<number | null> => {
  const result = await query(
    user,
    `SELECT health_connect_exercise_type FROM activity_type_definitions WHERE name = $1`,
    [activityType],
  )
  if (result.rows.length === 0) return null
  return (result.rows[0].health_connect_exercise_type as number) ?? null
}

export const resolveActivityTypeFromHcExerciseType = async (
  user: string,
  hcExerciseType: number,
): Promise<string | null> => {
  const result = await query(
    user,
    `SELECT name FROM activity_type_definitions WHERE health_connect_exercise_type = $1 LIMIT 1`,
    [hcExerciseType],
  )
  if (result.rows.length === 0) return null
  return result.rows[0].name as string
}

export interface MergeActivityTypeDefinitionResult {
  activities_data_set: number
  activities_reassigned: number
  deduction_rules_updated: number
  target: ActivityTypeDefinition
}

/**
 * Merges aliases, reassigns all activities, updates deduction rules, then deletes the source. `setData` fills
 * each of its keys on the moved activities where that key is absent or null.
 */
export const mergeActivityTypeDefinition = async (
  user: string,
  sourceName: string,
  targetName: string,
  setData?: Record<string, unknown>,
): Promise<MergeActivityTypeDefinitionResult | null> => {
  if (sourceName === targetName) return null
  return withUserTransaction(user, (tx) => mergeInTransaction(tx, sourceName, targetName, setData))
}

/**
 * All-or-nothing, so a failure part-way can't leave a half-merged type behind: aliases merged
 * and activities moved, but the source definition still there.
 */
const mergeInTransaction = async (
  tx: Queryable,
  sourceName: string,
  targetName: string,
  setData: Record<string, unknown> | undefined,
): Promise<MergeActivityTypeDefinitionResult | null> => {
  const sourceResult = await query(
    tx,
    `SELECT ${SELECT_COLS} FROM activity_type_definitions WHERE name = $1`,
    [sourceName],
  )
  if (sourceResult.rows.length === 0) return null
  const sourceDef = mapRow(sourceResult.rows[0])
  if (sourceDef.is_builtin) return null

  const targetResult = await query(
    tx,
    `SELECT ${SELECT_COLS} FROM activity_type_definitions WHERE name = $1`,
    [targetName],
  )
  if (targetResult.rows.length === 0) return null
  const targetDef = mapRow(targetResult.rows[0])

  const mergedAliases = normalizeAliases(targetDef.name, [
    ...(targetDef.aliases ?? []),
    ...(sourceDef.aliases ?? []),
  ])
  // The target keeps its own timers; one with none takes the source's, ids and all, so a card or
  // widget that picked a source timer still finds it.
  await query(
    tx,
    `UPDATE activity_type_definitions
        SET aliases = $1,
            timers = CASE WHEN jsonb_array_length(timers) = 0 THEN $3::jsonb ELSE timers END,
            updated_at = NOW()
      WHERE name = $2`,
    [mergedAliases, targetName, JSON.stringify(sourceDef.timers)],
  )

  // Soft-deleted rows move too: they still reference the source definition (blocking its delete
  // below), and a restored activity should land on a type that exists. A deleted row that would
  // collide with the target's (source, type, start_time) unique index is dropped instead: the
  // target already has that activity.
  await query(
    tx,
    `DELETE FROM activities a
      WHERE a.activity_type = $2 AND a.deleted_at IS NOT NULL AND a.external_id IS NULL
        AND EXISTS (
          SELECT 1 FROM activities b
           WHERE b.activity_type = $1 AND b.source = a.source AND b.start_time = a.start_time
             AND b.external_id IS NULL
        )`,
    [targetName, sourceName],
  )
  const activities_data_set = await fillMissingData(tx, sourceName, setData)
  const activitiesResult = await query(
    tx,
    `UPDATE activities SET activity_type = $1 WHERE activity_type = $2 RETURNING id, deleted_at IS NULL AS live`,
    [targetName, sourceName],
  )
  const activities_reassigned = activitiesResult.rows.filter((r) => r.live === true).length
  await markSuggestionsUnscanned(
    tx,
    activitiesResult.rows.map((r) => r.id as string),
  )

  // A target below the source takes the source's place first: it would end up as its own ancestor.
  if (await wouldCreateCycle(tx, sourceName, targetName)) {
    await query(
      tx,
      `UPDATE activity_type_definitions SET parent_type = NULLIF(NULLIF($1, name), $3), updated_at = NOW() WHERE name = $2`,
      [sourceDef.parent_type ?? null, targetName, sourceName],
    )
  }
  await query(
    tx,
    `UPDATE activity_type_definitions SET parent_type = $1, updated_at = NOW() WHERE parent_type = $2`,
    [targetName, sourceName],
  )

  const outputResult = await query(
    tx,
    `UPDATE deduction_rules SET output_activity_type = $1, updated_at = NOW() WHERE output_activity_type = $2`,
    [targetName, sourceName],
  )
  let deduction_rules_updated = outputResult.rowCount ?? 0

  // Update deduction rules: conditions JSONB where kind = 'activity' references the source type
  const conditionsResult = await query(
    tx,
    `UPDATE deduction_rules
     SET conditions = (
       SELECT jsonb_agg(
         CASE
           WHEN elem->>'kind' = 'activity' AND elem->>'activity_type' = $2
           THEN jsonb_set(elem, '{activity_type}', to_jsonb($1::text))
           ELSE elem
         END
       )
       FROM jsonb_array_elements(conditions::jsonb) AS elem
     ),
     updated_at = NOW()
     WHERE EXISTS (
       SELECT 1 FROM jsonb_array_elements(conditions::jsonb) AS elem
       WHERE elem->>'kind' = 'activity' AND elem->>'activity_type' = $2
     )`,
    [targetName, sourceName],
  )
  deduction_rules_updated += conditionsResult.rowCount ?? 0

  // Routes carry the type of their runs and reference the definition, so they move
  // with the activities; left behind they would block the delete and, for a
  // built-in source, stop matching the retyped runs.
  await query(tx, `UPDATE routes SET activity_type = $1, updated_at = NOW() WHERE activity_type = $2`, [
    targetName,
    sourceName,
  ])
  await query(tx, `UPDATE segments SET activity_type = $1, updated_at = NOW() WHERE activity_type = $2`, [
    targetName,
    sourceName,
  ])
  // The moved tracks are scanned again under the target, so what was found under the source would
  // be listed twice; decided ones move, so a dismissal still keeps the stretch out.
  await query(tx, `DELETE FROM suggested_segments WHERE activity_type = $1 AND status = 'pending'`, [
    sourceName,
  ])
  await query(tx, `UPDATE suggested_segments SET activity_type = $1 WHERE activity_type = $2`, [
    targetName,
    sourceName,
  ])

  await query(tx, `DELETE FROM activity_type_definitions WHERE name = $1 AND is_builtin = false`, [
    sourceName,
  ])

  const updated = await query(tx, `SELECT ${SELECT_COLS} FROM activity_type_definitions WHERE name = $1`, [
    targetName,
  ])
  if (updated.rows.length === 0) return null

  return {
    activities_data_set,
    activities_reassigned,
    deduction_rules_updated,
    target: mapRow(updated.rows[0]),
  }
}

/** Gives the type's activities, soft-deleted ones included, each key of `setData` they have no value for. Counts live rows. */
const fillMissingData = async (
  tx: Queryable,
  activityType: string,
  setData: Record<string, unknown> | undefined,
): Promise<number> => {
  if (setData === undefined || Object.keys(setData).length === 0) return 0
  const result = await query(
    tx,
    `UPDATE activities a
        SET data = COALESCE(a.data, '{}'::jsonb) || fill.patch
       FROM (SELECT s.id, jsonb_object_agg(kv.key, kv.value) AS patch
               FROM activities s, jsonb_each($2::jsonb) kv
              WHERE s.activity_type = $1
                AND (s.data IS NULL OR s.data -> kv.key IS NULL OR s.data -> kv.key = 'null'::jsonb)
              GROUP BY s.id) fill
      WHERE a.id = fill.id
      RETURNING a.deleted_at IS NULL AS live`,
    [activityType, JSON.stringify(setData)],
  )
  return result.rows.filter((r) => r.live === true).length
}

/** Only allowed for custom (non-built-in) types. New name must not already exist. */
export const renameActivityTypeDefinition = async (
  user: string,
  oldName: string,
  newName: string,
): Promise<{
  activities_updated: number
  deduction_rules_updated: number
  definition: ActivityTypeDefinition
} | null> => {
  if (oldName === newName) return null

  const sourceResult = await query(
    user,
    `SELECT ${SELECT_COLS} FROM activity_type_definitions WHERE name = $1`,
    [oldName],
  )
  if (sourceResult.rows.length === 0) return null
  const sourceDef = mapRow(sourceResult.rows[0])
  if (sourceDef.is_builtin) return null

  const existingResult = await query(
    user,
    `SELECT 1 FROM activity_type_definitions WHERE name = $1 LIMIT 1`,
    [newName],
  )
  if (existingResult.rows.length > 0) return null

  const activitiesCount = await query(
    user,
    `SELECT COUNT(*) AS count FROM activities WHERE activity_type = $1 AND deleted_at IS NULL`,
    [oldName],
  )
  const activities_updated = parseInt(activitiesCount.rows[0].count, 10)

  const rulesCount = await query(
    user,
    `SELECT COUNT(*) AS count FROM deduction_rules WHERE output_activity_type = $1`,
    [oldName],
  )
  let deduction_rules_updated = parseInt(rulesCount.rows[0].count, 10)

  // Update the definition name and aliases.
  // FK ON UPDATE CASCADE automatically propagates to activities.activity_type
  // and deduction_rules.output_activity_type.
  const updatedAliases = normalizeAliases(
    newName,
    (sourceDef.aliases ?? []).filter((a) => a !== oldName),
  )
  const defResult = await query(
    user,
    `UPDATE activity_type_definitions SET name = $1, aliases = $2, updated_at = NOW() WHERE name = $3
     RETURNING ${SELECT_COLS}`,
    [newName, updatedAliases, oldName],
  )
  if (defResult.rows.length === 0) return null

  // Update deduction rules: conditions JSONB (not covered by FK — values inside JSONB)
  const conditionsResult = await query(
    user,
    `UPDATE deduction_rules
     SET conditions = (
       SELECT jsonb_agg(
         CASE
           WHEN elem->>'kind' = 'activity' AND elem->>'activity_type' = $2
           THEN jsonb_set(elem, '{activity_type}', to_jsonb($1::text))
           ELSE elem
         END
       )
       FROM jsonb_array_elements(conditions::jsonb) AS elem
     ),
     updated_at = NOW()
     WHERE EXISTS (
       SELECT 1 FROM jsonb_array_elements(conditions::jsonb) AS elem
       WHERE elem->>'kind' = 'activity' AND elem->>'activity_type' = $2
     )`,
    [newName, oldName],
  )
  deduction_rules_updated += conditionsResult.rowCount ?? 0

  return { activities_updated, deduction_rules_updated, definition: mapRow(defResult.rows[0]) }
}

export const deleteActivityTypeDefinition = async (user: string, name: string): Promise<boolean> => {
  // Refuse to delete built-in types (and skip reparenting in that case — otherwise
  // a failed delete would leave children orphaned from their deleted parent).
  const parentResult = await query(
    user,
    `SELECT parent_type, is_builtin FROM activity_type_definitions WHERE name = $1`,
    [name],
  )
  if (parentResult.rows.length === 0) return false
  if (parentResult.rows[0].is_builtin === true) return false

  // Reparent children to the deleted type's parent (may be null, which makes them top-level).
  const grandparent = (parentResult.rows[0].parent_type as string | null) ?? null
  return withUserTransaction(user, async (tx) => {
    await query(
      tx,
      `UPDATE activity_type_definitions SET parent_type = $1, updated_at = NOW() WHERE parent_type = $2`,
      [grandparent, name],
    )
    // Suggestions are derived from the tracks and hold nothing the user entered, so they go with the type.
    await query(tx, `DELETE FROM suggested_segments WHERE activity_type = $1`, [name])
    const result = await query(
      tx,
      `DELETE FROM activity_type_definitions WHERE name = $1 AND is_builtin = false`,
      [name],
    )
    return (result.rowCount ?? 0) > 0
  })
}

/** Get all activity type names (for quick validation lookups). */
export const getActivityTypeNames = async (user: string): Promise<string[]> => {
  const result = await query(user, `SELECT name FROM activity_type_definitions ORDER BY name`)
  return result.rows.map((r) => r.name as string)
}
