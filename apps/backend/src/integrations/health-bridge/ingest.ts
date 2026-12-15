import type {
  CustomMetricDefinition,
  DailyAggregate,
  HealthBridgeBatch,
  HealthBridgeBatchReceipt,
  HealthBridgeBatchSample,
  HealthBridgeBatchSleepSession,
  HealthBridgeBatchWorkout,
  StoredMetricCatalog,
} from '@aurboda/api-spec'

import type { EquivalentCandidate } from '../../db/activities/index.ts'
import type {
  Activity,
  DailyTotalSource,
  HealthBridgeStreamSample,
  RawRecord,
  TimeSeriesPoint,
} from '../../db/index.ts'
import type { CumulativeImportOptions } from '../../services/archive-imports/dedupe.ts'

import {
  APPLE_HEALTH_SOURCE,
  cumulativeMinutePoints,
  type HealthSample,
  healthSleepData,
  healthWorkoutTitle,
  healthWorkoutType,
  round1,
} from '../../services/archive-imports/apple-health-export.ts'
import { definedOnly } from '../../services/archive-imports/outcomes.ts'
import { hashInstallationId } from '../../services/health-bridge-pairing.ts'
import { catalogMetricDefinition } from '../../services/metric-catalog.ts'
import {
  type ResolvedMetric,
  resolveMetricForWrite,
  validateCustomMetricRange,
  valueForWrite,
} from '../../services/metric-resolution.ts'
import {
  breakdownOfTimeline,
  type Implausible,
  judgeHrv,
  judgeSleepStages,
  type Rejection,
  withoutStageSplit,
} from '../../services/plausibility.ts'
import {
  type BuiltInMetricMapping,
  type CatalogPoint,
  catalogPointOf,
  type DailyEnergy,
  type DailyTotal,
  dailyEnergyOf,
  dailyTotalEnergy,
  dailyTotalOf,
  healthBridgeEnergyTypes,
  healthKitWorkoutName,
  installationIdOf,
  isDailyTotal,
  isOrderedReset,
  mappedValue,
  mappingOf,
  parseResetEpoch,
  sleepPeriodOf,
  storedDailyEnergyOf,
} from './mapping.ts'

const SOURCE = APPLE_HEALTH_SOURCE
export const HEALTH_BRIDGE_DAILY_TOTAL_SOURCE: DailyTotalSource = 'apple_health_aggregate'

export const HEALTH_BRIDGE_RECORD_TYPES = {
  daily: 'health_bridge_daily',
  sample: 'health_bridge_sample',
  sleep_session: 'health_bridge_sleep_session',
  workout: 'health_bridge_workout',
} as const

/** The external ids the app gives its sleep sessions, so a baseline reset only touches its own. */
export const HEALTH_BRIDGE_SLEEP_ID_PREFIX = 'hk-sleep-'
/**
 * Every id the app gives a record. Only a record stored by another route (the `export.zip` import) can be the
 * same workout or night under another id: among its own records the app is the authority, and replaces one by
 * sending the new one and deleting the old.
 */
export const HEALTH_BRIDGE_ID_PREFIX = 'hk-'
const RESET_CURSOR = 'anchored_sleep_baseline_reset'
const SLEEP_SYNC_CURSOR = 'anchored_sleep_sync'
const EQUIVALENT_WORKOUT_MS = 60_000

export interface HealthBridgeIngestDevice {
  id: string
  installation_hash: string
  sleep_reset_epoch: number | null
}

