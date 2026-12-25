import type { QueryResultRow } from 'pg'

import type { Queryable } from './pool.ts'
import type { Activity } from './types.ts'

import { activityColumns } from './activities/queries.ts'
import { query, withUserTransaction } from './connection.ts'
import { deleteNoteLinksOfTarget } from './note-links.ts'
import { deleteNotesForEntitiesIn } from './notes.ts'
import { mapActivityRow } from './row-mappers.ts'

export interface PersonRecord {
  id: string
  name: string
  relationship: string | null
  birth_month: number | null
  birth_day: number | null
  birth_year: number | null
  birthday_notify_days_before: number | null
  pronouns: string | null
  actor_uri: string | null
  actor_handle: string | null
  actor_name: string | null
  actor_icon: string | null
  actor_cached_at: Date | null
  archived: boolean
  deleted_at: Date | null
  merged_into: string | null
  /** Only from `listDeletedPeople`: the name of the person `merged_into` names. */
  merged_into_name?: string | null
  created_at: Date
  updated_at: Date
}

export interface PersonActorCache {
  actor_handle: string | null
  actor_name: string | null
  actor_icon: string | null
}

export interface PersonFields {
  name?: string
  relationship?: string | null
  birth_month?: number | null
  birth_day?: number | null
  birth_year?: number | null
  birthday_notify_days_before?: number | null
  pronouns?: string | null
  archived?: boolean
  /** Setting it (or null) also replaces the presentation cache with `actor_cache`. */
  actor_uri?: string | null
  actor_cache?: PersonActorCache
}

export interface PersonInsert extends PersonFields {
  name: string
}

export interface PersonDateRecord {
  id: string
  person_id: string
  label: string
  kind: string
  month: number
  day: number
  year: number | null
  notify_days_before: number | null
  created_at: Date
  updated_at: Date
}

export interface PersonDateFields {
  label?: string
  kind?: string
  month?: number
  day?: number
  year?: number | null
  notify_days_before?: number | null
}

export interface PersonDateInsert extends PersonDateFields {
  label: string
  kind: string
  month: number
  day: number
}

/** A dated entry of a live, non-archived person: one of their dates, or their birthday (`date_id` null). */
export interface ImportantDateSource {
  person_id: string
  person_name: string
  date_id: string | null
  label: string | null
  kind: string
  month: number
  day: number
  year: number | null
  notify_days_before: number | null
}

export interface ActivityPersonRef {
  id: string
  name: string
}

const PERSON_COLUMN_NAMES = [
  'id',
  'name',
  'relationship',
  'birth_month',
  'birth_day',
  'birth_year',
  'birthday_notify_days_before',
  'pronouns',
  'actor_uri',
  'actor_handle',
  'actor_name',
  'actor_icon',
  'actor_cached_at',
  'archived',
  'deleted_at',
  'merged_into',
  'created_at',
  'updated_at',
] as const

const PERSON_COLUMNS = PERSON_COLUMN_NAMES.join(', ')

const personColumnsOf = (alias: string): string =>
  PERSON_COLUMN_NAMES.map((column) => `${alias}.${column}`).join(', ')

const PERSON_DATE_COLUMNS =
  'id, person_id, label, kind, month, day, year, notify_days_before, created_at, updated_at'

export const listPeople = async (
  user: string,
  options: { include_archived?: boolean } = {},
): Promise<PersonRecord[]> => {
  const result = await query<PersonRecord>(
    user,
    `SELECT ${PERSON_COLUMNS} FROM people
     WHERE deleted_at IS NULL ${options.include_archived ? '' : 'AND NOT archived'}
     ORDER BY lower(name), created_at, id`,
  )
  return result.rows
}

export const listDeletedPeople = async (user: string): Promise<PersonRecord[]> => {
  const result = await query<PersonRecord>(
    user,
    `SELECT ${personColumnsOf('p')}, t.name AS merged_into_name
       FROM people p LEFT JOIN people t ON t.id = p.merged_into
      WHERE p.deleted_at IS NOT NULL
      ORDER BY p.deleted_at DESC, p.id`,
  )
  return result.rows
}

/**
 * A deleted person is as good as absent, except to restore and purge, which ask for it. `for_update`
 * locks the row until the end of the transaction.
 */
export const getPerson = async (
  user: string | Queryable,
  id: string,
  options: { for_update?: boolean; include_deleted?: boolean } = {},
): Promise<PersonRecord | null> => {
  const result = await query<PersonRecord>(
    user,
    `SELECT ${PERSON_COLUMNS} FROM people WHERE id = $1
     ${options.include_deleted ? '' : 'AND deleted_at IS NULL'} ${options.for_update ? 'FOR UPDATE' : ''}`,
    [id],
  )
  return result.rows[0] ?? null
}

export const getLivePersonByActor = async (user: string, actorUri: string): Promise<PersonRecord | null> => {
  const result = await query<PersonRecord>(
    user,
    `SELECT ${PERSON_COLUMNS} FROM people WHERE actor_uri = $1 AND deleted_at IS NULL`,
    [actorUri],
  )
  return result.rows[0] ?? null
}

/**
 * Changes whenever a live person's name changes or a person is added, deleted, restored or purged,
 * so a cache of anything that shows a person's name can carry it in its key.
 */
export const getPeopleNamesVersion = async (user: string): Promise<string> => {
  const result = await query<{ version: string }>(
    user,
    `SELECT COUNT(*)::int || ':' || COALESCE(md5(string_agg(id::text || ':' || name, ',' ORDER BY id)), '') AS version
       FROM people WHERE deleted_at IS NULL`,
  )
  return result.rows[0]!.version
}

/** The ids among `ids` that name a live person. */
export const listLivePersonIds = async (user: string, ids: string[]): Promise<string[]> => {
  if (ids.length === 0) return []
  const result = await query<{ id: string }>(
    user,
    'SELECT id FROM people WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL',
    [ids],
  )
  return result.rows.map((row) => row.id)
}

const MERGE_CHAIN_LIMIT = 32

/**
 * Each of `ids` that names a live person, or a deleted one merged into a person who is (following
 * a chain of merges), with that live person's id. A purged id, or one deleted without a merge or
 * merged into someone since deleted, is left out.
 */
