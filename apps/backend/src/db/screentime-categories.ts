import type { Queryable } from './pool.ts'
import type { ScreentimeCategory, ScreentimeCategoryInput } from './types.ts'

import { query, withUserTransaction } from './connection.ts'

const RECATEGORIZATION_LOCK = 'aurboda:screentime:recategorization'

/**
 * Runs `fn` holding the user's recategorization lock, waiting for a run on any process to let go
 * first. The transaction only carries the lock: `fn`'s statements run on other pooled connections.
 * The lock goes with its connection, so a process that dies leaves no run behind.
 */
export const withRecategorizationLock = <T>(user: string, fn: () => Promise<T>): Promise<T> =>
  withUserTransaction(user, async (tx) => {
    await query(tx, 'SELECT pg_advisory_xact_lock(hashtext($1))', [RECATEGORIZATION_LOCK])
    return fn()
  })

/** A one-number advisory key shows in `pg_locks` split into its high (`classid`) and low (`objid`) halves. */
export const isRecategorizationLockHeld = async (user: string): Promise<boolean> => {
  const result = await query<{ held: boolean }>(
    user,
    `SELECT EXISTS (
       SELECT 1 FROM pg_locks
       WHERE locktype = 'advisory'
         AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
         AND objsubid = 1
         AND ((classid::bigint << 32) | objid::bigint) = hashtext($1)::bigint
     ) AS held`,
    [RECATEGORIZATION_LOCK],
  )
  return result.rows[0]?.held ?? false
}

const mapRow = (row: Record<string, unknown>): ScreentimeCategory => ({
  color: (row.color as string) || undefined,
  created_at: new Date(row.created_at as string),
  exclude_from_screentime: (row.exclude_from_screentime as boolean) || undefined,
  id: row.id as string,
  ignore_case: row.ignore_case as boolean,
  name: row.name as string[],
  rule_regex: (row.rule_regex as string) || undefined,
  rule_type: row.rule_type as 'regex' | 'none',
  score: row.score != null ? (row.score as number) : undefined,
  sort_order: row.sort_order as number,
  updated_at: new Date(row.updated_at as string),
  ...(row.activity_type_name ? { activity_type_name: row.activity_type_name as string } : {}),
  ...(row.category_owns_type !== undefined && row.category_owns_type !== null
    ? { category_owns_type: row.category_owns_type as boolean }
    : {}),
})

export const getScreentimeCategories = async (user: string | Queryable): Promise<ScreentimeCategory[]> => {
  const result = await query(
    user,
    `SELECT id, name, rule_type, rule_regex, ignore_case, color, score, exclude_from_screentime, sort_order, activity_type_name, category_owns_type, created_at, updated_at
     FROM screentime_categories
     ORDER BY sort_order, name`,
  )

  return result.rows.map(mapRow)
}

export const getScreentimeCategoryById = async (
  user: string,
  id: string,
): Promise<ScreentimeCategory | null> => {
  const result = await query(
    user,
    `SELECT id, name, rule_type, rule_regex, ignore_case, color, score, exclude_from_screentime, sort_order, activity_type_name, category_owns_type, created_at, updated_at
     FROM screentime_categories
     WHERE id = $1`,
    [id],
  )

  return result.rows.length > 0 ? mapRow(result.rows[0]) : null
}

export const insertScreentimeCategory = async (
  user: string,
  input: ScreentimeCategoryInput,
): Promise<ScreentimeCategory> => {
  const result = await query(
    user,
    `INSERT INTO screentime_categories (name, rule_type, rule_regex, ignore_case, color, score, exclude_from_screentime, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id, name, rule_type, rule_regex, ignore_case, color, score, exclude_from_screentime, sort_order, activity_type_name, category_owns_type, created_at, updated_at`,
    [
      input.name,
      input.rule_type,
      input.rule_regex || null,
      input.ignore_case ?? true,
      input.color || null,
      input.score ?? null,
      input.exclude_from_screentime ?? false,
      input.sort_order ?? 0,
    ],
  )

  return mapRow(result.rows[0])
}

/**
 * Upsert a category by ID. Creates if it doesn't exist, updates if it does.
 * Used by PUT /screentime-categories/:id for client-generated UUIDs.
 */
export const upsertScreentimeCategory = async (
  user: string,
  id: string,
  input: ScreentimeCategoryInput,
): Promise<ScreentimeCategory> => {
  const result = await query(
    user,
    `INSERT INTO screentime_categories (id, name, rule_type, rule_regex, ignore_case, color, score, exclude_from_screentime, sort_order)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (id) DO UPDATE SET
       name = EXCLUDED.name,
       rule_type = EXCLUDED.rule_type,
       rule_regex = EXCLUDED.rule_regex,
       ignore_case = EXCLUDED.ignore_case,
       color = EXCLUDED.color,
       score = EXCLUDED.score,
       exclude_from_screentime = EXCLUDED.exclude_from_screentime,
       sort_order = EXCLUDED.sort_order,
       updated_at = NOW()
     RETURNING id, name, rule_type, rule_regex, ignore_case, color, score, exclude_from_screentime, sort_order, activity_type_name, category_owns_type, created_at, updated_at`,
    [
      id,
      input.name,
      input.rule_type ?? 'none',
      input.rule_regex || null,
      input.ignore_case ?? true,
      input.color || null,
      input.score ?? null,
      input.exclude_from_screentime ?? false,
      input.sort_order ?? 0,
    ],
  )

  return mapRow(result.rows[0])
}