export interface HealthBridgeIngestDeps {
  insertTimeSeriesSkippingEqual: (user: string, points: TimeSeriesPoint[]) => Promise<unknown>
  writeCumulativeImport: (
    user: string,
    source: typeof SOURCE,
    points: TimeSeriesPoint[],
    timezone: string,
    options: CumulativeImportOptions,
  ) => Promise<unknown>
  getUserTimezone: (user: string) => Promise<string>
  /** In one transaction. */
  processDailyAggregates: (
    user: string,
    aggregates: (DailyAggregate & { timezone?: string })[],
    source: DailyTotalSource,
  ) => Promise<unknown>
  insertRawRecords: (user: string, records: RawRecord[]) => Promise<void>
  /** The keys of the candidates an activity of `source` without the id prefix already is, in one query. */
  findEquivalentsInSource: (
    user: string,
    source: string,
    notExternalIdPrefix: string,
    candidates: EquivalentCandidate[],
    toleranceMs: number,
  ) => Promise<Set<string>>
  insertActivities: (user: string, activities: Activity[]) => Promise<unknown>
  /** Re-materializes supersession on the deleted activities' days. */
  softDeleteActivitiesByExternalIds: (user: string, source: string, externalIds: string[]) => Promise<number>
  getRawRecordsByExternalIds: (
    user: string,
    source: string,
    recordType: string,
    externalIds: string[],
  ) => Promise<Map<string, Record<string, unknown>>>
  getRawDailyTotals: (
    user: string,
    source: string,
    recordType: string,
    typeCodes: string[],
    days: string[],
  ) => Promise<Record<string, unknown>[]>
  deleteTimeSeriesPoints: (
    user: string,
    source: string,
    points: { metric: string; time: Date }[],
  ) => Promise<number>
  upsertHealthBridgeStreamSamples: (user: string, samples: HealthBridgeStreamSample[]) => Promise<void>
  getHealthBridgeStreamSamples: (user: string, externalIds: string[]) => Promise<HealthBridgeStreamSample[]>
  deleteHealthBridgeStreamSamples: (user: string, externalIds: string[]) => Promise<number>
  deleteRawRecords: (
    user: string,
    source: string,
    recordType: string,
    externalIds: string[],
  ) => Promise<number>
  softDeleteSourceSleepsInSpan: (
    user: string,
    source: string,
    externalIdPrefix: string,
    span: { start: Date; end: Date },
    keep: string[],
    rawRecord: { record_type: string; device_id: string; installation_hash: string },
  ) => Promise<number>
  setSleepResetEpoch: (deviceId: string, epoch: number) => Promise<void>
  getSettings: (user: string) => Promise<{ tz_follows_device?: boolean }>
  upsertUserSettings: (user: string, settings: { device_timezone: string }) => Promise<unknown>
  enqueueCalorieComputation: (user: string, start: Date, end: Date) => Promise<void>
  getCustomMetrics: (user: string) => Promise<CustomMetricDefinition[]>
  loadMetricCatalog: () => StoredMetricCatalog
  /**
   * In one transaction with the adoption of `adopt`: `points` as the other samples are written, `dailyTotals`
   * replacing the stored value of their day. An error when a metric of `adopt` was just added in another unit.
   */
  writeCatalogMetrics: (
    user: string,
    adopt: CustomMetricDefinition[],
    points: TimeSeriesPoint[],
    dailyTotals: TimeSeriesPoint[],
  ) => Promise<{ error: string } | { result: unknown }>
  onActivitySynced?: (user: string, activityType: string, start: Date, end: Date) => void
  /** Values the plausibility gates left out of one batch (#1723). */
  onImplausibleValues?: (user: string, rejected: Rejection[]) => Promise<void>
  log: (message: string) => void
}

export type HealthBridgeIngestOutcome =
  | { kind: 'stored'; receipt: HealthBridgeBatchReceipt }
  | { kind: 'source_principal_mismatch' }
  | { kind: 'sleep_baseline_conflict'; minimum_reset_epoch: number }
  | { kind: 'invalid' }

export const batchReceipt = (batch: HealthBridgeBatch): HealthBridgeBatchReceipt => ({
  deleted_record_count: batch.deleted_records.length,
  health_type_count: batch.health_types.length,
  sample_count: batch.samples.length,
  sleep_session_count: batch.sleep_sessions.length,
  source: 'receiver',
  source_count: batch.sources.length,
  status: 'succeeded',
  sync_cursor_count: batch.sync.cursors.length,
  workout_count: batch.workouts.length,
})

const batchSourceKeys = (batch: HealthBridgeBatch): string[] => [
  ...batch.samples.map((r) => r.source_key),
  ...batch.workouts.map((r) => r.source_key),
  ...batch.sleep_sessions.map((r) => r.source_key),
  ...batch.deleted_records.map((r) => r.source_key),
  ...batch.sync.cursors.map((c) => c.source_key),
]

/** Whether a key names a phone installation other than the one the device paired as. */
export const namesAnotherInstallation = (batch: HealthBridgeBatch, installationHash: string): boolean =>
  batchSourceKeys(batch).some((key) => {
    const id = installationIdOf(key)
    return id !== null && hashInstallationId(id) !== installationHash
  })