export const resolveLivePersonIds = async (
  user: string,
  ids: string[],
): Promise<{ id: string; live_id: string }[]> => {
  if (ids.length === 0) return []
  const result = await query<{ id: string; live_id: string }>(
    user,
    `WITH RECURSIVE chain(id, at, depth) AS (
       SELECT id, id, 0 FROM people WHERE id = ANY($1::uuid[])
       UNION ALL
       SELECT c.id, p.merged_into, c.depth + 1
         FROM chain c JOIN people p ON p.id = c.at
        WHERE p.deleted_at IS NOT NULL AND p.merged_into IS NOT NULL AND c.depth < $2
     )
     SELECT c.id, c.at AS live_id FROM chain c JOIN people p ON p.id = c.at WHERE p.deleted_at IS NULL`,
    [ids, MERGE_CHAIN_LIMIT],
  )
  return result.rows
}

const personAssignments = (fields: PersonFields): [string, unknown][] => {
  const out: [string, unknown][] = []
  const plain = [
    'name',
    'relationship',
    'birth_month',
    'birth_day',
    'birth_year',
    'birthday_notify_days_before',
    'pronouns',
    'archived',
  ] as const
  for (const column of plain) if (fields[column] !== undefined) out.push([column, fields[column]])
  if (fields.actor_uri !== undefined) {
    out.push(['actor_uri', fields.actor_uri])
    out.push(['actor_handle', fields.actor_cache?.actor_handle ?? null])
    out.push(['actor_name', fields.actor_cache?.actor_name ?? null])
    out.push(['actor_icon', fields.actor_cache?.actor_icon ?? null])
  }
  return out
}

const cachedAtFor = (fields: PersonFields): string | null =>
  fields.actor_uri === undefined ? null : fields.actor_uri === null ? 'NULL' : 'NOW()'

export const insertPerson = async (user: string | Queryable, input: PersonInsert): Promise<PersonRecord> => {
  const assignments = personAssignments(input)
  const columns = assignments.map(([column]) => column)
  const values = assignments.map(([, value]) => value)
  const placeholders = values.map((_, i) => `$${i + 1}`)
  const cachedAt = cachedAtFor(input)
  if (cachedAt) {
    columns.push('actor_cached_at')
    placeholders.push(cachedAt)
  }
  const result = await query<PersonRecord>(
    user,
    `INSERT INTO people (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING ${PERSON_COLUMNS}`,
    values,
  )
  return result.rows[0]!
}

/** Null when there is no such live person. */
export const updatePerson = async (
  user: string | Queryable,
  id: string,
  fields: PersonFields,
): Promise<PersonRecord | null> => {
  const assignments = personAssignments(fields)
  const sets = assignments.map(([column], i) => `${column} = $${i + 2}`)
  const cachedAt = cachedAtFor(fields)
  if (cachedAt) sets.push(`actor_cached_at = ${cachedAt}`)
  sets.push('updated_at = NOW()')
  const result = await query<PersonRecord>(
    user,
    `UPDATE people SET ${sets.join(', ')} WHERE id = $1 AND deleted_at IS NULL RETURNING ${PERSON_COLUMNS}`,
    [id, ...assignments.map(([, value]) => value)],
  )
  return result.rows[0] ?? null
}

/** Refreshes the presentation cache only; never touches `updated_at`. */
export const updatePersonActorCache = async (
  user: string,
  id: string,
  actorUri: string,
  cache: PersonActorCache,
): Promise<void> => {
  await query(
    user,
    `UPDATE people SET actor_handle = $3, actor_name = $4, actor_icon = $5, actor_cached_at = NOW()
     WHERE id = $1 AND actor_uri = $2`,
    [id, actorUri, cache.actor_handle, cache.actor_name, cache.actor_icon],
  )
}

export const softDeletePerson = async (user: string, id: string): Promise<boolean> => {
  const result = await query(
    user,
    'UPDATE people SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL',
    [id],
  )
  return (result.rowCount ?? 0) > 0
}

/** What a merge moved and filled, kept on the person merged away so a restore can undo it. */
export interface PersonMergeLog {
  activity_ids: string[]
  /** `[rule_id, activity_id]` of the rule records moved. */
  rule_activity: [string, string][]
  /** The rules whose `output_people` named the source, and whether they named the target too. */
  rules: { id: string; had_target: boolean }[]
  date_ids: string[]
  note_ids: string[]
  link_note_ids: string[]
  dismissal_note_ids: string[]
  filled: {
    relationship?: string
    pronouns?: string
    birth?: { month: number; day: number; year: number | null }
    birth_year?: number
    birthday_notify_days_before?: number
    actor_uri?: string
  }
}

export type PersonMergeOutcome =
  | { status: 'source_not_found' }
  | { status: 'target_not_found' }
  | { status: 'merged'; source: PersonRecord; target: PersonRecord; log: PersonMergeLog }

type MergeFill = PersonMergeLog['filled']

const fillBirth = (source: PersonRecord, target: PersonRecord): MergeFill => {
  if (source.birth_month === null || source.birth_day === null) return {}
  if (target.birth_month === null) {
    return { birth: { day: source.birth_day, month: source.birth_month, year: source.birth_year } }
  }
  const sameDay = target.birth_month === source.birth_month && target.birth_day === source.birth_day
  return sameDay && target.birth_year === null && source.birth_year !== null
    ? { birth_year: source.birth_year }
    : {}
}

/** Only when the birthdays agree once the birthday is filled. */
const fillNotify = (source: PersonRecord, target: PersonRecord, birth: MergeFill['birth']): MergeFill => {
  const month = birth?.month ?? target.birth_month
  const day = birth?.day ?? target.birth_day
  const agree = source.birth_month !== null && source.birth_month === month && source.birth_day === day
  return agree && target.birthday_notify_days_before === null && source.birthday_notify_days_before !== null
    ? { birthday_notify_days_before: source.birthday_notify_days_before }
    : {}
}

const mergeFill = (source: PersonRecord, target: PersonRecord): MergeFill => {
  const birth = fillBirth(source, target)
  const taken = <T>(mine: T | null, theirs: T | null): T | undefined =>
    mine === null && theirs !== null ? theirs : undefined
  const filled: MergeFill = {
    actor_uri: taken(target.actor_uri, source.actor_uri),
    pronouns: taken(target.pronouns, source.pronouns),
    relationship: taken(target.relationship, source.relationship),
    ...birth,
    ...fillNotify(source, target, birth.birth),
  }
  return Object.fromEntries(Object.entries(filled).filter(([, value]) => value !== undefined)) as MergeFill
}

