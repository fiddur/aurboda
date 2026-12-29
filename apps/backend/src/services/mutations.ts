import type {
  ActivityType,
  CustomMetricDefinition,
  DataSchemaDefinition,
  DataSource,
  StoredMetricCatalog,
  StoredMetricCatalogEntry,
} from '@aurboda/api-spec'

import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'

import type { Activity, MergedActivity } from '../db/types.ts'
import type { ActivityNotifier } from './deduction-queue.ts'

import { blendGroupData, dataConflicts, mergeOverlappingActivities } from '../db/activities/merge.ts'
import {
  activityTypeExists,
  addActivityPeople,
  setActivityGroupPeople,
  checkActivityConflict,
  deleteActivity as dbDeleteActivity,
  fetchCategoryMap,
  findMergeableActivity,
  getActivityById as dbGetActivityById,
  getActivitySourcesByIds,
  getActivityTypeDefinition,
  getOverrideForActivity,
  getUserNotesJoined,
  insertMergedActivity as dbInsertMergedActivity,
  insertOverride as dbInsertOverride,
  materializeSuperseded,
  replaceUserNotes,
  updateActivity as dbUpdateActivity,
  upsertActivity as dbUpsertActivity,
  deleteHealthBridgeStreamSamplesAt,
  deleteTimeSeriesMetric,
  deleteTimeSeriesPoint,
  enqueueOutboundSync,
  enqueueOutboundSyncDeletes,
  ensureActivityType,
  findHcRecordId,
  findSameInstantManualActivities,
  getSourceFilter,
  insertTimeSeries,
  type TimeSeriesPoint,
} from '../db/index.ts'
import {
  activityTypeToHealthConnectType,
  isHealthConnectSyncableActivity,
  isHealthConnectSyncableMetric,
  metricToHealthConnectType,
} from '../schema.ts'
import { activityPeopleError, type Refusal } from './activity-people.ts'
import { activityPlanIdError } from './activity-plan-id.ts'
import {
  catalogVariantHint,
  getCatalogActivityType,
  loadActivityTypeCatalog,
} from './activity-type-catalog.ts'
import { APPLE_HEALTH_SOURCE } from './archive-imports/apple-health-export.ts'
import { auditError } from './audit-log.ts'
import {
  type DeleteMetricDataResult,
  type DeleteMetricResult,
  getCustomMetrics,
  writeWithCatalogAdoption,
} from './custom-metrics.ts'
import { validateActivityData } from './data-schema-validation.ts'
import { aliasActivityData } from './item-value-aliases.ts'
import { applyItemValueKeysForWrite, storeItemValueMappings } from './item-value-identities.ts'
import { catalogMetricDefinition, loadMetricCatalog } from './metric-catalog.ts'
import {
  computedMetricDeleteError,
  computedMetricWriteError,
  resolveMetricForWrite,
  validateCustomMetricRange,
  valueForWrite,
} from './metric-resolution.ts'
import { syncNoteTimesForEntity } from './notes.ts'
import { reanalyseActivities, reanalyseOverrideTargets } from './track-analyse.ts'
import { markWorkoutHoursDirty } from './training-load/dirty.ts'

export interface AddMetricInput {
  metric: string
  value: number
  time: Date
  unit?: string
}

export interface AddMetricResult {
  success: boolean
  error?: string
  metric: string
  value: number
  unit: string
  time: string
  entity_id?: string
}

export interface AddActivityInput {
  /** Client-chosen id: a create retried with it answers the activity already stored under it. */
  id?: string
  activity_type: ActivityType
  start_time: Date
  end_time?: Date
  title?: string
  notes?: string
  data?: Record<string, unknown>
  external_id?: string
  merge_span?: number
  source?: DataSource
  /** IDs of live people; added to the activity's people. */
  people?: string[]
}

export interface AddActivityResult extends Omit<Refusal, 'error_code'> {
  error_code?: Refusal['error_code'] | 'activity_deleted'
  success: boolean
  id?: string
  activity_type?: ActivityType
  start_time?: string
  end_time?: string
  title?: string
}

export interface BulkMetricItem {
  metric: string
  value: number
  time: Date
  source?: string
  unit?: string
}

export interface BulkMetricError {
  index: number
  error: string
}

export interface BulkAddMetricsResult {
  success: boolean
  inserted: number
  errors: BulkMetricError[]
}

export interface DeleteActivityResult {
  success: boolean
  deleted: boolean
  id: string
}

export interface UpdateActivityInput {
  activity_type?: ActivityType
  start_time?: Date
  end_time?: Date | null
  title?: string
  notes?: string
  data?: Record<string, unknown>
  /**
   * Multi-target override (#735): when the PATCH targets a synced activity
   * from a merged view, the caller passes the full list of source ids the
   * new override should claim. Includes `id` itself. When omitted, defaults
   * to `[id]` (single-target case).
   */
  override_target_ids?: string[]
  /** Replaces the activity's people; [] clears them. */
  people?: string[]
}

export interface UpdateActivityResult extends Refusal {
  success: boolean
  id?: string
  activity_type?: ActivityType
  start_time?: string
  end_time?: string
  title?: string
}

const healthConnectEntityId = (metric: string, time: string): string => `${metric}|${time}`