export type SleepBaseline =
  | { kind: 'invalid' }
  | { kind: 'conflict'; minimum_reset_epoch: number }
  | { kind: 'keep' }
  | { kind: 'replace'; epoch: number }

/**
 * What a batch's sleep baseline reset cursor means: the sessions it holds are the phone's complete set, unless the
 * epoch is the one recorded already, or the batch holds no session (an empty set is not authoritative). A reset
 * that is not of the ordered `v2:` kind cannot be placed in time and replaces nothing.
 */
export const sleepBaselineOf = (batch: HealthBridgeBatch, stored: number | null): SleepBaseline => {
  const resets = batch.sync.cursors.filter(
    (c) => c.cursor_kind === RESET_CURSOR && isOrderedReset(c.cursor_value),
  )
  if (resets.length === 0) return { kind: 'keep' }
  const epochs = resets.map((c) => parseResetEpoch(c.cursor_value))
  if (epochs.some((e) => e === null)) return { kind: 'invalid' }
  if (!batch.sync.cursors.some((c) => c.cursor_kind === SLEEP_SYNC_CURSOR)) return { kind: 'invalid' }
  const epoch = Math.max(...(epochs as number[]))
  if (stored !== null && epoch < stored) return { kind: 'conflict', minimum_reset_epoch: stored }
  if (stored !== null && epoch === stored) return { kind: 'keep' }
  return batch.sleep_sessions.length > 0 ? { epoch, kind: 'replace' } : { kind: 'keep' }
}

type Family = HealthBridgeBatch['deleted_records'][number]['record_family']

const deletedIdsOf = (batch: HealthBridgeBatch, family: Family): Set<string> =>
  new Set(batch.deleted_records.filter((d) => d.record_family === family).map((d) => d.client_record_id))

const rawRecord = (
  recordType: string,
  record: { client_record_id: string; start_time: string },
): RawRecord => ({
  data: { ...record },
  external_id: record.client_record_id,
  recorded_at: new Date(record.start_time),
  record_type: recordType,
  source: SOURCE,
})

/** A catalogue point, with the app's id for its sample when that is a stream sample, which keeps no raw record. */
export type PlannedCatalogPoint = CatalogPoint & { stream_id?: string }

/**
 * A night's raw record names the installation and the device that sent it, so a sleep baseline reset replaces only
 * that installation's nights, also those sent before it was revoked and paired again.
 */
const sleepRawRecord = (
  session: HealthBridgeBatchSleepSession,
  device: HealthBridgeIngestDevice,
): RawRecord => {
  const record = rawRecord(HEALTH_BRIDGE_RECORD_TYPES.sleep_session, session)
  return {
    ...record,
    data: { ...record.data, device_id: device.id, installation_hash: device.installation_hash },
  }
}

export interface SamplePlan {
  points: TimeSeriesPoint[]
  /** Where the stream samples of `points` are written, so that their deletion finds them. */
  streams: HealthBridgeStreamSample[]
  cumulative: (HealthSample & { metric: string })[]
  totals: { sample: HealthBridgeBatchSample; total: DailyTotal }[]
  /** The days' active and basal energy totals, which make the days' `calories_total`. */
  energy: { sample: HealthBridgeBatchSample; energy: DailyEnergy }[]
  /** Values of catalogue metrics, in the entries' units; written after they are resolved for the user. */
  catalog: PlannedCatalogPoint[]
  raw: RawRecord[]
  /** Samples stored nowhere, by type: unmapped streams, and single samples of types taken as daily totals only. */
  not_stored: Map<string, number>
  /** Values past the plausibility limits: kept as raw records only. */
  rejected: { implausible: Implausible; sample: HealthBridgeBatchSample }[]
}

const isUsable = (value: number): boolean => Number.isFinite(value) && value > 0

const countNotStored = (counts: Map<string, number>, typeCode: string): void => {
  counts.set(typeCode, (counts.get(typeCode) ?? 0) + 1)
}

/** A completed day's total: its raw record, and the day's total of its metric when it makes one. */
const planDailyTotal = (plan: SamplePlan, sample: HealthBridgeBatchSample): void => {
  plan.raw.push(rawRecord(HEALTH_BRIDGE_RECORD_TYPES.daily, sample))
  const total = dailyTotalOf(sample)
  if (total) plan.totals.push({ sample, total })
  const energy = dailyEnergyOf(sample)
  if (energy) plan.energy.push({ energy, sample })
  const point = catalogPointOf(sample)
  if (point) plan.catalog.push(point)
}