const fillAssignments = (source: PersonRecord, filled: PersonMergeLog['filled']): [string, unknown][] => {
  const out: [string, unknown][] = []
  if (filled.relationship !== undefined) out.push(['relationship', filled.relationship])
  if (filled.pronouns !== undefined) out.push(['pronouns', filled.pronouns])
  if (filled.birth) {
    out.push(['birth_month', filled.birth.month], ['birth_day', filled.birth.day])
    out.push(['birth_year', filled.birth.year])
  }
  if (filled.birth_year !== undefined) out.push(['birth_year', filled.birth_year])
  if (filled.birthday_notify_days_before !== undefined) {
    out.push(['birthday_notify_days_before', filled.birthday_notify_days_before])
  }
  if (filled.actor_uri !== undefined) {
    out.push(['actor_uri', source.actor_uri], ['actor_handle', source.actor_handle])
    out.push(['actor_name', source.actor_name], ['actor_icon', source.actor_icon])
    out.push(['actor_cached_at', source.actor_cached_at])
  }
  return out
}

const updateColumns = async (
  tx: Queryable,
  id: string,
  assignments: [string, unknown][],
): Promise<PersonRecord | null> => {
  if (assignments.length === 0) return null
  const sets = assignments.map(([column], i) => `${column} = $${i + 2}`)
  const result = await query<PersonRecord>(
    tx,
    `UPDATE people SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 RETURNING ${PERSON_COLUMNS}`,
    [id, ...assignments.map(([, value]) => value)],
  )
  return result.rows[0] ?? null
}

const moveNoteRefs = async (
  tx: Queryable,
  table: 'note_links' | 'note_link_dismissals',
  from: string,
  to: string,
  noteIds?: string[],
): Promise<string[]> => {
  const result = await query<{ note_id: string }>(
    tx,
    `UPDATE ${table} l SET entity_id = $2
      WHERE l.entity_type = 'person' AND l.entity_id = $1
        ${noteIds ? 'AND l.note_id = ANY($3::uuid[])' : ''}
        AND NOT EXISTS (
          SELECT 1 FROM ${table} x WHERE x.note_id = l.note_id AND x.entity_type = 'person' AND x.entity_id = $2)
      RETURNING l.note_id`,
    noteIds ? [from, to, noteIds] : [from, to],
  )
  return result.rows.map((row) => row.note_id)
}

/**
 * Moves everything of `sourceId` that points at a person onto `targetId`, except what the target
 * already has an equal of, which stays on the source; fills the target's empty fields from the
 * source; and deletes the source, recording all of it there so `restorePerson` can undo it.
 */
export const mergePeople = async (
  user: string,
  sourceId: string,
  targetId: string,
): Promise<PersonMergeOutcome> => {
  if (sourceId === targetId) throw new Error('A person cannot be merged into themselves')
  return withUserTransaction(user, async (tx) => {
    const locked = await query<PersonRecord>(
      tx,
      `SELECT ${PERSON_COLUMNS} FROM people WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE`,
      [[sourceId, targetId]],
    )
    const source = locked.rows.find((row) => row.id === sourceId)
    const target = locked.rows.find((row) => row.id === targetId)
    if (!source || source.deleted_at) return { status: 'source_not_found' }
    if (!target || target.deleted_at) return { status: 'target_not_found' }
    const ids = [sourceId, targetId]

    const activities = await query<{ activity_id: string }>(
      tx,
      `UPDATE activity_people ap SET person_id = $2
        WHERE ap.person_id = $1
          AND NOT EXISTS (SELECT 1 FROM activity_people x WHERE x.activity_id = ap.activity_id AND x.person_id = $2)
        RETURNING ap.activity_id`,
      ids,
    )
    // A link that stayed on the source means the target has its own on that activity: the record
    // that a rule added it stays behind too, or the target's link would stop reading as set by hand.
    const ruleRecords = await query<{ rule_id: string; activity_id: string }>(
      tx,
      `UPDATE rule_activity_people r SET person_id = $2
        WHERE r.person_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM rule_activity_people x
             WHERE x.rule_id = r.rule_id AND x.activity_id = r.activity_id AND x.person_id = $2)
          AND NOT (r.added AND EXISTS (
            SELECT 1 FROM activity_people s WHERE s.activity_id = r.activity_id AND s.person_id = $1))
        RETURNING r.rule_id, r.activity_id`,
      ids,
    )
    const rules = await query<{ id: string; had_target: boolean }>(
      tx,
      `SELECT id, ($2::uuid = ANY(output_people)) AS had_target FROM deduction_rules
        WHERE $1::uuid = ANY(output_people) ORDER BY id FOR UPDATE`,
      ids,
    )
    if (rules.rows.length > 0) {
      await query(
        tx,
        `UPDATE deduction_rules SET output_people = CASE
           WHEN $2::uuid = ANY(output_people) THEN array_remove(output_people, $1::uuid)
           ELSE array_replace(output_people, $1::uuid, $2::uuid) END
          WHERE id = ANY($3::uuid[])`,
        [...ids, rules.rows.map((row) => row.id)],
      )
    }
    const dates = await query<{ id: string }>(
      tx,
      `UPDATE person_dates d SET person_id = $2
        WHERE d.person_id = $1
          AND NOT EXISTS (
            SELECT 1 FROM person_dates x
             WHERE x.person_id = $2 AND x.kind = d.kind AND x.month = d.month AND x.day = d.day
               AND lower(x.label) = lower(d.label))
        RETURNING d.id`,
      ids,
    )
    const notes = await query<{ id: string }>(
      tx,
      `UPDATE notes SET entity_id = $2 WHERE entity_type = 'person' AND entity_id = $1 RETURNING id`,
      ids,
    )
    const linkNoteIds = await moveNoteRefs(tx, 'note_links', sourceId, targetId)
    const dismissalNoteIds = await moveNoteRefs(tx, 'note_link_dismissals', sourceId, targetId)

    const filled = mergeFill(source, target)
    const log: PersonMergeLog = {
      activity_ids: activities.rows.map((row) => row.activity_id),
      date_ids: dates.rows.map((row) => row.id),
      dismissal_note_ids: dismissalNoteIds,
      filled,
      link_note_ids: linkNoteIds,
      note_ids: notes.rows.map((row) => row.id),
      rule_activity: ruleRecords.rows.map((row) => [row.rule_id, row.activity_id]),
      rules: rules.rows,
    }
    await query(
      tx,
      `UPDATE people SET deleted_at = NOW(), merged_into = $2, merge_log = $3::jsonb WHERE id = $1`,
      [sourceId, targetId, JSON.stringify(log)],
    )
    const updated = await updateColumns(tx, targetId, fillAssignments(source, filled))
    return { log, source, status: 'merged', target: updated ?? target }
  })
}