/** Enqueues the Health Connect insert of a point of a syncable metric; best-effort, it never throws. */
export const enqueueMetricOutboundSync = async (
  user: string,
  point: { metric: string; time: string; unit: string; value: number },
): Promise<void> => {
  try {
    if (!isHealthConnectSyncableMetric(point.metric)) return
    const hcRecordType = metricToHealthConnectType[point.metric as keyof typeof metricToHealthConnectType]
    if (!hcRecordType) return
    await enqueueOutboundSync(user, {
      entity_id: healthConnectEntityId(point.metric, point.time),
      entity_type: 'time_series',
      hc_record_type: hcRecordType,
      operation: 'insert',
      payload: point,
    })
  } catch (err) {
    auditError(user, 'data', 'Failed to enqueue outbound sync for metric', { error: String(err) })
  }
}

/**
 * Takes the points back off Health Connect: a point the phone wrote gets a queued delete, one still
 * waiting to be written is dropped from the queue. Best-effort, it never throws.
 */
export const enqueueMetricOutboundDelete = async (
  user: string,
  points: readonly { metric: string; time: string | Date }[],
): Promise<void> => {
  try {
    const items = points.flatMap(({ metric, time }) => {
      const hcRecordType = metricToHealthConnectType[metric as keyof typeof metricToHealthConnectType]
      if (!hcRecordType) return []
      const iso = typeof time === 'string' ? new Date(time).toISOString() : time.toISOString()
      return [{ entity_id: healthConnectEntityId(metric, iso), hc_record_type: hcRecordType }]
    })
    if (items.length === 0) return
    await enqueueOutboundSyncDeletes(user, 'time_series', items)
  } catch (err) {
    auditError(user, 'data', 'Failed to enqueue outbound sync delete for metric', { error: String(err) })
  }
}

/**
 * The sources whose points Aurboda itself queues for Health Connect. The queue's entity id has no
 * source, so deleting another source's point at the same instant must not take Aurboda's record.
 */
const OUTBOUND_SOURCES: ReadonlySet<string> = new Set(['aurboda', 'aurboda_gap_fill', 'check_in'])

/** What follows a soft-deleted measurement outside `time_series`: its Health Connect record and bridge samples. */
export const releaseDeletedMeasurement = async (
  user: string,
  { metric, source, time }: { metric: string; source: string; time: Date },
): Promise<void> => {
  if (OUTBOUND_SOURCES.has(source)) await enqueueMetricOutboundDelete(user, [{ metric, time }])
  if (source === APPLE_HEALTH_SOURCE) await deleteHealthBridgeStreamSamplesAt(user, metric, time)
}

/** Soft-deletes one measurement by metric, time and source. */
export async function deleteMetric(
  user: string,
  metric: string,
  time: Date,
  source: string,
): Promise<DeleteMetricResult> {
  const computedError = computedMetricDeleteError(metric)
  if (computedError) {
    return { deleted: false, error: computedError, metric, success: false, time: time.toISOString() }
  }
  const deleted = await deleteTimeSeriesPoint(user, metric, time, source)
  if (deleted) await releaseDeletedMeasurement(user, { metric, source, time })

  return {
    deleted,
    metric,
    success: deleted,
    time: time.toISOString(),
  }
}

/** Soft-deletes all user-created measurements of a metric. */
export async function deleteMetricData(user: string, metric: string): Promise<DeleteMetricDataResult> {
  const computedError = computedMetricDeleteError(metric)
  if (computedError) return { deleted_count: 0, error: computedError, metric, success: false }
  const deleted = await deleteTimeSeriesMetric(user, metric)
  await enqueueMetricOutboundDelete(
    user,
    deleted.filter(({ source }) => OUTBOUND_SOURCES.has(source)).map(({ time }) => ({ metric, time })),
  )

  return {
    deleted_count: deleted.length,
    metric,
    success: true,
  }
}

export async function addMetric(
  user: string,
  input: AddMetricInput,
  catalog: StoredMetricCatalog = loadMetricCatalog(),
): Promise<AddMetricResult> {
  const customMetrics = await getCustomMetrics(user)
  const time = input.time.toISOString()
  const refuse = (error: string, metric = input.metric, unit = ''): AddMetricResult => ({
    error,
    metric,
    success: false,
    time,
    unit,
    value: input.value,
  })

  const resolved = resolveMetricForWrite(input.metric, customMetrics, catalog)
  if (!resolved) {
    return refuse(`Invalid metric "${input.metric}". Not a built-in or registered custom metric.`)
  }
  const { metric, unit } = resolved
  const computedError = computedMetricWriteError(metric)
  if (computedError) return refuse(computedError, metric, unit)

  const converted = valueForWrite(resolved, input.value, input.unit)
  if ('error' in converted) return refuse(converted.error, metric, unit)
  const { value } = converted

  const rangeError = validateCustomMetricRange(customMetrics, metric, value)
  if (rangeError) return refuse(rangeError, metric, unit)

  const adopt = resolved.adopt && resolved.entry ? [catalogMetricDefinition(resolved.entry)] : []
  const written = await writeWithCatalogAdoption(user, adopt, (tx) =>
    insertTimeSeries(tx, [{ metric, source: 'aurboda', time: input.time, unit, value }], {
      revive_deleted: true,
    }),
  )
  if ('error' in written) return refuse(written.error, metric, unit)

  await enqueueMetricOutboundSync(user, { metric, time, unit, value })

  return { entity_id: `${time}|${metric}|aurboda`, metric, success: true, time, unit, value }
}

type PreparedBulkItem = { error: string } | { adopt?: StoredMetricCatalogEntry; point: TimeSeriesPoint }