/** A built-in metric's point, and its stream row unless it keeps a raw record; only a raw record past the limits. */
const planPoint = (
  plan: SamplePlan,
  found: BuiltInMetricMapping,
  sample: HealthBridgeBatchSample,
  value: number,
): void => {
  const implausible = found.metric === 'hrv_sdnn' ? judgeHrv('hrv_sdnn', value) : null
  if (implausible) {
    if (!found.keep_raw) plan.raw.push(rawRecord(HEALTH_BRIDGE_RECORD_TYPES.sample, sample))
    plan.rejected.push({ implausible, sample })
    return
  }
  const time = new Date(sample.start_time)
  plan.points.push({ metric: found.metric, source: SOURCE, time, value })
  if (!found.keep_raw) {
    plan.streams.push({ external_id: sample.client_record_id, metric: found.metric, time })
  }
}

/** Where each sample goes: a metric point, a minute of a cumulative series, a day's total, a raw record, or nowhere. */
export const planSamples = (samples: HealthBridgeBatchSample[]): SamplePlan => {
  const plan: SamplePlan = {
    catalog: [],
    cumulative: [],
    energy: [],
    not_stored: new Map(),
    points: [],
    raw: [],
    rejected: [],
    streams: [],
    totals: [],
  }
  for (const sample of samples) {
    if (isDailyTotal(sample)) {
      planDailyTotal(plan, sample)
      continue
    }
    const found = mappingOf(sample)
    if (!found) {
      if (sample.metadata.aggregation === 'latest') {
        plan.raw.push(rawRecord(HEALTH_BRIDGE_RECORD_TYPES.sample, sample))
      } else {
        countNotStored(plan.not_stored, sample.type_code)
      }
      continue
    }
    if (found.keep_raw) plan.raw.push(rawRecord(HEALTH_BRIDGE_RECORD_TYPES.sample, sample))
    if (found.catalog) {
      const point = catalogPointOf(sample)
      if (point) plan.catalog.push(found.keep_raw ? point : { ...point, stream_id: sample.client_record_id })
      else if (found.catalog.daily_total) countNotStored(plan.not_stored, sample.type_code)
      continue
    }
    if (!isUsable(sample.value)) continue
    const value = mappedValue(found, sample.value)
    if (found.cumulative) {
      plan.cumulative.push({
        end: new Date(sample.end_time),
        metric: found.metric,
        source_name: sample.metadata.healthkit_source_name ?? sample.source_key,
        start: new Date(sample.start_time),
        type: sample.type_code,
        value,
      })
    } else if (isUsable(value)) {
      planPoint(plan, found, sample, value)
    }
  }
  return plan
}

const positive = (value: number | undefined): number | undefined =>
  value !== undefined && value > 0 ? value : undefined

export const workoutActivity = (workout: HealthBridgeBatchWorkout): Activity & { end_time: Date } => {
  const name = healthKitWorkoutName(workout.workout_type)
  return {
    activity_type: healthWorkoutType(name),
    data: definedOnly({
      calories: round1(positive(workout.energy_kcal)),
      distance: round1(positive(workout.distance_meters)),
      duration_seconds: workout.duration_seconds,
      source_detail: 'health_bridge',
      workout_type: workout.workout_type,
    }),
    end_time: new Date(workout.end_time),
    external_id: workout.client_record_id,
    source: SOURCE,
    start_time: new Date(workout.start_time),
    title: healthWorkoutTitle(name),
  }
}

/** The session as a sleep; null when it holds no asleep stage. */
export const sleepActivity = (
  session: HealthBridgeBatchSleepSession,
): (Activity & { end_time: Date }) | null => {
  const data = healthSleepData(sleepPeriodOf(session))
  if (!data) return null
  return {
    activity_type: 'sleep',
    data,
    end_time: new Date(session.end_time),
    external_id: session.client_record_id,
    source: SOURCE,
    start_time: new Date(session.start_time),
    title: 'Sleep',
  }
}

interface Span {
  start: number
  end: number
}