export type PersonRestoreResult =
  | { status: 'restored' | 'live'; person: PersonRecord }
  | { status: 'not_found' }
  | { status: 'actor_taken'; person: PersonRecord; holder: PersonRecord }
  | { status: 'target_merged'; person: PersonRecord; target: PersonRecord; into: PersonRecord | null }

/** A reminder the merge filled goes with the birthday it filled, whatever the reminder holds since. */
const unfillBirthday = (target: PersonRecord, filled: PersonMergeLog['filled']): [string, unknown][] => {
  const out: [string, unknown][] = []
  const clearsBirth =
    filled.birth !== undefined &&
    target.birth_month === filled.birth.month &&
    target.birth_day === filled.birth.day &&
    target.birth_year === filled.birth.year
  if (clearsBirth) out.push(['birth_month', null], ['birth_day', null], ['birth_year', null])
  if (filled.birth_year !== undefined && target.birth_year === filled.birth_year) {
    out.push(['birth_year', null])
  }
  if (
    filled.birthday_notify_days_before !== undefined &&
    (clearsBirth || target.birthday_notify_days_before === filled.birthday_notify_days_before)
  ) {
    out.push(['birthday_notify_days_before', null])
  }
  return out
}

/** The target's fields to clear on an undo: those the merge filled that still hold what it put there. */
const unfillAssignments = (target: PersonRecord, filled: PersonMergeLog['filled']): [string, unknown][] => {
  const out: [string, unknown][] = []
  if (filled.relationship !== undefined && target.relationship === filled.relationship) {
    out.push(['relationship', null])
  }
  if (filled.pronouns !== undefined && target.pronouns === filled.pronouns) out.push(['pronouns', null])
  out.push(...unfillBirthday(target, filled))
  if (filled.actor_uri !== undefined && target.actor_uri === filled.actor_uri) {
    out.push(['actor_uri', null], ['actor_handle', null], ['actor_name', null], ['actor_icon', null])
    out.push(['actor_cached_at', null])
  }
  return out
}

const unmerge = async (tx: Queryable, person: PersonRecord, target: PersonRecord, log: PersonMergeLog) => {
  const ids = [person.id, target.id]
  await query(
    tx,
    `UPDATE activity_people ap SET person_id = $1
      WHERE ap.person_id = $2 AND ap.activity_id = ANY($3::uuid[])
        AND NOT EXISTS (SELECT 1 FROM activity_people x WHERE x.activity_id = ap.activity_id AND x.person_id = $1)`,
    [...ids, log.activity_ids],
  )
  await query(
    tx,
    `UPDATE rule_activity_people r SET person_id = $1
       FROM unnest($3::uuid[], $4::uuid[]) AS m(rule_id, activity_id)
      WHERE r.rule_id = m.rule_id AND r.activity_id = m.activity_id AND r.person_id = $2
        AND NOT EXISTS (
          SELECT 1 FROM rule_activity_people x
           WHERE x.rule_id = r.rule_id AND x.activity_id = r.activity_id AND x.person_id = $1)`,
    [
      ...ids,
      log.rule_activity.map(([ruleId]) => ruleId),
      log.rule_activity.map(([, activityId]) => activityId),
    ],
  )
  await query(
    tx,
    `UPDATE deduction_rules SET output_people = array_replace(output_people, $2::uuid, $1::uuid)
      WHERE id = ANY($3::uuid[]) AND $2::uuid = ANY(output_people) AND NOT ($1::uuid = ANY(output_people))`,
    [...ids, log.rules.filter((rule) => !rule.had_target).map((rule) => rule.id)],
  )
  await query(
    tx,
    `UPDATE deduction_rules SET output_people = array_append(output_people, $1::uuid)
      WHERE id = ANY($2::uuid[]) AND NOT ($1::uuid = ANY(COALESCE(output_people, '{}')))`,
    [person.id, log.rules.filter((rule) => rule.had_target).map((rule) => rule.id)],
  )
  await query(tx, 'UPDATE person_dates SET person_id = $1 WHERE person_id = $2 AND id = ANY($3::uuid[])', [
    ...ids,
    log.date_ids,
  ])
  await query(
    tx,
    `UPDATE notes SET entity_id = $1
      WHERE entity_type = 'person' AND entity_id = $2 AND id = ANY($3::uuid[])`,
    [...ids, log.note_ids],
  )
  await moveNoteRefs(tx, 'note_links', target.id, person.id, log.link_note_ids)
  await moveNoteRefs(tx, 'note_link_dismissals', target.id, person.id, log.dismissal_note_ids)
}

/** The live person holding `actorUri`, other than `releasing`, whose hold on it is about to go. */
const liveActorHolder = async (
  tx: Queryable,
  actorUri: string | null,
  releasing: string | null,
): Promise<PersonRecord | null> => {
  if (!actorUri) return null
  const holder = await query<PersonRecord>(
    tx,
    `SELECT ${PERSON_COLUMNS} FROM people
      WHERE actor_uri = $1 AND deleted_at IS NULL AND id IS DISTINCT FROM $2::uuid`,
    [actorUri, releasing],
  )
  return holder.rows[0] ?? null
}

const lockMergeTarget = async (
  tx: Queryable,
  person: PersonRecord,
  targetId: string,
  log: PersonMergeLog,
): Promise<
  | Extract<PersonRestoreResult, { status: 'target_merged' }>
  | { status: 'undo'; target: PersonRecord | undefined; unfill: [string, unknown][] }