/** Updates the category's name path and all its children's name paths. */
export const moveScreentimeCategory = async (
  user: string,
  id: string,
  newParentName: string[] | null,
): Promise<{ updated: number }> => {
  const cat = await getScreentimeCategoryById(user, id)
  if (!cat) return { updated: 0 }

  const leafName = cat.name[cat.name.length - 1]
  const newName = newParentName ? [...newParentName, leafName] : [leafName]
  const oldNameLength = cat.name.length

  await query(user, `UPDATE screentime_categories SET name = $1, updated_at = NOW() WHERE id = $2`, [
    newName,
    id,
  ])

  const childResult = await query(
    user,
    `UPDATE screentime_categories
     SET name = $1 || name[$2:]
       , updated_at = NOW()
     WHERE id != $3
       AND name[1:$4] = $5`,
    [newName, oldNameLength + 1, id, oldNameLength, cat.name],
  )

  return { updated: 1 + (childResult.rowCount ?? 0) }
}

export const updateScreentimeCategory = async (
  user: string,
  id: string,
  input: Partial<ScreentimeCategoryInput>,
): Promise<ScreentimeCategory | null> => {
  const fields: string[] = []
  const values: unknown[] = []
  let paramIndex = 1

  if (input.name !== undefined) {
    fields.push(`name = $${paramIndex++}`)
    values.push(input.name)
  }
  if (input.rule_type !== undefined) {
    fields.push(`rule_type = $${paramIndex++}`)
    values.push(input.rule_type)
  }
  if (input.rule_regex !== undefined) {
    fields.push(`rule_regex = $${paramIndex++}`)
    values.push(input.rule_regex || null)
  }
  if (input.ignore_case !== undefined) {
    fields.push(`ignore_case = $${paramIndex++}`)
    values.push(input.ignore_case)
  }
  if (input.color !== undefined) {
    fields.push(`color = $${paramIndex++}`)
    values.push(input.color || null)
  }
  if (input.score !== undefined) {
    fields.push(`score = $${paramIndex++}`)
    values.push(input.score)
  }
  if (input.exclude_from_screentime !== undefined) {
    fields.push(`exclude_from_screentime = $${paramIndex++}`)
    values.push(input.exclude_from_screentime)
  }
  if (input.sort_order !== undefined) {
    fields.push(`sort_order = $${paramIndex++}`)
    values.push(input.sort_order)
  }

  if (fields.length === 0) return getScreentimeCategoryById(user, id)

  fields.push(`updated_at = NOW()`)
  values.push(id)

  const result = await query(
    user,
    `UPDATE screentime_categories
     SET ${fields.join(', ')}
     WHERE id = $${paramIndex}
     RETURNING id, name, rule_type, rule_regex, ignore_case, color, score, exclude_from_screentime, sort_order, activity_type_name, category_owns_type, created_at, updated_at`,
    values,
  )

  return result.rows.length > 0 ? mapRow(result.rows[0]) : null
}

/** Deletes the category and every child whose name path starts with the target's name; the deleted ids. */
export const deleteScreentimeCategoryWithChildren = async (
  dbOrUser: Queryable | string,
  id: string,
): Promise<string[]> => {
  const result = await query<{ id: string }>(
    dbOrUser,
    `DELETE FROM screentime_categories c
      USING screentime_categories target
      WHERE target.id = $1 AND c.name[1:cardinality(target.name)] = target.name
      RETURNING c.id`,
    [id],
  )
  return result.rows.map((row) => row.id)
}

/** Used before import. */
export const deleteAllScreentimeCategories = async (dbOrUser: Queryable | string): Promise<string[]> => {
  const result = await query<{ id: string }>(dbOrUser, `DELETE FROM screentime_categories RETURNING id`)
  return result.rows.map((row) => row.id)
}

/** Used for import. */
export const bulkInsertScreentimeCategories = async (
  user: string,
  categories: ScreentimeCategoryInput[],
): Promise<ScreentimeCategory[]> => {
  if (categories.length === 0) return []

  // Build parameterized VALUES clause to handle PostgreSQL arrays correctly.
  const params: unknown[] = []
  const valueClauses: string[] = []

  for (let i = 0; i < categories.length; i++) {
    const c = categories[i]
    const offset = i * 8
    valueClauses.push(
      `($${offset + 1}, $${offset + 2}, $${offset + 3}, $${offset + 4}, $${offset + 5}, $${offset + 6}, $${offset + 7}, $${offset + 8})`,
    )
    params.push(
      c.name,
      c.rule_type,
      c.rule_regex || null,
      c.ignore_case ?? true,
      c.color || null,
      c.score ?? null,
      c.exclude_from_screentime ?? false,
      c.sort_order ?? i,
    )
  }

  const result = await query(
    user,
    `INSERT INTO screentime_categories (name, rule_type, rule_regex, ignore_case, color, score, exclude_from_screentime, sort_order)
     VALUES ${valueClauses.join(', ')}
     RETURNING id, name, rule_type, rule_regex, ignore_case, color, score, exclude_from_screentime, sort_order, activity_type_name, category_owns_type, created_at, updated_at`,
    params,
  )

  return result.rows.map(mapRow)
}