/** By a loop: a batch can hold more times than a spread may pass as arguments. */
const spanOf = (times: number[]): Span | null =>
  times.reduce<Span | null>(
    (span, time) =>
      span
        ? { end: Math.max(span.end, time), start: Math.min(span.start, time) }
        : { end: time, start: time },
    null,
  )

const writeSamples = async (deps: HealthBridgeIngestDeps, user: string, plan: SamplePlan): Promise<void> => {
  if (plan.points.length > 0) await deps.insertTimeSeriesSkippingEqual(user, plan.points)
  if (plan.cumulative.length > 0) {
    const timezone = await deps.getUserTimezone(user)
    await deps.writeCumulativeImport(user, SOURCE, cumulativeMinutePoints(plan.cumulative), timezone, {
      keep_greater: true,
    })
  }
  const totals = [...plan.totals.map(({ total }) => total), ...(await totalEnergy(deps, user, plan))]
  if (totals.length > 0) {
    await deps.processDailyAggregates(
      user,
      totals.map((total) => ({ data_origins: [], ...total })),
      HEALTH_BRIDGE_DAILY_TOTAL_SOURCE,
    )
  }
}

/** The metric a catalogue type is written to for this user, or null when the user's metric of its name cannot take it. */
const catalogTarget = (
  point: CatalogPoint,
  customMetrics: CustomMetricDefinition[],
  catalog: StoredMetricCatalog,
): ResolvedMetric | null => {
  const resolved = resolveMetricForWrite(point.metric, customMetrics, catalog)
  return resolved?.entry && !('error' in valueForWrite(resolved, 1, point.unit)) ? resolved : null
}

/**
 * Writes the batch's values of catalogue metrics, the user's metrics and the catalogue read once: each is written
 * to the user's metric of the entry's name, converted to its unit, and adopted from the catalogue when the user has
 * none yet. A type whose metric the user keeps in a unit it cannot be converted to, and a value outside the user's
 * range for it, are counted as not stored. Answers the points written, and where its stream samples went.
 */
const writeCatalogMetrics = async (
  deps: HealthBridgeIngestDeps,
  user: string,
  plan: SamplePlan,
): Promise<{ points: TimeSeriesPoint[]; streams: HealthBridgeStreamSample[] }> => {
  const none = { points: [], streams: [] }
  if (plan.catalog.length === 0) return none
  const customMetrics = await deps.getCustomMetrics(user)
  const catalog = deps.loadMetricCatalog()
  const targets = new Map<string, ResolvedMetric | null>()
  const adopt = new Map<string, CustomMetricDefinition>()
  const points: TimeSeriesPoint[] = []
  const dailyTotals: TimeSeriesPoint[] = []
  const streams: HealthBridgeStreamSample[] = []
  for (const point of plan.catalog) {
    const target = targets.getOrInsertComputed(point.metric, () =>
      catalogTarget(point, customMetrics, catalog),
    )
    const converted = target && valueForWrite(target, point.value, point.unit)
    if (!target || !converted || 'error' in converted) {
      countNotStored(plan.not_stored, point.type_code)
      continue
    }
    if (validateCustomMetricRange(customMetrics, target.metric, converted.value)) {
      countNotStored(plan.not_stored, point.type_code)
      continue
    }
    if (target.adopt && target.entry) adopt.set(target.metric, catalogMetricDefinition(target.entry))
    const written: TimeSeriesPoint = {
      metric: target.metric,
      source: SOURCE,
      time: point.time,
      unit: target.unit,
      value: converted.value,
    }
    if (point.daily_total) dailyTotals.push(written)
    else points.push(written)
    if (point.stream_id) {
      streams.push({ external_id: point.stream_id, metric: target.metric, time: point.time })
    }
  }
  if (points.length === 0 && dailyTotals.length === 0) return none
  const result = await deps.writeCatalogMetrics(user, [...adopt.values()], points, dailyTotals)
  if ('error' in result) throw new Error(result.error)
  return { points: [...points, ...dailyTotals], streams }
}

/**
 * The `calories_total` of each day the batch brings active or basal energy for, when the other is known too:
 * stored records are read only for the days the batch lacks one of them for.
 */