> => {
  const locked = await query<PersonRecord>(
    tx,
    `SELECT ${PERSON_COLUMNS} FROM people WHERE id = $1 FOR UPDATE`,
    [targetId],
  )
  const target = locked.rows[0]
  if (target?.deleted_at && target.merged_into) {
    const into = await query<PersonRecord>(tx, `SELECT ${PERSON_COLUMNS} FROM people WHERE id = $1`, [
      target.merged_into,
    ])
    return { into: into.rows[0] ?? null, person, status: 'target_merged', target }
  }
  return { status: 'undo', target, unfill: target ? unfillAssignments(target, log.filled) : [] }
}

/**
 * A live one is answered as it is. Refused while another live profile holds the same actor. A
 * person merged into another takes back what the merge moved and is still on that person, and the
 * fields it filled there that still hold what it put; refused while that person has itself been
 * merged away since, so a chain is undone newest first.
 */
export const restorePerson = async (user: string, id: string): Promise<PersonRestoreResult> =>
  withUserTransaction(user, async (tx) => {
    const found = await query<PersonRecord & { merge_log: PersonMergeLog | null }>(
      tx,
      `SELECT ${PERSON_COLUMNS}, merge_log FROM people WHERE id = $1 FOR UPDATE`,
      [id],
    )
    const row = found.rows[0]
    if (!row) return { status: 'not_found' }
    const { merge_log: log, ...person } = row
    if (!person.deleted_at) return { person, status: 'live' }

    const undo = log && person.merged_into ? await lockMergeTarget(tx, person, person.merged_into, log) : null
    if (undo?.status === 'target_merged') return undo
    const target = undo?.target
    const unfill = undo?.unfill ?? []

    const releasing = target && unfill.some(([column]) => column === 'actor_uri') ? target.id : null
    const holder = await liveActorHolder(tx, person.actor_uri, releasing)
    if (holder) return { holder, person, status: 'actor_taken' }

    if (target && log) {
      await updateColumns(tx, target.id, unfill)
      await unmerge(tx, person, target, log)
    }
    const restored = await query<PersonRecord>(
      tx,
      `UPDATE people SET deleted_at = NULL, merged_into = NULL, merge_log = NULL WHERE id = $1
       RETURNING ${PERSON_COLUMNS}`,
      [id],
    )
    return { person: restored.rows[0]!, status: 'restored' }
  })

const purgeIn = async (tx: Queryable, ids: string[]): Promise<number> => {
  if (ids.length === 0) return 0
  await deleteNotesForEntitiesIn(tx, 'person', ids)
  await deleteNoteLinksOfTarget(tx, 'person', ids)
  const result = await query(tx, 'DELETE FROM people WHERE id = ANY($1::uuid[])', [ids])
  return result.rowCount ?? 0
}

/** Removes a person for good, deleted or not, with their dates, notes, activity links and journal links. */
export const purgePerson = async (user: string, id: string): Promise<boolean> =>
  withUserTransaction(user, async (tx) => (await purgeIn(tx, [id])) > 0)

/** Removes for good the people deleted more than `retentionDays` ago. Returns how many. */
export const pruneDeletedPeople = async (user: string, retentionDays: number): Promise<number> =>
  withUserTransaction(user, async (tx) => {
    const due = await query<{ id: string }>(
      tx,
      `SELECT id FROM people WHERE deleted_at < NOW() - make_interval(days => $1::int)`,
      [retentionDays],
    )
    return purgeIn(
      tx,
      due.rows.map((row) => row.id),
    )
  })

export const listPersonDates = async (
  user: string | Queryable,
  personId: string,
  options: { for_update?: boolean } = {},
): Promise<PersonDateRecord[]> => {
  const result = await query<PersonDateRecord>(
    user,
    `SELECT ${PERSON_DATE_COLUMNS} FROM person_dates WHERE person_id = $1 ORDER BY month, day, created_at, id
     ${options.for_update ? 'FOR UPDATE' : ''}`,
    [personId],
  )
  return result.rows
}

export const getPersonDate = async (
  user: string,
  personId: string,
  dateId: string,
): Promise<PersonDateRecord | null> => {
  const result = await query<PersonDateRecord>(
    user,
    `SELECT ${PERSON_DATE_COLUMNS} FROM person_dates WHERE id = $1 AND person_id = $2`,
    [dateId, personId],
  )
  return result.rows[0] ?? null
}

export const insertPersonDate = async (
  user: string | Queryable,
  personId: string,
  input: PersonDateInsert,
): Promise<PersonDateRecord> => {
  const result = await query<PersonDateRecord>(
    user,
    `INSERT INTO person_dates (person_id, label, kind, month, day, year, notify_days_before)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING ${PERSON_DATE_COLUMNS}`,
    [
      personId,
      input.label,
      input.kind,
      input.month,
      input.day,
      input.year ?? null,
      input.notify_days_before ?? null,
    ],
  )
  return result.rows[0]!
}

/** Null when the person has no such date. */
export const updatePersonDate = async (
  user: string | Queryable,
  personId: string,
  dateId: string,
  fields: PersonDateFields,
): Promise<PersonDateRecord | null> => {
  const columns = ['label', 'kind', 'month', 'day', 'year', 'notify_days_before'] as const
  const assignments = columns.filter((column) => fields[column] !== undefined)
  const sets = [...assignments.map((column, i) => `${column} = $${i + 3}`), 'updated_at = NOW()']
  const result = await query<PersonDateRecord>(
    user,
    `UPDATE person_dates SET ${sets.join(', ')} WHERE id = $1 AND person_id = $2 RETURNING ${PERSON_DATE_COLUMNS}`,
    [dateId, personId, ...assignments.map((column) => fields[column])],
  )
  return result.rows[0] ?? null
}

export const deletePersonDate = async (
  user: string | Queryable,
  personId: string,
  dateId: string,
): Promise<boolean> => {
  const result = await query(user, 'DELETE FROM person_dates WHERE id = $1 AND person_id = $2', [
    dateId,
    personId,
  ])
  return (result.rowCount ?? 0) > 0
}