const prepareBulkItem = (
  item: BulkMetricItem,
  customMetrics: CustomMetricDefinition[],
  catalog: StoredMetricCatalog,
  defaultSource: DataSource,
): PreparedBulkItem => {
  const resolved = resolveMetricForWrite(item.metric, customMetrics, catalog)
  if (!resolved) return { error: `Invalid metric "${item.metric}"` }
  const computedError = computedMetricWriteError(resolved.metric)
  if (computedError) return { error: computedError }

  const converted = valueForWrite(resolved, item.value, item.unit)
  if ('error' in converted) return converted

  const rangeError = validateCustomMetricRange(customMetrics, resolved.metric, converted.value)
  if (rangeError) return { error: rangeError }

  const source: DataSource = (item.source as DataSource) ?? defaultSource

  // Cumulative/derived metrics (steps, calories, …) are only read back from a
  // restricted set of sources. Writing one from any other source would store a
  // row that no query path returns — reject it rather than report a phantom
  // insert (#802).
  const sourceFilter = getSourceFilter(resolved.metric)
  if (sourceFilter !== null && !sourceFilter.includes(source)) {
    return {
      error: `Metric "${resolved.metric}" is cumulative/derived and is only queryable from source(s) [${sourceFilter.join(', ')}]; got "${source}". Omit source to use the default, or use an allowed source.`,
    }
  }

  return {
    ...(resolved.adopt && resolved.entry ? { adopt: resolved.entry } : {}),
    point: { metric: resolved.metric, source, time: item.time, unit: resolved.unit, value: converted.value },
  }
}

/**
 * Skips outbound Health Connect sync for bulk imports (historical data), unless `outboundSync` asks
 * for it, as a check-in does for the points it logs.
 */
export async function bulkAddMetrics(
  user: string,
  items: BulkMetricItem[],
  defaultSource?: string,
  catalog: StoredMetricCatalog = loadMetricCatalog(),
  options: { outboundSync?: boolean } = {},
): Promise<BulkAddMetricsResult> {
  const customMetrics = [...(await getCustomMetrics(user))]

  const errors: BulkMetricError[] = []
  const validPoints: Array<{ index: number; point: TimeSeriesPoint }> = []
  const toAdopt: CustomMetricDefinition[] = []
  const resolvedDefaultSource: DataSource = (defaultSource as DataSource) ?? 'aurboda'

  for (const [index, item] of items.entries()) {
    const prepared = prepareBulkItem(item, customMetrics, catalog, resolvedDefaultSource)
    if ('error' in prepared) {
      errors.push({ error: prepared.error, index })
      continue
    }
    if (prepared.adopt) {
      const definition = catalogMetricDefinition(prepared.adopt)
      toAdopt.push(definition)
      customMetrics.push(definition)
    }
    validPoints.push({ index, point: prepared.point })
  }

  if (validPoints.length === 0) return { errors, inserted: 0, success: true }

  const written = await writeWithCatalogAdoption(user, toAdopt, (tx) =>
    insertTimeSeries(
      tx,
      validPoints.map(({ point }) => point),
    ),
  )
  if ('error' in written) {
    const refused = validPoints.map(({ index }) => ({ error: written.error, index }))
    return {
      errors: [...errors, ...refused].sort((a, b) => a.index - b.index),
      inserted: 0,
      success: true,
    }
  }

  if (options.outboundSync) {
    for (const { point } of validPoints) {
      await enqueueMetricOutboundSync(user, {
        metric: point.metric,
        time: point.time.toISOString(),
        unit: point.unit ?? '',
        value: point.value,
      })
    }
  }

  return {
    errors,
    inserted: validPoints.length,
    success: true,
  }
}

const dataErrorFor = (
  schema: DataSchemaDefinition | undefined,
  data: Record<string, unknown> | undefined,
): string | undefined => {
  if (!schema) return undefined
  const validation = validateActivityData(data, schema)
  if (!validation.valid) return `Data validation failed: ${validation.errors?.join(', ')}`
  return undefined
}

const validateDataForType = async (
  user: string,
  activityType: string,
  data: Record<string, unknown> | undefined,
): Promise<string | undefined> =>
  dataErrorFor((await getActivityTypeDefinition(user, activityType))?.data_schema, data)

const unknownActivityTypeError = (activityType: string): string => {
  const hint = catalogVariantHint(loadActivityTypeCatalog(), activityType)
  return `Unknown activity type: "${activityType}"${hint ? `. ${hint}` : ''}`
}

interface WriteTarget {
  /** A catalogue type the user does not have yet, adopted once the write passed validation. */
  adopt: boolean
  schema: DataSchemaDefinition | undefined
}

/** The schema a write of `activityType` is validated against: the user's type's, else the catalogue entry's. */
const resolveWriteTarget = async (user: string, activityType: string): Promise<WriteTarget | undefined> => {
  if (await activityTypeExists(user, activityType)) {
    return { adopt: false, schema: (await getActivityTypeDefinition(user, activityType))?.data_schema }
  }
  const entry = getCatalogActivityType(loadActivityTypeCatalog(), activityType)
  return entry && { adopt: true, schema: entry.data_schema }
}

/**
 * The data schema an activity of `activityType` is written against, without adopting a catalogue
 * type; undefined when there is no such type for the user nor in the catalogue.
 */
export const activityWriteSchema = async (
  user: string,
  activityType: string,
): Promise<{ schema: DataSchemaDefinition | undefined } | undefined> => {
  const target = await resolveWriteTarget(user, activityType)
  return target && { schema: target.schema }
}

const adoptWriteTarget = async (user: string, activityType: string, target: WriteTarget): Promise<boolean> =>
  !target.adopt || ensureActivityType(user, activityType)