const totalEnergy = async (deps: HealthBridgeIngestDeps, user: string, plan: SamplePlan) => {
  const received = plan.energy.map(({ energy }) => energy)
  if (received.length === 0) return []
  const dayKey = (e: { date: string; timezone: string }) => `${e.date}|${e.timezone}`
  const complete = new Set(dailyTotalEnergy(received, []).map(dayKey))
  const days = [...new Set(received.filter((e) => !complete.has(dayKey(e))).map((e) => e.date))]
  const stored =
    days.length === 0
      ? []
      : await deps.getRawDailyTotals(
          user,
          SOURCE,
          HEALTH_BRIDGE_RECORD_TYPES.daily,
          Object.keys(healthBridgeEnergyTypes),
          days,
        )
  return dailyTotalEnergy(
    received,
    stored.flatMap((data) => storedDailyEnergyOf(data) ?? []),
  )
}

/** The app that wrote a record: HealthKit's source name, else the batch source's bundle id or name, else its key. */
const healthBridgeOrigins = (
  batch: HealthBridgeBatch,
): ((record: { source_key: string; metadata?: Record<string, string> }) => string) => {
  const sources = new Map(batch.sources.map((s) => [s.source_key, s.bundle_id ?? s.name]))
  return (record) =>
    record.metadata?.healthkit_source_name ?? sources.get(record.source_key) ?? record.source_key
}

type ActivityWithEnd = Activity & { end_time: Date }

/** A night whose deep sleep cannot be true keeps its times and asleep/awake timeline, without the split (#1723). */
const gateSleepActivity = (
  activity: ActivityWithEnd,
): { activity: ActivityWithEnd; implausible: Implausible | null } => {
  const stages = activity.data?.stages
  const breakdown = breakdownOfTimeline(stages)
  const implausible = breakdown && judgeSleepStages(breakdown)
  if (!implausible) return { activity, implausible: null }
  return {
    activity: { ...activity, data: { ...activity.data, stages: withoutStageSplit(stages as unknown[]) } },
    implausible,
  }
}

/** The batch's workouts and nights, less those an `export.zip` import already stored under its own ids. */
const newActivities = async (
  deps: HealthBridgeIngestDeps,
  user: string,
  workouts: HealthBridgeBatchWorkout[],
  sessions: HealthBridgeBatchSleepSession[],
  originOf: (record: { source_key: string }) => string,
): Promise<{ activities: ActivityWithEnd[]; rejected: Rejection[] }> => {
  const planned: { activity: ActivityWithEnd; key: string; origin?: string }[] = [
    ...workouts.map((w) => ({ activity: workoutActivity(w), key: `workout:${w.client_record_id}` })),
    ...sessions.flatMap((s) => {
      const activity = sleepActivity(s)
      return activity ? [{ activity, key: `sleep:${s.client_record_id}`, origin: originOf(s) }] : []
    }),
  ]
  if (planned.length === 0) return { activities: [], rejected: [] }
  const equivalent = await deps.findEquivalentsInSource(
    user,
    SOURCE,
    HEALTH_BRIDGE_ID_PREFIX,
    planned.map(({ activity, key }) => ({
      activity_type: activity.activity_type,
      end_time: activity.end_time,
      key,
      kind: activity.activity_type === 'sleep' ? 'sleep' : 'workout',
      start_time: activity.start_time,
    })),
    EQUIVALENT_WORKOUT_MS,
  )
  const activities: ActivityWithEnd[] = []
  const rejected: Rejection[] = []
  for (const { activity, key, origin } of planned) {
    if (equivalent.has(key)) continue
    if (activity.activity_type !== 'sleep') {
      activities.push(activity)
      continue
    }
    const gated = gateSleepActivity(activity)
    activities.push(gated.activity)
    if (gated.implausible) {
      rejected.push({ ...gated.implausible, origin: origin ?? 'unknown', time: activity.end_time })
    }
  }
  return { activities, rejected }
}

/** The point a deleted sample's raw record says it was written as; null for a cumulative or an unmapped one. */
const rawSamplePoint = (data: Record<string, unknown>): { metric: string; time: Date } | null => {
  const { start_time: start, type_code: typeCode, unit } = data
  if (typeof typeCode !== 'string' || typeof unit !== 'string' || typeof start !== 'string') return null
  const mapped = mappingOf({ type_code: typeCode, unit })
  return mapped && !mapped.cumulative ? { metric: mapped.metric, time: new Date(start) } : null
}