/** Every date and birthday of the live, non-archived people. */
export const listImportantDateSources = async (user: string): Promise<ImportantDateSource[]> => {
  const result = await query<ImportantDateSource>(
    user,
    `SELECT p.id AS person_id, p.name AS person_name, d.id AS date_id, d.label, d.kind,
            d.month, d.day, d.year, d.notify_days_before
       FROM person_dates d JOIN people p ON p.id = d.person_id
      WHERE p.deleted_at IS NULL AND NOT p.archived
     UNION ALL
     SELECT id, name, NULL, NULL, 'birthday', birth_month, birth_day, birth_year, birthday_notify_days_before
       FROM people
      WHERE deleted_at IS NULL AND NOT archived AND birth_month IS NOT NULL AND birth_day IS NOT NULL`,
  )
  return result.rows
}

/** The live people linked to each of `activityIds`, by name. */
export const getPeopleForActivities = async (
  user: string,
  activityIds: string[],
): Promise<Map<string, ActivityPersonRef[]>> => {
  const out = new Map<string, ActivityPersonRef[]>()
  if (activityIds.length === 0) return out
  const result = await query<{ activity_id: string; id: string; name: string }>(
    user,
    `SELECT ap.activity_id, p.id, p.name
       FROM activity_people ap JOIN people p ON p.id = ap.person_id
      WHERE ap.activity_id = ANY($1::uuid[]) AND p.deleted_at IS NULL
      ORDER BY lower(p.name), p.id`,
    [activityIds],
  )
  for (const row of result.rows) {
    const list = out.get(row.activity_id) ?? []
    list.push({ id: row.id, name: row.name })
    out.set(row.activity_id, list)
  }
  return out
}

export interface BreakdownPerson {
  id: string
  name: string
  created_at: Date
}

export const listPeopleNamed = async (user: string, names: string[]): Promise<BreakdownPerson[]> => {
  if (names.length === 0) return []
  const result = await query<BreakdownPerson>(
    user,
    'SELECT id, name, created_at FROM people WHERE deleted_at IS NULL AND name = ANY($1::text[])',
    [names],
  )
  return result.rows
}

/**
 * A LATERAL join giving `ppl.person_id`, `ppl.person_name` and `ppl.person_created_at` for each live
 * person linked to any row of the activity group of row `alias` (see `activityGroupRowsSql`): one
 * joined row per person, however many rows of the group carry the link, or one row of NULLs when
 * there is none.
 */
export const activityPeopleLateralSql = (alias: string): string => `
  LEFT JOIN LATERAL (
    WITH RECURSIVE targets AS (SELECT ${alias}.id AS id), ${activityGroupRowsSql('targets')}
    SELECT p.id AS person_id, p.name AS person_name, p.created_at AS person_created_at
      FROM (
        -- OFFSET 0 keeps this an index lookup per group row: the planner takes the group for ~400 rows
        -- and would otherwise hash all of activity_people once per activity row.
        SELECT DISTINCT ap.person_id FROM group_rows g
         CROSS JOIN LATERAL (
           SELECT x.person_id FROM activity_people x WHERE x.activity_id = g.row_id OFFSET 0
         ) ap
      ) linked
      JOIN people p ON p.id = linked.person_id AND p.deleted_at IS NULL
  ) ppl ON true`

/**
 * Two CTEs, `group_walk` and `group_rows`, for the ids in `targets` (a relation with an `id`
 * column): `group_rows(target_id, row_id)` is every live row the user sees as one activity with the
 * target, the transitive closure over supersession (`superseded_by`) and override
 * (`activity_override_targets`) links, followed in both directions. The walk steps only onto live
 * rows, so a soft-deleted override does not join its former targets; the target itself may be
 * deleted and still finds its live neighbours. From any live member the set is the same. The
 * caller's `WITH` must be `WITH RECURSIVE`.
 */
export const activityGroupRowsSql = (targets: string): string => `
  group_walk(target_id, row_id) AS (
    SELECT t.id, t.id FROM ${targets} t
    UNION
    SELECT w.target_id, n.id FROM group_walk w
    CROSS JOIN LATERAL (
      SELECT a.superseded_by AS id FROM activities a WHERE a.id = w.row_id AND a.superseded_by IS NOT NULL
      UNION ALL SELECT s.id FROM activities s WHERE s.superseded_by = w.row_id
      UNION ALL SELECT ot.override_id FROM activity_override_targets ot WHERE ot.target_id = w.row_id
      UNION ALL SELECT ot.target_id FROM activity_override_targets ot WHERE ot.override_id = w.row_id
    ) n
    JOIN activities live ON live.id = n.id AND live.deleted_at IS NULL
  ),
  group_rows AS (
    SELECT g.target_id, g.row_id FROM group_walk g
    JOIN activities live ON live.id = g.row_id AND live.deleted_at IS NULL
  )`

/**
 * Runs a read that goes through `activityGroupRowsSql` with JIT off. The planner estimates the
 * recursive walk at ~400 rows per start row where there are one or two, and the inflated cost
 * switches JIT compilation on, which takes longer than the query itself.
 */
export const queryActivityGroups = <T extends QueryResultRow = QueryResultRow>(
  user: string,
  sql: string,
  params: unknown[],
) =>
  withUserTransaction(user, async (tx) => {
    await query(tx, 'SET LOCAL jit = off')
    return query<T>(tx, sql, params)
  })

/** Every live row the user sees as one activity with `activityId` (see `activityGroupRowsSql`). */
export const listActivityGroupRowIds = async (
  tx: Queryable | string,
  activityId: string,
): Promise<string[]> => {
  const result = await query<{ row_id: string }>(
    tx,
    `WITH RECURSIVE targets AS (SELECT $1::uuid AS id), ${activityGroupRowsSql('targets')}
     SELECT row_id FROM group_rows ORDER BY row_id`,
    [activityId],
  )
  return result.rows.map((row) => row.row_id)
}

/** The live people of the activity group of each of `activityIds`, each once, oldest first. */
export const getPeopleForActivityGroups = async (
  user: string,
  activityIds: string[],
): Promise<Map<string, BreakdownPerson[]>> => {
  const out = new Map<string, BreakdownPerson[]>()
  if (activityIds.length === 0) return out
  const result = await queryActivityGroups<{
    activity_id: string
    person_id: string
    person_name: string
    person_created_at: Date
  }>(
    user,
    `WITH RECURSIVE targets AS (SELECT DISTINCT unnest($1::uuid[]) AS id), ${activityGroupRowsSql('targets')}
     SELECT DISTINCT g.target_id AS activity_id, p.id AS person_id, p.name AS person_name,
            p.created_at AS person_created_at
       FROM group_rows g
       JOIN activity_people ap ON ap.activity_id = g.row_id
       JOIN people p ON p.id = ap.person_id AND p.deleted_at IS NULL
      ORDER BY person_created_at, person_id`,
    [activityIds],
  )
  for (const row of result.rows) {
    out.getOrInsert(row.activity_id, []).push({
      created_at: row.person_created_at,
      id: row.person_id,
      name: row.person_name,
    })
  }
  return out
}