/**
 * Aliases go first, so a catalogue key next to an aliased name maps the name that is stored; the
 * second pass covers a name that a key alone filled in.
 */
const resolveItemValues = async <T extends Record<string, unknown> | undefined>(
  user: string,
  activityType: string,
  data: T,
  schema?: DataSchemaDefinition,
): ReturnType<typeof applyItemValueKeysForWrite<T>> => {
  const aliased = await aliasActivityData(user, data)
  const keyed = await applyItemValueKeysForWrite(user, activityType, aliased, schema)
  if (!keyed.success || keyed.data.data === aliased) return keyed
  return { data: { ...keyed.data, data: await aliasActivityData(user, keyed.data.data) }, success: true }
}

export const isInProgress = (data: Record<string, unknown> | null | undefined): boolean =>
  data?.in_progress === true

const withoutMarkers = (data: Record<string, unknown> | undefined): Record<string, unknown> =>
  Object.fromEntries(Object.entries(data ?? {}).filter(([key]) => !key.startsWith('_')))

type SameInstantWrite = { existing: Activity } | { external_id?: string }

/**
 * The `(source, activity_type, start_time)` upsert would fold a second, different dose at one
 * instant into the first; such a point is stored as its own `manual:` row instead, as the read
 * side (#1898) already shows conflicting same-instant points apart.
 */
const sameInstantWrite = async (
  user: string,
  input: AddActivityInput,
  data: Record<string, unknown> | undefined,
): Promise<SameInstantWrite> => {
  if (input.external_id) return {}
  if (input.end_time && input.end_time.getTime() !== input.start_time.getTime()) return {}
  const rows = await findSameInstantManualActivities(user, {
    activity_type: input.activity_type,
    source: input.source ?? 'aurboda',
    start_time: input.start_time,
  })
  const plain = rows.find((r) => !r.external_id)
  if (!plain || !dataConflicts(plain.data, data)) return {}
  const twin = rows.find(
    (r) => r.external_id && isDeepStrictEqual(withoutMarkers(r.data), withoutMarkers(data)),
  )
  if (twin) return { existing: twin }
  return { external_id: `manual:${randomUUID()}` }
}

/** A create retried with a client-chosen id answers the activity stored under it, or refuses a deleted one. */
const answerForStoredId = async (user: string, id: string): Promise<AddActivityResult | undefined> => {
  const stored = await dbGetActivityById(user, id, true)
  if (!stored) return undefined
  if (stored.deleted_at) {
    return { error: 'An activity with this id was deleted', error_code: 'activity_deleted', success: false }
  }
  return {
    activity_type: stored.activity_type,
    end_time: stored.end_time?.toISOString(),
    id: stored.id!,
    start_time: stored.start_time.toISOString(),
    success: true,
    title: stored.title ?? undefined,
  }
}

// eslint-disable-next-line complexity -- notification callbacks add branches
export async function addActivity(
  user: string,
  input: AddActivityInput,
  onMutated?: ActivityNotifier,
): Promise<AddActivityResult> {
  const retried = input.id ? await answerForStoredId(user, input.id) : undefined
  if (retried) return retried
  const peopleError = await activityPeopleError(user, input.people)
  if (peopleError) return peopleError
  const writeTarget = await resolveWriteTarget(user, input.activity_type)
  if (!writeTarget) return { error: unknownActivityTypeError(input.activity_type), success: false }

  const keyed = await resolveItemValues(user, input.activity_type, input.data, writeTarget.schema)
  if (!keyed.success) return { error: `Data validation failed: ${keyed.error}`, success: false }
  const { data, mappings } = keyed.data
  const dataError = dataErrorFor(writeTarget.schema, data)
  if (dataError) return { error: dataError, success: false }
  const planIdError = await activityPlanIdError(user, undefined, input.data)
  if (planIdError) return { error: planIdError, success: false }
  if (!(await adoptWriteTarget(user, input.activity_type, writeTarget))) {
    return { error: unknownActivityTypeError(input.activity_type), success: false }
  }

  // Equal times are valid — point-in-time activities have no duration.
  if (input.end_time && input.end_time < input.start_time) {
    return {
      error: 'end_time must not be before start_time',
      success: false,
    }
  }

  if (input.merge_span) {
    const existing = await findMergeableActivity(
      user,
      input.activity_type,
      input.start_time,
      input.merge_span,
      undefined,
      data,
    )
    if (existing?.id) {
      const newEndTime = input.end_time ?? input.start_time
      await dbUpdateActivity(user, existing.id, { end_time: newEndTime })
      if (input.people?.length) await addActivityPeople(user, existing.id, input.people)
      await storeItemValueMappings(user, mappings)
      await markWorkoutHoursDirty(user, [existing])

      onMutated?.(user, existing.activity_type, existing.start_time, newEndTime)

      return {
        activity_type: existing.activity_type,
        end_time: newEndTime.toISOString(),
        id: existing.id,
        start_time: existing.start_time.toISOString(),
        success: true,
        title: existing.title,
      }
    }
  }

  const sameInstant = await sameInstantWrite(user, input, data)
  if ('existing' in sameInstant) {
    const { existing } = sameInstant
    return {
      activity_type: existing.activity_type,
      end_time: existing.end_time?.toISOString(),
      id: existing.id!,
      start_time: existing.start_time.toISOString(),
      success: true,
      title: existing.title,
    }
  }
  const externalId = input.external_id ?? sameInstant.external_id

  const { id } = await dbUpsertActivity(user, {
    activity_type: input.activity_type,
    data,
    end_time: input.end_time,
    ...(externalId ? { external_id: externalId } : {}),
    id: input.id ?? randomUUID(),
    source: input.source ?? 'aurboda',
    start_time: input.start_time,
    title: input.title,
  })
  if (!id) {
    return {
      error:
        'A deleted activity of this type has the same start time. Restore it or choose another start time.',
      success: false,
    }
  }
  await storeItemValueMappings(user, mappings)
  if (input.people?.length) await addActivityPeople(user, id, input.people)

  // Persist user-typed notes as a row in the notes table. Source is left
  // NULL so it joins the "user-authored" set used by replaceUserNotes and
  // the HC outbound-sync notes-join.
  if (input.notes && input.notes.length > 0) {
    await replaceUserNotes(user, 'activity', id, input.notes, input.start_time, input.end_time)
  }

  await markWorkoutHoursDirty(user, [input])
  onMutated?.(user, input.activity_type, input.start_time, input.end_time ?? input.start_time)

  // Enqueue outbound sync to Health Connect if applicable (best-effort, never fails the mutation)
  try {
    if (
      (input.source ?? 'aurboda') === 'aurboda' &&
      isHealthConnectSyncableActivity(input.activity_type) &&
      !isInProgress(data)
    ) {
      const hcRecordType =
        activityTypeToHealthConnectType[input.activity_type as keyof typeof activityTypeToHealthConnectType]
      if (hcRecordType) {
        await enqueueOutboundSync(user, {
          entity_id: id,
          entity_type: 'activity',
          hc_record_type: hcRecordType,
          operation: 'insert',
          payload: {
            activity_type: input.activity_type,
            data,
            end_time: input.end_time?.toISOString(),
            notes: input.notes,
            start_time: input.start_time.toISOString(),
            title: input.title,
          },
        })
      }
    }
  } catch (err) {
    auditError(user, 'data', 'Failed to enqueue outbound sync for activity', { error: String(err) })
  }

  return {
    activity_type: input.activity_type,
    end_time: input.end_time?.toISOString(),
    id,
    start_time: input.start_time.toISOString(),
    success: true,
    title: input.title,
  }
}