/**
 * A deleted sample's metric point goes with its raw record, or, for a stream sample, with its row in the stream
 * index; a day's total stays, as the app sends a corrected one. Deleted heart rate queues the calorie computation,
 * after the points are gone and before the index rows go, so a batch sent again after it failed queues it again.
 */
const deleteSamples = async (deps: HealthBridgeIngestDeps, user: string, ids: string[]): Promise<void> => {
  if (ids.length === 0) return
  const type = HEALTH_BRIDGE_RECORD_TYPES.sample
  const found = await deps.getRawRecordsByExternalIds(user, SOURCE, type, ids)
  const streams = await deps.getHealthBridgeStreamSamples(user, ids)
  const points = [
    ...[...found.values()].flatMap((data) => rawSamplePoint(data) ?? []),
    ...streams.map(({ metric, time }) => ({ metric, time })),
  ]
  if (points.length > 0) await deps.deleteTimeSeriesPoints(user, SOURCE, points)
  if (found.size > 0) await deps.deleteRawRecords(user, SOURCE, type, [...found.keys()])
  const heartRate = spanOf(streams.filter((s) => s.metric === 'heart_rate').map((s) => s.time.getTime()))
  if (heartRate) {
    await deps.enqueueCalorieComputation(user, new Date(heartRate.start), new Date(heartRate.end))
  }
  if (streams.length > 0) {
    await deps.deleteHealthBridgeStreamSamples(
      user,
      streams.map((s) => s.external_id),
    )
  }
}

const deleteRecords = async (deps: HealthBridgeIngestDeps, user: string, batch: HealthBridgeBatch) => {
  const activities = batch.deleted_records.filter((d) => d.record_family !== 'sample')
  if (activities.length > 0) {
    await deps.softDeleteActivitiesByExternalIds(
      user,
      SOURCE,
      activities.map((d) => d.client_record_id),
    )
  }
  await deleteSamples(
    deps,
    user,
    batch.deleted_records.filter((d) => d.record_family === 'sample').map((d) => d.client_record_id),
  )
}

const newestTimezone = (plan: SamplePlan): string | undefined =>
  plan.totals.reduce<DailyTotal | undefined>(
    (newest, { total }) => (!newest || total.date >= newest.date ? total : newest),
    undefined,
  )?.timezone

const NOT_STORED_TYPES_LOGGED = 20
const LOGGED_TYPE_LENGTH = 60

export const notStoredLine = (counts: Map<string, number>): string => {
  const sorted = [...counts].toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  const listed = sorted
    .slice(0, NOT_STORED_TYPES_LOGGED)
    .map(([type, n]) => `${type.slice(0, LOGGED_TYPE_LENGTH)} (${n})`)
  const more = sorted.length - NOT_STORED_TYPES_LOGGED
  return [...listed, ...(more > 0 ? [`and ${more} more types`] : [])].join(', ')
}

const SYNTHETIC_ID_PREFIX = 'synthetic-'
const SYNTHETIC_SOURCE_PREFIX = 'synthetic.'

const isSynthetic = (record: { client_record_id: string; source_key: string }): boolean =>
  record.client_record_id.startsWith(SYNTHETIC_ID_PREFIX) ||
  record.source_key.startsWith(SYNTHETIC_SOURCE_PREFIX)

/** The app's test fixtures: valid by the schema, never a phone's health data. */
export const withoutSynthetic = (batch: HealthBridgeBatch): HealthBridgeBatch => ({
  ...batch,
  deleted_records: batch.deleted_records.filter((r) => !isSynthetic(r)),
  samples: batch.samples.filter((r) => !isSynthetic(r)),
  sleep_sessions: batch.sleep_sessions.filter((r) => !isSynthetic(r)),
  workouts: batch.workouts.filter((r) => !isSynthetic(r)),
})

const reportImplausible = async (
  deps: HealthBridgeIngestDeps,
  user: string,
  rejected: Rejection[],
): Promise<void> => {
  if (rejected.length > 0) await deps.onImplausibleValues?.(user, rejected)
}

/**
 * Stores a batch the app sent. Every write is idempotent, so a batch sent again after a failure part way ends the
 * same; deletions come after the records, and the sleep baseline's epoch is recorded last.
 */