/**
 * Links `personIds` to `activityId` as its whole set, and drops the links of `clearIds` (the
 * other rows of its merge group, so the set read back is exactly the one given). A person a rule
 * added who is not in the set is taken off by hand, so the rule's record stops saying it added them:
 * putting them back by hand later reads as set by hand. A person taken off with no record for a rule
 * that names them (one linked before records existed) gets one, so that rule does not add them back.
 */
export const setActivityPeople = async (
  user: string,
  activityId: string,
  personIds: string[],
  clearIds: string[] = [],
): Promise<void> =>
  withUserTransaction(user, (tx) => replaceActivityPeopleIn(tx, activityId, personIds, clearIds))

/**
 * `setActivityPeople` on `writeId`, clearing the other rows of the group `memberId` is in, with the
 * group read in the same transaction as the write.
 */
export const setActivityGroupPeople = async (
  user: string,
  memberId: string,
  writeId: string,
  personIds: string[],
): Promise<void> =>
  withUserTransaction(user, async (tx) => {
    const groupIds = await listActivityGroupRowIds(tx, memberId)
    await replaceActivityPeopleIn(
      tx,
      writeId,
      personIds,
      groupIds.filter((rowId) => rowId !== writeId),
    )
  })

const replaceActivityPeopleIn = async (
  tx: Queryable,
  activityId: string,
  personIds: string[],
  clearIds: string[],
) => {
  const rowIds = [activityId, ...clearIds]
  await query(
    tx,
    `INSERT INTO rule_activity_people (rule_id, activity_id, person_id, added)
     SELECT DISTINCT r.id, $3::uuid, ap.person_id, false
       FROM activity_people ap JOIN deduction_rules r ON ap.person_id = ANY(r.output_people)
      WHERE ap.activity_id = ANY($1::uuid[]) AND NOT (ap.person_id = ANY($2::uuid[]))
        AND NOT EXISTS (
          SELECT 1 FROM rule_activity_people x
           WHERE x.rule_id = r.id AND x.person_id = ap.person_id AND x.activity_id = ANY($1::uuid[]))
     ON CONFLICT DO NOTHING`,
    [rowIds, personIds, activityId],
  )
  await query(tx, 'DELETE FROM activity_people WHERE activity_id = ANY($1::uuid[])', [rowIds])
  await query(
    tx,
    `UPDATE rule_activity_people SET added = false
      WHERE activity_id = ANY($1::uuid[]) AND added AND NOT (person_id = ANY($2::uuid[]))`,
    [rowIds, personIds],
  )
  await addActivityPeopleIn(tx, activityId, personIds)
}

const addActivityPeopleIn = async (tx: Queryable | string, activityId: string, personIds: string[]) => {
  if (personIds.length === 0) return
  await query(
    tx,
    `INSERT INTO activity_people (activity_id, person_id)
     SELECT $1, unnest($2::uuid[]) ON CONFLICT DO NOTHING`,
    [activityId, personIds],
  )
}

export const addActivityPeople = async (
  user: string,
  activityId: string,
  personIds: string[],
): Promise<void> => addActivityPeopleIn(user, activityId, personIds)

/** Gives `targetId` the union of the links of `sourceIds`; the sources keep theirs. */
export const copyActivityPeopleIn = async (
  tx: Queryable,
  sourceIds: string[],
  targetId: string,
): Promise<void> => {
  if (sourceIds.length === 0) return
  await query(
    tx,
    `INSERT INTO activity_people (activity_id, person_id)
     SELECT $1, person_id FROM activity_people WHERE activity_id = ANY($2::uuid[])
     ON CONFLICT DO NOTHING`,
    [targetId, sourceIds],
  )
}

export interface PersonActivityFilter {
  types?: string[]
  start?: Date
  end?: Date
}

/** A position in a person's activities: the start in epoch microseconds (exact, unlike a Date) and the id. */
export interface PersonActivityCursor {
  start_us: string
  id: string
}

export interface PersonActivityGroup extends PersonActivityCursor {
  activity_type: string
}

/**
 * The person's activities as activity groups (see `activityGroupRowsSql`), one row per group: the
 * group's representative, chosen by an order that depends only on the group's rows (unsuperseded
 * first, then an override, then the earliest start, then the id), so every member of the group
 * picks the same one and the activity counts once whichever of its rows carry the link.
 */
const personActivityGroupsSql = (filter: PersonActivityFilter, params: unknown[]): string => {
  const clauses: string[] = []
  if (filter.types) {
    params.push(filter.types)
    clauses.push(`g.activity_type = ANY($${params.length}::text[])`)
  }
  if (filter.start) {
    params.push(filter.start)
    clauses.push(`g.start_time >= $${params.length}`)
  }
  if (filter.end) {
    params.push(filter.end)
    clauses.push(`g.start_time <= $${params.length}`)
  }
  return `WITH RECURSIVE targets AS (
      SELECT DISTINCT ap.activity_id AS id
        FROM activity_people ap
        JOIN activities a ON a.id = ap.activity_id AND a.deleted_at IS NULL
       WHERE ap.person_id = $1
    ), ${activityGroupRowsSql('targets')},
    representatives AS (
      SELECT DISTINCT ON (g.target_id) g.target_id, r.id
        FROM group_rows g JOIN activities r ON r.id = g.row_id
       ORDER BY g.target_id, (r.superseded_by IS NULL) DESC,
                EXISTS (SELECT 1 FROM activity_override_targets ot WHERE ot.override_id = r.id) DESC,
                r.start_time, r.id
    ), group_ids AS (
      SELECT DISTINCT id FROM representatives
    ), groups AS (
      SELECT g.id, g.activity_type, (extract(epoch FROM g.start_time) * 1000000)::bigint AS start_us
        FROM group_ids JOIN activities g ON g.id = group_ids.id
       ${clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''}
    )`
}