export {
  addCustomMetric,
  deleteCustomMetric,
  getCustomMetrics,
  updateCustomMetric,
} from './custom-metrics.ts'
export type {
  CustomMetricResult,
  DeleteCustomMetricResult,
  DeleteMetricDataResult,
  DeleteMetricResult,
  UpdateCustomMetricInput,
  UpdateCustomMetricResult,
} from './custom-metrics.ts'

export async function deleteActivity(user: string, id: string): Promise<DeleteActivityResult> {
  // Look up the activity before deleting to check if it needs HC sync
  const activity = await dbGetActivityById(user, id)
  const deleted = await dbDeleteActivity(user, id)

  // Recompute supersession — when a loser is deleted its winner row doesn't change,
  // but when a winner is deleted a previously-superseded sibling becomes the new winner.
  if (deleted && activity) {
    await materializeSuperseded(user, activity.start_time)
    await reanalyseOverrideTargets(user, activity)
    await markWorkoutHoursDirty(user, [activity])
  }

  // Enqueue outbound delete if this was an aurboda-owned HC-syncable activity (best-effort)
  try {
    if (
      deleted &&
      activity &&
      activity.source === 'aurboda' &&
      isHealthConnectSyncableActivity(activity.activity_type)
    ) {
      const hcRecordType =
        activityTypeToHealthConnectType[
          activity.activity_type as keyof typeof activityTypeToHealthConnectType
        ]
      const hcRecordId = await findHcRecordId(user, 'activity', id)
      if (hcRecordType) {
        await enqueueOutboundSync(user, {
          entity_id: id,
          entity_type: 'activity',
          hc_record_type: hcRecordType,
          operation: 'delete',
          payload: { hc_record_id: hcRecordId },
        })
      }
    }
  } catch (err) {
    auditError(user, 'data', 'Failed to enqueue outbound sync for activity delete', { error: String(err) })
  }

  return {
    deleted,
    id,
    success: deleted,
  }
}

const mergedTargets = async (
  user: string,
  target: Activity,
  targetIds: string[],
): Promise<{ merged: MergedActivity; missing: string[] }> => {
  const others = await Promise.all(
    targetIds.filter((tid) => tid !== target.id).map((tid) => dbGetActivityById(user, tid)),
  )
  const rows = [target, ...others.filter((row): row is Activity => row !== null)]
  const groups = mergeOverlappingActivities(rows, await fetchCategoryMap(user))
  const merged: MergedActivity =
    groups.find((row) => row.source_ids?.includes(target.id!) || row.id === target.id) ?? target
  const covered = new Set(merged.source_ids ?? [target.id!])
  return { merged, missing: targetIds.filter((tid) => !covered.has(tid)) }
}

/** A people-only edit links the people without writing the activity, so it never creates an override. */
const changesOnlyPeople = (input: UpdateActivityInput): boolean =>
  input.activity_type === undefined &&
  input.start_time === undefined &&
  input.end_time === undefined &&
  input.title === undefined &&
  input.notes === undefined &&
  input.data === undefined

/**
 * For activities owned by aurboda (source='aurboda'), the row is updated in
 * place. For synced activities (garmin, health_connect, strava, oura, …), the
 * edit creates or updates a separate aurboda override row that wins in the
 * merged view and survives integration re-syncs (issue #715). Editing the
 * synced row directly would be reverted on the next sync.
 */