export const ingestHealthBridgeBatch = async (
  deps: HealthBridgeIngestDeps,
  user: string,
  device: HealthBridgeIngestDevice,
  received: HealthBridgeBatch,
): Promise<HealthBridgeIngestOutcome> => {
  const batch = withoutSynthetic(received)
  if (namesAnotherInstallation(batch, device.installation_hash)) return { kind: 'source_principal_mismatch' }
  const baseline = sleepBaselineOf(batch, device.sleep_reset_epoch)
  if (baseline.kind === 'invalid') return { kind: 'invalid' }
  if (baseline.kind === 'conflict') {
    return { kind: 'sleep_baseline_conflict', minimum_reset_epoch: baseline.minimum_reset_epoch }
  }

  const deletedSamples = deletedIdsOf(batch, 'sample')
  const deletedWorkouts = deletedIdsOf(batch, 'workout')
  const deletedSessions = deletedIdsOf(batch, 'sleep_session')
  const samples = batch.samples.filter((s) => !deletedSamples.has(s.client_record_id))
  const workouts = batch.workouts.filter((w) => !deletedWorkouts.has(w.client_record_id))
  const sessions = batch.sleep_sessions.filter((s) => !deletedSessions.has(s.client_record_id))

  const plan = planSamples(samples)
  await writeSamples(deps, user, plan)
  const catalog = await writeCatalogMetrics(deps, user, plan)
  const streams = [...plan.streams, ...catalog.streams]
  if (streams.length > 0) await deps.upsertHealthBridgeStreamSamples(user, streams)
  await deps.insertRawRecords(user, [
    ...plan.raw,
    ...workouts.map((w) => rawRecord(HEALTH_BRIDGE_RECORD_TYPES.workout, w)),
    ...sessions.map((s) => sleepRawRecord(s, device)),
  ])
  const originOf = healthBridgeOrigins(batch)
  const { activities, rejected: rejectedSleeps } = await newActivities(
    deps,
    user,
    workouts,
    sessions,
    originOf,
  )
  if (activities.length > 0) await deps.insertActivities(user, activities)

  await deleteRecords(deps, user, batch)

  const sleepSpan = spanOf(sessions.flatMap((s) => [Date.parse(s.start_time), Date.parse(s.end_time)]))
  const replacesSleep = baseline.kind === 'replace' && sleepSpan !== null
  if (replacesSleep) {
    await deps.softDeleteSourceSleepsInSpan(
      user,
      SOURCE,
      HEALTH_BRIDGE_SLEEP_ID_PREFIX,
      { end: new Date(sleepSpan.end), start: new Date(sleepSpan.start) },
      sessions.map((s) => s.client_record_id),
      {
        device_id: device.id,
        installation_hash: device.installation_hash,
        record_type: HEALTH_BRIDGE_RECORD_TYPES.sleep_session,
      },
    )
  }

  const timezone = newestTimezone(plan)
  if (timezone && (await deps.getSettings(user)).tz_follows_device !== false) {
    await deps.upsertUserSettings(user, { device_timezone: timezone })
  }

  if (replacesSleep) await deps.setSleepResetEpoch(device.id, baseline.epoch)

  const heartRate = spanOf(plan.points.filter((p) => p.metric === 'heart_rate').map((p) => p.time.getTime()))
  if (heartRate) {
    await deps.enqueueCalorieComputation(user, new Date(heartRate.start), new Date(heartRate.end))
  }

  const written = spanOf([
    ...[...plan.points, ...catalog.points].map((p) => p.time.getTime()),
    ...plan.cumulative.flatMap((s) => [s.start.getTime(), s.end.getTime()]),
    ...[...plan.totals, ...plan.energy].flatMap(({ sample }) => [
      Date.parse(sample.start_time),
      Date.parse(sample.end_time),
    ]),
    ...activities.flatMap((a) => [a.start_time.getTime(), a.end_time.getTime()]),
  ])
  if (written) deps.onActivitySynced?.(user, '*', new Date(written.start), new Date(written.end))

  if (plan.not_stored.size > 0) {
    deps.log(`Health Bridge batch for ${user}: samples not stored: ${notStoredLine(plan.not_stored)}`)
  }
  await reportImplausible(deps, user, [
    ...plan.rejected.map(({ implausible, sample }) => ({
      ...implausible,
      origin: originOf(sample),
      time: new Date(sample.start_time),
    })),
    ...rejectedSleeps,
  ])
  return { kind: 'stored', receipt: batchReceipt(received) }
}