/** A page of the person's activity groups, newest first, after `before` when given. */
export const listPersonActivityGroups = async (
  user: string,
  personId: string,
  filter: PersonActivityFilter,
  page: { before?: PersonActivityCursor; limit: number },
): Promise<PersonActivityGroup[]> => {
  const params: unknown[] = [personId]
  const groups = personActivityGroupsSql(filter, params)
  let after = ''
  if (page.before) {
    params.push(page.before.start_us, page.before.id)
    after = `WHERE (start_us, id) < ($${params.length - 1}::bigint, $${params.length}::uuid)`
  }
  params.push(page.limit)
  const result = await queryActivityGroups<PersonActivityGroup>(
    user,
    `${groups}
     SELECT id, activity_type, start_us::text AS start_us FROM groups ${after}
      ORDER BY start_us DESC, id DESC
      LIMIT $${params.length}`,
    params,
  )
  return result.rows
}

export const countPersonActivityGroups = async (
  user: string,
  personId: string,
  filter: PersonActivityFilter,
): Promise<number> => {
  const params: unknown[] = [personId]
  const result = await queryActivityGroups<{ count: number }>(
    user,
    `${personActivityGroupsSql(filter, params)} SELECT COUNT(*)::int AS count FROM groups`,
    params,
  )
  return result.rows[0]!.count
}

/** The person's activity groups counted by type, most frequent first. */
export const countPersonActivityGroupsByType = async (
  user: string,
  personId: string,
): Promise<{ activity_type: string; count: number }[]> => {
  const params: unknown[] = [personId]
  const result = await queryActivityGroups<{ activity_type: string; count: number }>(
    user,
    `${personActivityGroupsSql({}, params)}
     SELECT activity_type, COUNT(*)::int AS count FROM groups
      GROUP BY activity_type ORDER BY count DESC, activity_type`,
    params,
  )
  return result.rows
}

/** The live rows of the activity group of each of `groupIds` (see `activityGroupRowsSql`), by start. */
export const listActivityGroupMembers = async (
  user: string,
  groupIds: string[],
): Promise<Map<string, Activity[]>> => {
  const out = new Map<string, Activity[]>()
  if (groupIds.length === 0) return out
  const result = await queryActivityGroups(
    user,
    `WITH RECURSIVE targets AS (SELECT DISTINCT unnest($1::uuid[]) AS id), ${activityGroupRowsSql('targets')}
     SELECT g.target_id AS group_id, ${activityColumns('a')}
       FROM group_rows g JOIN activities a ON a.id = g.row_id
      ORDER BY a.start_time`,
    [groupIds],
  )
  for (const row of result.rows) out.getOrInsert(row.group_id as string, []).push(mapActivityRow(row))
  return out
}

/**
 * Those of `activityIds` whose activity group (see `activityGroupRowsSql`) has a live row linked to the person: the
 * same definition as the person page's list and count.
 */
export const listLinkedActivityIds = async (
  user: string,
  personId: string,
  activityIds: string[],
): Promise<string[]> => {
  if (activityIds.length === 0) return []
  const result = await queryActivityGroups<{ id: string }>(
    user,
    `WITH RECURSIVE targets AS (SELECT DISTINCT unnest($2::uuid[]) AS id), ${activityGroupRowsSql('targets')}
     SELECT DISTINCT g.target_id AS id
       FROM group_rows g
       JOIN activity_people ap ON ap.activity_id = g.row_id AND ap.person_id = $1`,
    [personId, activityIds],
  )
  return result.rows.map((row) => row.id)
}

export interface TimeInterval {
  start_time: Date
  end_time: Date
}

/**
 * The live activities with an end that overlap [start, end) and have a live person linked (`personId`
 * when given, else anyone).
 */
export const listActivityIntervalsWithPeople = async (
  user: string,
  start: Date,
  end: Date,
  personId?: string,
): Promise<TimeInterval[]> => {
  const result = await query<TimeInterval>(
    user,
    `SELECT a.start_time, a.end_time FROM activities a
      WHERE a.deleted_at IS NULL AND a.end_time IS NOT NULL
        AND a.end_time > $1 AND a.start_time < $2
        AND EXISTS (
          SELECT 1 FROM activity_people ap JOIN people p ON p.id = ap.person_id
           WHERE ap.activity_id = a.id AND p.deleted_at IS NULL AND ($3::uuid IS NULL OR p.id = $3::uuid)
        )
      ORDER BY a.start_time`,
    [start, end, personId ?? null],
  )
  return result.rows
}

/** Live, non-archived people with at least one live activity linked, by name. */
export const listPeopleWithActivities = async (user: string): Promise<ActivityPersonRef[]> => {
  const result = await query<ActivityPersonRef>(
    user,
    `SELECT p.id, p.name FROM people p
      WHERE p.deleted_at IS NULL AND NOT p.archived
        AND EXISTS (
          SELECT 1 FROM activity_people ap JOIN activities a ON a.id = ap.activity_id
           WHERE ap.person_id = p.id AND a.deleted_at IS NULL
        )
      ORDER BY lower(p.name), p.id`,
  )
  return result.rows
}

export interface ActorPresentationRow {
  actor_uri: string
  handle: string | null
  display_name: string | null
  avatar_url: string | null
}

export interface FollowPresentationRow extends ActorPresentationRow {
  accepted: boolean
}

/** The user's (non-tag) follow rows and newest timeline presentation for each of `actorUris`. */
export const listActorPresentations = async (
  user: string,
  actorUris: string[],
): Promise<{ following: FollowPresentationRow[]; timeline: ActorPresentationRow[] }> => {
  if (actorUris.length === 0) return { following: [], timeline: [] }
  const [following, timeline] = await Promise.all([
    query<FollowPresentationRow>(
      user,
      `SELECT actor_uri, handle, display_name, avatar_url, accepted FROM feed_following
        WHERE actor_uri = ANY($1::text[]) AND tag IS NULL`,
      [actorUris],
    ),
    query<ActorPresentationRow>(
      user,
      `SELECT DISTINCT ON (actor_uri) actor_uri, handle, display_name, avatar_url FROM timeline_entry
        WHERE actor_uri = ANY($1::text[])
        ORDER BY actor_uri, received_at DESC`,
      [actorUris],
    ),
  ])
  return { following: following.rows, timeline: timeline.rows }
}