// eslint-disable-next-line complexity -- override resolution adds branches; refactor candidate
export async function updateActivity(
  user: string,
  id: string,
  input: UpdateActivityInput,
  onMutated?: ActivityNotifier,
): Promise<UpdateActivityResult> {
  const target = await dbGetActivityById(user, id.replace(/^merged:/, ''))
  if (!target) {
    return {
      error: 'Activity not found',
      id,
      success: false,
    }
  }

  // Resolve which row we'll actually mutate. For synced sources, prefer an
  // existing aurboda override targeting `target`; otherwise we'll create one.
  const isSyncedTarget = target.source !== 'aurboda'
  const existingOverride = isSyncedTarget ? await getOverrideForActivity(user, target.id!) : null
  const editRow = existingOverride ?? target
  const createsOverride = isSyncedTarget && !existingOverride

  const peopleError = await activityPeopleError(user, input.people)
  if (peopleError) return { ...peopleError, id }
  if (input.people !== undefined && changesOnlyPeople(input)) {
    await setActivityGroupPeople(user, target.id!, editRow.id!, input.people)
    return {
      activity_type: editRow.activity_type,
      end_time: editRow.end_time?.toISOString(),
      id: editRow.id,
      start_time: editRow.start_time.toISOString(),
      success: true,
      title: editRow.title,
    }
  }

  // Multi-target (#735): the caller may pass `override_target_ids` from a
  // merged-view edit so the new override claims all the merged source rows
  // at once. Always include `target.id` in the list (defaulting to just
  // that single source when the caller didn't pass anything).
  const targetIds = input.override_target_ids?.length
    ? Array.from(new Set([target.id!, ...input.override_target_ids]))
    : [target.id!]
  // Defensive check: targets must be synced (non-aurboda) rows. The web
  // client filters this client-side, but a buggy or non-web caller could
  // pass an aurboda id and create an "override of an override" the merge
  // logic isn't designed for.
  if (createsOverride && input.override_target_ids?.length) {
    const sources = await getActivitySourcesByIds(user, targetIds)
    const aurbodaTarget = sources.find((r) => r.source === 'aurboda')
    if (aurbodaTarget) {
      return {
        error: `override targets must be synced rows; ${aurbodaTarget.id} is an aurboda row`,
        id,
        success: false,
      }
    }
  }

  // The "before" snapshot used for time/type comparisons and as the base of a
  // fresh override — what the merged view currently shows. A fresh override
  // over several sources hides all of them, so it must start from their blend
  // or the other sources' data (e.g. Gravl's sets) is lost.
  let before: MergedActivity = editRow
  if (createsOverride && targetIds.length > 1) {
    const { merged, missing } = await mergedTargets(user, target, targetIds)
    if (missing.length > 0) {
      return {
        error: `override targets must merge into one activity; ${missing.join(', ')} do not overlap ${target.id}`,
        id,
        success: false,
      }
    }
    before = merged
  }

  const finalStartTime = input.start_time ?? before.start_time
  const finalEndTime = input.end_time === null ? null : (input.end_time ?? before.end_time)

  if (finalEndTime && finalEndTime < finalStartTime) {
    return {
      error: 'end_time must not be before start_time',
      id,
      success: false,
    }
  }

  const finalType = input.activity_type ?? before.activity_type
  const isTypeChanging = input.activity_type !== undefined && input.activity_type !== before.activity_type
  const writeTarget = isTypeChanging ? await resolveWriteTarget(user, input.activity_type!) : undefined
  if (isTypeChanging && !writeTarget) {
    return { error: unknownActivityTypeError(input.activity_type!), id, success: false }
  }
  if (isTypeChanging) {
    // Conflict check is against the row we'll actually write — aurboda for
    // overrides (existing or new), or the same synced source for in-place edits.
    const writeSource = isSyncedTarget ? 'aurboda' : target.source
    const excludeId = existingOverride?.id ?? target.id!
    const conflict = await checkActivityConflict(
      user,
      writeSource,
      input.activity_type!,
      finalStartTime,
      excludeId,
    )
    if (conflict) {
      return {
        error: `Cannot change activity type: a ${input.activity_type} activity from ${writeSource} already exists at that start time`,
        id,
        success: false,
      }
    }
  }

  const keyed = await resolveItemValues(user, finalType, input.data, writeTarget?.schema)
  if (!keyed.success) return { error: `Data validation failed: ${keyed.error}`, id, success: false }
  const planIdError = await activityPlanIdError(user, before.data?.plan_id, input.data)
  if (planIdError) return { error: planIdError, id, success: false }
  const inputData = keyed.data.data
  const mergedData = inputData ? { ...before.data, ...inputData } : before.data

  if (mergedData) {
    const dataError = writeTarget
      ? dataErrorFor(writeTarget.schema, mergedData)
      : await validateDataForType(user, finalType, mergedData)
    if (dataError) return { error: dataError, id, success: false }
  }
  if (writeTarget && !(await adoptWriteTarget(user, finalType, writeTarget))) {
    return { error: unknownActivityTypeError(finalType), id, success: false }
  }

  let updated: Activity | null
  if (createsOverride) {
    // First user edit on a synced activity → create an aurboda override
    // carrying the synced row's snapshot overlaid with the user's input.
    // Mirror in-place semantics: input.notes / input.title === undefined keeps
    // the snapshot value; explicit '' (or null) clears it.
    try {
      updated = await dbInsertOverride(user, targetIds, {
        activity_type: finalType,
        data: mergedData,
        end_time: input.end_time === null ? undefined : (finalEndTime ?? undefined),
        start_time: finalStartTime,
        title: input.title !== undefined ? input.title : before.title,
      })
    } catch (err) {
      // Race: a concurrent edit created the override first; the UNIQUE
      // constraint on `activity_override_targets.target_id` rejects ours.
      // Reload and apply the user's edits to the now-existing override
      // instead. (We probe the first target id; with one-override-per-target
      // any of them would resolve to the same row.)
      const code = (err as { code?: string }).code
      if (code !== '23505') throw err
      const concurrent = await getOverrideForActivity(user, targetIds[0])
      if (!concurrent) throw err
      updated = await dbUpdateActivity(user, concurrent.id!, {
        activity_type: input.activity_type,
        data: input.data ? mergedData : undefined,
        end_time: input.end_time,
        start_time: input.start_time,
        title: input.title,
      })
    }
  } else {
    updated = await dbUpdateActivity(user, editRow.id!, {
      activity_type: input.activity_type,
      data: input.data ? mergedData : undefined,
      end_time: input.end_time,
      start_time: input.start_time,
      title: input.title,
    })
  }

  if (!updated) {
    return {
      error: 'Failed to update activity',
      id,
      success: false,
    }
  }
  await storeItemValueMappings(user, keyed.data.mappings)
  if (input.people !== undefined) {
    await setActivityGroupPeople(user, target.id!, updated.id!, input.people)
  }

  // Route a body-level `notes` update into the notes table. Replace semantics:
  // wipe existing user-authored notes (source IS NULL) on this row, then insert
  // the new content if non-empty. Synced notes (HC, Oura, …) are untouched.
  // Attach to the row we wrote (override if we just created one, else the
  // edited row itself).
  if (input.notes !== undefined) {
    await replaceUserNotes(
      user,
      'activity',
      updated.id!,
      input.notes,
      updated.start_time,
      updated.end_time ?? undefined,
    )
  }

  // Sync inherited times on any notes attached to either the row we wrote or
  // (for fresh overrides) any synced target — notes can be attached to any
  // of those ids and they should all track the new times.
  const noteEntityIds = updated.override_target_ids?.length
    ? [updated.id!, ...updated.override_target_ids]
    : [updated.id!]
  for (const noteEntityId of noteEntityIds) {
    syncNoteTimesForEntity(
      user,
      'activity',
      noteEntityId,
      updated.start_time,
      updated.end_time ?? undefined,
    ).catch((err) =>
      auditError(user, 'data', 'Failed to sync note times for activity', { error: String(err) }),
    )
  }

  await materializeSuperseded(user, updated.start_time)
  if (isTypeChanging || before.start_time.getTime() !== updated.start_time.getTime()) {
    await materializeSuperseded(user, before.start_time)
  }

  if (isTypeChanging) {
    // Tracks, routes and features are keyed by the synced rows, so every row of the edit can own one.
    // Before the notifications, so the rules they re-evaluate read the recomputed features.
    const trackOwnerIds = [...new Set([target.id!, updated.id!, ...(updated.override_target_ids ?? [])])]
    await reanalyseActivities(user, trackOwnerIds)
  }
  const changesWorkoutHours =
    input.activity_type !== undefined ||
    input.start_time !== undefined ||
    input.end_time !== undefined ||
    input.data !== undefined
  if (changesWorkoutHours) await markWorkoutHoursDirty(user, [before, updated])
  onMutated?.(user, updated.activity_type, updated.start_time, updated.end_time ?? updated.start_time)
  if (isTypeChanging) {
    onMutated?.(user, before.activity_type, before.start_time, before.end_time ?? before.start_time)
  }

  // Enqueue outbound HC sync only for aurboda activities that the user owns —
  // override rows (override_target_ids set) represent data that already
  // exists on the synced source, so pushing them to HC would create
  // duplicates. An activity in progress still has its old-type record
  // deleted: it may have been synced before it was set back in progress.
  try {
    if (updated.source === 'aurboda' && !updated.override_target_ids?.length) {
      const oldWasSyncable = isHealthConnectSyncableActivity(before.activity_type)
      const newIsSyncable = isHealthConnectSyncableActivity(updated.activity_type)

      if (isTypeChanging && oldWasSyncable) {
        const oldHcType =
          activityTypeToHealthConnectType[
            before.activity_type as keyof typeof activityTypeToHealthConnectType
          ]
        const hcRecordId = await findHcRecordId(user, 'activity', updated.id!)
        if (oldHcType && hcRecordId) {
          await enqueueOutboundSync(user, {
            entity_id: updated.id!,
            entity_type: 'activity',
            hc_record_type: oldHcType,
            operation: 'delete',
            payload: { hc_record_id: hcRecordId },
          })
        }
      }

      if (newIsSyncable && !isInProgress(updated.data)) {
        const hcRecordType =
          activityTypeToHealthConnectType[
            updated.activity_type as keyof typeof activityTypeToHealthConnectType
          ]
        if (hcRecordType) {
          // HC's notes field is a single string; serialize all user-authored
          // notes joined by newline (synced ones are skipped to avoid the
          // telephone-game of HC notes echoing back through us).
          const joinedNotes = await getUserNotesJoined(user, 'activity', updated.id!)
          await enqueueOutboundSync(user, {
            entity_id: updated.id!,
            entity_type: 'activity',
            hc_record_type: hcRecordType,
            operation: isTypeChanging ? 'insert' : 'update',
            payload: {
              activity_type: updated.activity_type,
              data: updated.data,
              end_time: updated.end_time?.toISOString(),
              notes: joinedNotes,
              start_time: updated.start_time.toISOString(),
              title: updated.title,
            },
          })
        }
      }
    }
  } catch (err) {
    auditError(user, 'data', 'Failed to enqueue outbound sync for activity update', { error: String(err) })
  }

  return {
    activity_type: updated.activity_type,
    end_time: updated.end_time?.toISOString(),
    id: updated.id,
    start_time: updated.start_time.toISOString(),
    success: true,
    title: updated.title,
  }
}

export interface MergeActivitiesInput {
  activity_ids: string[]
  title?: string
  notes?: string
}

export interface MergeActivitiesResult {
  success: boolean
  id?: string
  activity_type?: ActivityType
  start_time?: string
  end_time?: string
  title?: string
  error?: string
}

/**
 * Notes are NOT folded in here; mergeActivities re-anchors the source rows'
 * notes onto the merged row inside insertMergedActivity.
 */
export const buildMergedActivityData = (
  sortedActivities: Activity[],
  overrides?: { title?: string },
): {
  start_time: Date
  end_time: Date | undefined
  title: string | undefined
  data: Record<string, unknown>
} => {
  const startTime = sortedActivities[0].start_time
  let endTime: Date | undefined

  for (const a of sortedActivities) {
    if (a.end_time && (!endTime || a.end_time > endTime)) {
      endTime = a.end_time
    }
  }

  const mergedData: Record<string, unknown> = blendGroupData(sortedActivities)

  mergedData.merged_from = sortedActivities.map((a) => ({
    end_time: a.end_time?.toISOString(),
    id: a.id,
    source: a.source,
    start_time: a.start_time.toISOString(),
  }))

  const title = overrides?.title || sortedActivities.find((a) => a.title)?.title

  return { data: mergedData, end_time: endTime, start_time: startTime, title }
}

export async function mergeActivities(
  user: string,
  input: MergeActivitiesInput,
  deps: {
    getActivityById: (user: string, id: string) => Promise<Activity | null>
    insertMergedActivity: (user: string, merged: Activity, sourceIds: string[]) => Promise<string>
    materializeSuperseded: (user: string, aroundTime: Date) => Promise<void>
    markWorkoutHoursDirty: (user: string, sessions: Activity[]) => Promise<void>
  } = {
    getActivityById: dbGetActivityById,
    insertMergedActivity: dbInsertMergedActivity,
    markWorkoutHoursDirty,
    materializeSuperseded,
  },
  onMutated?: ActivityNotifier,
): Promise<MergeActivitiesResult> {
  if (input.activity_ids.length < 2) {
    return { error: 'At least 2 activity IDs are required', success: false }
  }

  const activities: Activity[] = []
  for (const id of input.activity_ids) {
    const activity = await deps.getActivityById(user, id)
    if (!activity) {
      return { error: `Activity not found: ${id}`, success: false }
    }
    if (activity.deleted_at) {
      return { error: `Activity is deleted: ${id}`, success: false }
    }
    activities.push(activity)
  }

  const types = new Set(activities.map((a) => a.activity_type))
  if (types.size > 1) {
    return { error: `Cannot merge activities of different types: ${[...types].join(', ')}`, success: false }
  }

  const sorted = [...activities].sort((a, b) => a.start_time.getTime() - b.start_time.getTime())

  const merged = buildMergedActivityData(sorted, { title: input.title })

  const sourceIds = sorted.map((a) => a.id).filter((x): x is string => !!x)
  const id = await deps.insertMergedActivity(
    user,
    {
      activity_type: sorted[0].activity_type,
      data: merged.data,
      end_time: merged.end_time,
      id: randomUUID(),
      source: 'aurboda',
      start_time: merged.start_time,
      title: merged.title,
    },
    sourceIds,
  )

  // The source activities' notes are re-anchored onto the merged row. If the
  // caller passed an explicit notes override, replace the user-authored notes
  // with that single string (synced notes from the sources are still
  // re-anchored, so HC/Oura-sourced notes survive the merge).
  if (input.notes !== undefined) {
    await replaceUserNotes(user, 'activity', id, input.notes, merged.start_time, merged.end_time)
  }

  // After the soft-delete + merged aurboda row, recompute supersession once.
  await deps.materializeSuperseded(user, merged.start_time)
  await deps.markWorkoutHoursDirty(user, sorted)

  onMutated?.(user, sorted[0].activity_type, merged.start_time, merged.end_time ?? merged.start_time)

  return {
    activity_type: sorted[0].activity_type,
    end_time: merged.end_time?.toISOString(),
    id,
    start_time: merged.start_time.toISOString(),
    success: true,
    title: merged.title,
  }
}

export { deleteProductivity, restoreActivity, restoreProductivity } from './restore.ts'
export type { RestoreResult } from './restore.ts'

// Re-export notes functions for backward compatibility
export {
  addNote,
  deleteNoteById,
  getJournalNeighbors,
  getNoteForUser,
  getNoteRevisionsById,
  getNotesForEntity,
  getNotesInRange,
  listDeletedNotes,
  listNoteTagsForUser,
  mergeNoteTags,
  restoreNoteById,
  searchNotesForUser,
  updateNote,
} from './notes.ts'
export type {
  AddNoteInput,
  NoteData,
  NoteReplyData,
  NoteResult,
  NoteRevisionData,
  NotesSearchInput,
  NotesSearchResult,
  UpdateNoteInput,
} from './notes.ts'
