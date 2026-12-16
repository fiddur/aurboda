import type { HrZoneThresholds, StoredExerciseCatalog } from '@aurboda/api-spec'
import type { IActivity } from '@fiddur/garmin-connect/dist/garmin/types/activity'
import type { GarminNapDTO, SleepData } from '@fiddur/garmin-connect/dist/garmin/types/sleep'

import type { Activity, Location, RawRecord, TimeSeriesPoint } from '../../db/types.ts'
import type { AddMealInput } from '../../services/meals.ts'
import type { ActivitySpan } from '../gps-precedence.ts'
import type {
  GarminActivityDetailResponse,
  GarminBodyBatteryData,
  GarminDailySummary,
  GarminHrvData,
  GarminIntensityMinutes,
  GarminRespirationData,
  GarminSpo2Data,
  GarminStressData,
  GarminTrainingReadiness,
  GarminTrainingReadinessEntry,
} from './client.ts'

import {
  activityTypeExists,
  adoptLegacyActivity,
  deleteGarminActivityWithWrongType,
  findActivityByExternalId,
  hasRawRecord,
  insertActivity,
  insertLocations,
  insertRawRecord,
  insertTimeSeries,
  landCatalogActivityType,
  replaceTimeSeriesInWindow,
  setGarminActivityFitSets,
  softDeleteSupersededLocations,
  upsertActivityTrack,
  writeDailyTotals,
} from '../../db/index.ts'
import { auditError, auditInfo, auditWarn } from '../../services/audit-log.ts'
import { dayStartInTz } from '../../services/day-keys.ts'
import { loadExerciseCatalog } from '../../services/exercise-catalog.ts'
import { aliasActivityData } from '../../services/item-value-aliases.ts'
import { applyItemValueKeysForWrite } from '../../services/item-value-identities.ts'
import { maxOf, minOf } from '../../services/numeric-extremes.ts'
import {
  GARMIN_HC_ORIGIN,
  garminActivityExternalId,
  garminSleepExternalId,
} from '../../services/source-identity.ts'
import { buildTrack, type TrackPoint } from '../../services/tracks.ts'
import { pushAll } from '../../utils.ts'
import { activityTrackSources, gpsPrecedenceSpan } from '../gps-precedence.ts'
import { type GarminSetNamingDeps, nameGarminSets } from './exercise-names.ts'
import { type FitActivity, fitToDetail, fitToSets } from './fit.ts'
import { storeGarminHrZones } from './hr-zones-store.ts'
import {
  garminKeyOnlyDataTypes,
  type GarminKeyOnlyDataType,
  isGarminKeyOnlyDataType,
} from './key-only-types.ts'
import { keyOnlyProcessors } from './process-key-types.ts'
import {
  dateAt,
  isBlankAnswer,
  isEmptyPayload,
  makeRaw,
  rawData,
  recordUnplaced,
  warnUnplaced,
} from './process-shared.ts'
import { garminSleepLevelsToStages, parseGarminGmt } from './sleep-stages.ts'

export { makeRaw } from './process-shared.ts'
export { garminSleepLevelsToStages } from './sleep-stages.ts'

export type GarminDataType =
  | 'dailySummary'
  | 'heartRate'
  | 'hrv'
  | 'sleep'
  | 'stress'
  | 'bodyBattery'
  | 'activities'
  | 'spo2'
  | 'respiration'
  | 'trainingReadiness'
  | 'intensityMinutes'
  | GarminKeyOnlyDataType

export const garminDataTypes: GarminDataType[] = [
  'dailySummary',
  'heartRate',
  'hrv',
  'sleep',
  'stress',
  'bodyBattery',
  'activities',
  'spo2',
  'respiration',
  'trainingReadiness',
  'intensityMinutes',
  ...garminKeyOnlyDataTypes,
]

/** Data types fetched once per sync rather than once per day: their answer has no date. */
export const undatedDataTypes: ReadonlySet<GarminDataType> = new Set<GarminDataType>(['heartRateZones'])

export interface GarminFitSetsDeps extends GarminSetNamingDeps {
  loadExerciseCatalog: () => StoredExerciseCatalog
  setGarminActivityFitSets: typeof setGarminActivityFitSets
}

/** What lets a FIT file's samples replace those its activity's JSON detail wrote. */
export interface GarminFitReplaceDeps {
  hasRawRecord: typeof hasRawRecord
  replaceTimeSeriesInWindow: typeof replaceTimeSeriesInWindow
}

export interface GarminProcessDeps {
  activityTypeExists: typeof activityTypeExists
  addMeal: (user: string, input: AddMealInput) => Promise<{ success: boolean; error?: string }>
  adoptLegacyActivity: typeof adoptLegacyActivity
  auditError: typeof auditError
  auditInfo: typeof auditInfo
  auditWarn: typeof auditWarn
  deleteGarminActivityWithWrongType: typeof deleteGarminActivityWithWrongType
  deleteMeal: (user: string, id: string) => Promise<{ success: boolean }>
  /** Absent, a FIT file's strength sets are not stored. */
  fitSets?: GarminFitSetsDeps
  /** Absent, a FIT file's samples are written next to any the JSON detail left. */
  fitReplace?: GarminFitReplaceDeps
  /** The stored row, whose title and end an item without a name or duration keeps; absent, the fallbacks are written. */
  findActivityByExternalId?: typeof findActivityByExternalId
  getUserTimezone: (user: string) => Promise<string>
  insertActivity: typeof insertActivity
  insertLocations: typeof insertLocations
  insertRawRecord: typeof insertRawRecord
  insertTimeSeries: typeof insertTimeSeries
  /** The type a catalogue type's rows land on (see `landCatalogActivityType`); null when there is none. */
  landCatalogActivityType: (user: string, name: string) => Promise<string | null>
  softDeleteSupersededLocations: typeof softDeleteSupersededLocations
  storeGarminHrZones: (user: string, zones: HrZoneThresholds) => Promise<void>
  upsertActivityTrack: typeof upsertActivityTrack
  writeDailyTotals: typeof writeDailyTotals
}

export interface ProcessActivityDetailOptions {
  /**
   * Span of the activity the detail belongs to. GPS from the detail takes
   * precedence over other sources across this whole range, not just the part
   * the downsampled track covers.
   */
  activitySpan?: ActivitySpan | null
  /** The activity row the detail belongs to; without it and its start no track is written. */
  activityId?: string
  /** The activity's start_time: the M origin of the written track. */
  activityStart?: Date
  onTrackWritten?: (user: string, activityId: string) => void
  deps?: GarminProcessDeps
}

/** The services are imported when called, so importing this module does not load the meals service. */
const defaultDeps: GarminProcessDeps = {
  activityTypeExists,
  addMeal: async (user, input) => (await import('../../services/meals.ts')).addMeal(user, input),
  adoptLegacyActivity,
  auditError,
  auditInfo,
  auditWarn,
  deleteGarminActivityWithWrongType,
  deleteMeal: async (user, id) => (await import('../../services/meals.ts')).deleteMealById(user, id),
  findActivityByExternalId,
  /** Built on use, so importing this module reads no export of a test's partial `db` mock. */
  get fitSets(): GarminFitSetsDeps {
    return { aliasActivityData, applyItemValueKeysForWrite, loadExerciseCatalog, setGarminActivityFitSets }
  },
  get fitReplace(): GarminFitReplaceDeps {
    return { hasRawRecord, replaceTimeSeriesInWindow }
  },
  getUserTimezone: async (user) => (await import('../../services/settings.ts')).getUserTimezone(user),
  insertActivity,
  insertLocations,
  insertRawRecord,
  insertTimeSeries,
  landCatalogActivityType: (user, name) => landCatalogActivityType(user, name),
  softDeleteSupersededLocations,
  storeGarminHrZones,
  upsertActivityTrack,
  writeDailyTotals: (user, totals, options) => writeDailyTotals(user, totals, options),
}

export { defaultDeps as defaultGarminProcessDeps }

/**
 * Garmin activity typeKeys that should be mapped to a different activity type name.
 * Aligns Garmin naming with Health Connect exercise type names from api-spec
 * so cross-source merge and same-type merge work correctly.
 */
const garminTypeKeyOverrides: Record<string, string> = {
  breathwork: 'meditation',
  casual_walking: 'walking',
  // Garmin uses modifier_noun, HC uses noun_modifier
  indoor_rowing: 'rowing_machine',
  pool_swimming: 'swimming_pool',
  open_water_swimming: 'swimming_open_water',
  stair_stepper: 'stair_climbing_machine',
  stationary_biking: 'biking_stationary',
  treadmill_running: 'running_treadmill',
}

const fallbackActivityType = 'other_workout'

/**
 * Garmin revises sport keys in place and marks the new shape with a version
 * suffix (`rowing_v2`, `indoor_rowing_v2`, …). The suffix carries no meaning
 * for us, so drop it and resolve the unversioned key.
 */
const stripVersionSuffix = (typeKey: string): string => typeKey.replace(/_v\d+$/, '')

export interface ResolvedActivityType {
  activity_type: string
  /** The original Garmin typeKey, kept only when it could not be mapped. */
  unmapped_key?: string
}

/**
 * Resolve a Garmin typeKey to an activity type that exists in
 * activity_type_definitions. Unknown keys degrade to `other_workout` instead of
 * failing the insert on the activities → activity_type_definitions foreign key,
 * which would abort the rest of the batch and every day of the sync range.
 */
export const resolveGarminActivityType = async (
  user: string,
  typeKey: string,
  deps: GarminProcessDeps,
  cache: Map<string, ResolvedActivityType> = new Map(),
): Promise<ResolvedActivityType> => {
  const cached = cache.get(typeKey)
  if (cached) return cached

  const unversioned = stripVersionSuffix(typeKey)
  const mapped = garminTypeKeyOverrides[typeKey] ?? garminTypeKeyOverrides[unversioned] ?? unversioned
  const resolved: ResolvedActivityType = (await deps.activityTypeExists(user, mapped))
    ? { activity_type: mapped }
    : { activity_type: fallbackActivityType, unmapped_key: typeKey }

  if (resolved.unmapped_key) {
    // Warn once per distinct key (the cache below makes this cheap) so a new
    // Garmin sport shows up in the audit log instead of only being discoverable
    // by grepping data.garmin_type_key afterwards.
    deps.auditWarn(
      user,
      'sync',
      `⚠️ Unmapped Garmin activity type "${typeKey}" stored as ${resolved.activity_type}`,
      { garmin_type_key: typeKey, resolved_name: mapped, stored_as: resolved.activity_type },
    )
  }

  cache.set(typeKey, resolved)
  return resolved
}

/** `requestedDate` (YYYY-MM-DD) keys the raw record of a payload that carries no date of its own. */
export const processGarminData = async (
  user: string,
  dataType: GarminDataType,
  data: unknown,
  deps: GarminProcessDeps = defaultDeps,
  requestedDate?: string,
): Promise<number> => {
  if (data == null) return 0
  if (isGarminKeyOnlyDataType(dataType)) return keyOnlyProcessors[dataType](user, data, deps, requestedDate)

  switch (dataType) {
    case 'dailySummary':
      return processDailySummary(user, data as GarminDailySummary, deps)
    case 'heartRate':
      return processHeartRate(user, data, deps)
    case 'hrv':
      return processHrv(user, data as GarminHrvData, deps, requestedDate)
    case 'sleep':
      return processSleep(user, data as SleepData, deps)
    case 'stress':
      return processStress(user, data as GarminStressData, deps)
    case 'bodyBattery':
      return processBodyBattery(user, data as GarminBodyBatteryData[], deps)
    case 'activities':
      return processActivities(user, data as IActivity[], deps)
    case 'spo2':
      return processSpo2(user, data as GarminSpo2Data, deps)
    case 'respiration':
      return processRespiration(user, data as GarminRespirationData, deps)
    case 'trainingReadiness':
      return processTrainingReadiness(user, data as GarminTrainingReadiness, deps, requestedDate)
    case 'intensityMinutes':
      return processIntensityMinutes(user, data as GarminIntensityMinutes, deps, requestedDate)
  }
}

const processDailySummary = async (
  user: string,
  data: GarminDailySummary,
  deps: GarminProcessDeps,
): Promise<number> => {
  if (!data?.calendarDate) return 0

  const time = dateAt(data.calendarDate)
  await deps.insertRawRecord(
    user,
    makeRaw('garmin_daily_summary', `garmin-summary-${data.calendarDate}`, time, data),
  )

  const totals = figures([
    ['steps', data.totalSteps, 'count'],
    ['distance', data.totalDistanceMeters, 'm'],
    ['floors_climbed', data.floorsAscended, 'count'],
    ['calories_active', data.activeKilocalories, 'kcal'],
    ['calories_total', data.totalKilocalories, 'kcal'],
    ['resting_heart_rate', data.restingHeartRate, 'bpm'],
    ['stress_level', data.averageStressLevel, 'score'],
    ['spo2', data.averageSpo2, 'percent'],
  ])
  await writeDayFigures(user, data.calendarDate, totals, deps, garminDayStart(data))
  return 1
}

/**
 * One figure per day, at the day's start: Garmin's own when the feed carries it, else local midnight in the
 * user's zone, else noon UTC. The sleep, stress and SpO2 feeds write some of the daily summary's metrics too,
 * so they all go through here and keep one row per day, moving the one an older version left at noon. A metric
 * that also has the day's samples under the same source keeps its noon row: that row may be a real sample.
 * Without Garmin's start, a date already written stays at its instant, so a later sleep does not move the
 * summary's row off Garmin's start.
 */
const writeDayFigures = async (
  user: string,
  calendarDate: string,
  dayFigures: Figure[],
  deps: GarminProcessDeps,
  garminStart: Date | null = null,
): Promise<void> => {
  if (dayFigures.length === 0) return
  const start = garminStart ?? (await userDayStart(user, calendarDate, deps))
  const totalsOf = (list: Figure[]) =>
    list.map((figure) => ({ ...figure, date: calendarDate, source: 'garmin' as const, time: start }))
  const sampled = dayFigures.filter((figure) => SAMPLED_DAY_METRICS.has(figure.metric))
  const unsampled = dayFigures.filter((figure) => !SAMPLED_DAY_METRICS.has(figure.metric))
  const keepIndexedTime = garminStart === null
  if (unsampled.length > 0) {
    await deps.writeDailyTotals(user, totalsOf(unsampled), {
      keepIndexedTime,
      legacyTime: dateAt(calendarDate),
    })
  }
  if (sampled.length > 0) await deps.writeDailyTotals(user, totalsOf(sampled), { keepIndexedTime })
}

const SAMPLED_DAY_METRICS = new Set(['stress_level', 'spo2'])

interface Figure {
  metric: string
  unit: string
  value: number
}

/** The entries with a positive value. */
const figures = (entries: [string, number | null | undefined, string][]): Figure[] =>
  entries.flatMap(([metric, value, unit]) => (value != null && value > 0 ? [{ metric, unit, value }] : []))

const HOUR_MS = 3_600_000

/** Garmin's own start of the summary's day, when it carries one that is the local midnight of its date in some zone. */
const garminDayStart = (data: GarminDailySummary): Date | null => {
  const midnightUtc = Date.parse(`${data.calendarDate}T00:00:00Z`)
  const startsTheDate = (start: Date | null): start is Date => {
    if (!start) return false
    const offset = midnightUtc - start.getTime()
    return offset >= -12 * HOUR_MS && offset <= 14 * HOUR_MS
  }
  return [data.startTimeGmt, data.wellnessStartTimeGmt].map(parseGarminGmt).find(startsTheDate) ?? null
}

const userDayStart = async (user: string, calendarDate: string, deps: GarminProcessDeps): Promise<Date> => {
  const tz = await deps.getUserTimezone(user)
  return tz ? dayStartInTz(calendarDate, tz) : dateAt(calendarDate)
}

/** Flatten a single HR entry (which may be nested) into [timestamp, value] pairs. */
const flattenHrEntry = (entry: unknown[]): [number, number][] => {
  if (!Array.isArray(entry) || entry.length < 2) return []
  const flat = Array.isArray(entry[0]) ? entry : [entry]
  return (flat as [number, number][]).filter(([ts, value]) => ts && value && value > 0)
}

const processHeartRate = async (user: string, data: unknown, deps: GarminProcessDeps): Promise<number> => {
  const hr = data as {
    calendarDate?: string
    restingHeartRate?: number
    heartRateValues?: [number, number][][] | null
  }
  if (!hr?.calendarDate) return 0

  const time = dateAt(hr.calendarDate)
  await deps.insertRawRecord(user, makeRaw('garmin_heart_rate', `garmin-hr-${hr.calendarDate}`, time, data))

  const points: TimeSeriesPoint[] = (hr.heartRateValues ?? []).flatMap(flattenHrEntry).map(([ts, value]) => ({
    metric: 'heart_rate' as const,
    source: 'garmin' as const,
    time: new Date(ts),
    unit: 'bpm',
    value,
  }))

  if (points.length > 0) await deps.insertTimeSeries(user, points)
  return points.length > 0 ? 1 : 0
}

const processHrv = async (
  user: string,
  data: GarminHrvData,
  deps: GarminProcessDeps,
  requestedDate?: string,
): Promise<number> => {
  const summary = data?.hrvSummary ?? data
  if (!summary?.calendarDate) {
    return recordUnplaced(user, 'hrv', 'garmin_hrv', 'garmin-hrv', data, requestedDate, deps)
  }

  const time = dateAt(summary.calendarDate)
  await deps.insertRawRecord(user, makeRaw('garmin_hrv', `garmin-hrv-${summary.calendarDate}`, time, data))

  const points = hrvReadingPoints(data.hrvReadings)
  const lastNightAvg = summary.lastNightAvg ?? 0
  if (lastNightAvg > 0) {
    points.unshift({ metric: 'hrv_rmssd', source: 'garmin', time, unit: 'ms', value: lastNightAvg })
  }
  if (points.length > 0) await deps.insertTimeSeries(user, points)
  return 1
}

/** The 5-minute readings of the night, at their `readingTimeGMT` (a GMT time without a zone). */
const hrvReadingPoints = (readings: unknown): TimeSeriesPoint[] =>
  (Array.isArray(readings) ? readings : []).flatMap((reading): TimeSeriesPoint[] => {
    if (reading === null || typeof reading !== 'object') return []
    const { hrvValue, readingTimeGMT } = reading as { hrvValue?: unknown; readingTimeGMT?: unknown }
    const time = typeof readingTimeGMT === 'string' ? parseGarminGmt(readingTimeGMT) : null
    return time && typeof hrvValue === 'number' && hrvValue > 0
      ? [{ metric: 'hrv_rmssd', source: 'garmin', time, unit: 'ms', value: hrvValue }]
      : []
  })

/**
 * Build a sleep activity record from the daily sleep DTO. Keyed by calendar
 * date (`garmin-sleep-<date>`), the same id the Health Connect processor
 * derives for a Garmin-written sleep session, so both paths share one row (#1080).
 */
const buildSleepActivity = (data: SleepData): Activity | null => {
  const dto = data.dailySleepDTO
  const startTime = dto.sleepStartTimestampGMT ? new Date(dto.sleepStartTimestampGMT) : null
  const endTime = dto.sleepEndTimestampGMT ? new Date(dto.sleepEndTimestampGMT) : null
  if (!startTime || !endTime) return null

  // An empty timeline is left out so the upsert keeps stages Health Connect wrote.
  const stages = garminSleepLevelsToStages(data.sleepLevels)
  return {
    activity_type: 'sleep',
    data: {
      awake_seconds: dto.awakeSleepSeconds,
      deep_sleep_seconds: dto.deepSleepSeconds,
      light_sleep_seconds: dto.lightSleepSeconds,
      rem_sleep_seconds: dto.remSleepSeconds,
      sleep_score: dto.sleepScores?.overall?.value,
      ...(stages.length > 0 ? { stages } : {}),
    },
    end_time: endTime,
    external_id: garminSleepExternalId(dto.calendarDate),
    source: 'garmin',
    start_time: startTime,
    title: 'Sleep',
  }
}

const buildNapActivity = (nap: GarminNapDTO): Activity | null => {
  const startTime = parseGarminGmt(nap.napStartTimestampGMT)
  const endTime = parseGarminGmt(nap.napEndTimestampGMT)
  if (!startTime || !endTime) return null

  return {
    activity_type: 'nap',
    data: {
      nap_feedback: nap.napFeedback ?? undefined,
      nap_time_seconds: nap.napTimeSec,
    },
    end_time: endTime,
    external_id: `garmin-nap-${nap.napStartTimestampGMT}`,
    source: 'garmin',
    start_time: startTime,
    title: 'Nap',
  }
}

const buildSleepTimeSeries = (data: SleepData, time: Date): TimeSeriesPoint[] => {
  const dto = data.dailySleepDTO
  const points: TimeSeriesPoint[] = []

  if (dto.sleepScores?.overall?.value) {
    points.push({
      metric: 'sleep_score',
      source: 'garmin',
      time,
      unit: 'score',
      value: dto.sleepScores.overall.value,
    })
  }
  if (data.avgOvernightHrv > 0) {
    points.push({ metric: 'hrv_rmssd', source: 'garmin', time, unit: 'ms', value: data.avgOvernightHrv })
  }
  if (data.sleepHeartRate?.length) {
    for (const hr of data.sleepHeartRate) {
      if (hr.value > 0 && hr.startGMT) {
        points.push({
          metric: 'heart_rate',
          source: 'garmin',
          time: new Date(hr.startGMT),
          unit: 'bpm',
          value: hr.value,
        })
      }
    }
  }

  return points
}

const processSleep = async (user: string, data: SleepData, deps: GarminProcessDeps): Promise<number> => {
  const dto = data?.dailySleepDTO
  if (!dto?.calendarDate) return 0

  const time = dateAt(dto.calendarDate)
  await deps.insertRawRecord(user, makeRaw('garmin_sleep', `garmin-sleep-${dto.calendarDate}`, time, data))

  const activity = buildSleepActivity(data)
  if (activity) {
    // Claim the row written before sleep had an external id (same start), or
    // the Health Connect copy of this night, so the upsert enriches it.
    await deps.adoptLegacyActivity(user, { external_id: activity.external_id!, source: 'garmin' }, [
      {
        activity_type: 'sleep',
        kind: 'source_type_start',
        source: 'garmin',
        start_time: activity.start_time,
      },
      {
        activity_type: 'sleep',
        kind: 'source_type_start',
        source: 'health_connect',
        start_time: activity.start_time,
      },
    ])
    await deps.insertActivity(user, activity)
  }

  for (const nap of dto.dailyNapDTOS ?? []) {
    const napActivity = buildNapActivity(nap)
    if (napActivity) await deps.insertActivity(user, napActivity)
  }

  const points = buildSleepTimeSeries(data, time)
  if (points.length > 0) await deps.insertTimeSeries(user, points)
  await writeDayFigures(
    user,
    dto.calendarDate,
    figures([['resting_heart_rate', data.restingHeartRate, 'bpm']]),
    deps,
  )
  return 1
}

const processStress = async (
  user: string,
  data: GarminStressData,
  deps: GarminProcessDeps,
): Promise<number> => {
  if (!data?.calendarDate) return 0

  const time = dateAt(data.calendarDate)
  await deps.insertRawRecord(user, makeRaw('garmin_stress', `garmin-stress-${data.calendarDate}`, time, data))

  const points: TimeSeriesPoint[] = (data.stressValuesArray ?? [])
    .filter(([ts, value]) => ts && value > 0)
    .map(([ts, value]) => ({
      metric: 'stress_level' as const,
      source: 'garmin' as const,
      time: new Date(ts),
      unit: 'score',
      value,
    }))

  if (points.length > 0) {
    await deps.insertTimeSeries(user, points)
  } else {
    await writeDayFigures(
      user,
      data.calendarDate,
      figures([['stress_level', data.overallStressLevel, 'score']]),
      deps,
    )
  }
  return 1
}

const processBodyBattery = async (
  user: string,
  data: GarminBodyBatteryData[],
  deps: GarminProcessDeps,
): Promise<number> => {
  if (!Array.isArray(data) || data.length === 0) return 0

  let count = 0
  for (const day of data) {
    if (!day?.date) continue

    const time = dateAt(day.date)
    await deps.insertRawRecord(user, makeRaw('garmin_body_battery', `garmin-bb-${day.date}`, time, day))

    const points: TimeSeriesPoint[] = []

    if (day.bodyBatteryValuesArray?.length) {
      for (const [ts, value] of day.bodyBatteryValuesArray) {
        if (ts && value != null && value >= 0) {
          points.push({ metric: 'body_battery', source: 'garmin', time: new Date(ts), unit: 'score', value })
        }
      }
    }

    if (points.length === 0 && day.charged > 0) {
      points.push({ metric: 'body_battery', source: 'garmin', time, unit: 'score', value: day.charged })
    }

    if (points.length > 0) await deps.insertTimeSeries(user, points)
    count++
  }
  return count
}

/** An item without a name or a duration (a pushed manual edit) keeps the stored row's title and end. */
const activityTitleAndEnd = async (
  user: string,
  act: IActivity,
  startTime: Date,
  deps: GarminProcessDeps,
): Promise<{ title: string | undefined; end: Date }> => {
  const durationSeconds = act.duration || act.elapsedDuration || 0
  const computedEnd = new Date(startTime.getTime() + durationSeconds * 1000)
  if (act.activityName && durationSeconds) return { end: computedEnd, title: act.activityName }
  const stored = await deps.findActivityByExternalId?.(
    user,
    'garmin',
    garminActivityExternalId(act.activityId),
  )
  const keepEnd = !durationSeconds && stored?.end_time !== undefined && stored.end_time > startTime
  return {
    end: keepEnd && stored?.end_time ? stored.end_time : computedEnd,
    title: act.activityName || stored?.title,
  }
}

const processActivity = async (
  user: string,
  act: IActivity,
  deps: GarminProcessDeps,
  typeCache: Map<string, ResolvedActivityType>,
): Promise<void> => {
  const externalId = garminActivityExternalId(act.activityId)
  const startTime = new Date(act.startTimeGMT || act.beginTimestamp)
  const { end: endTime, title } = await activityTitleAndEnd(user, act, startTime, deps)

  await deps.insertRawRecord(user, makeRaw('garmin_activity', externalId, startTime, act))

  const activityTypeKey = act.activityType?.typeKey ?? 'unknown'
  const resolved = await resolveGarminActivityType(user, activityTypeKey, deps, typeCache)
  const exerciseTitle = title || activityTypeKey

  // Legacy rows (no external_id) with a different type are removed so a
  // re-sync after a type-mapping change doesn't leave a duplicate; keyed rows
  // are simply updated in place by the upsert below.
  await deps.deleteGarminActivityWithWrongType(user, act.activityId, resolved.activity_type)

  // Claim the row this activity may already have — written by an older sync
  // without an external id, or by Health Connect from the Garmin app — so the
  // upsert enriches it instead of adding a second row (#1080).
  await deps.adoptLegacyActivity(user, { external_id: externalId, source: 'garmin' }, [
    { garmin_activity_id: act.activityId, kind: 'garmin_activity_id' },
    { client_record_id: String(act.activityId), data_origin: GARMIN_HC_ORIGIN, kind: 'hc_client_record' },
  ])

  const activity: Activity = {
    activity_type: resolved.activity_type,
    data: {
      average_hr: act.averageHR,
      calories: act.calories,
      distance: act.distance,
      elevation_gain: act.elevationGain,
      garmin_activity_id: act.activityId,
      ...(resolved.unmapped_key ? { garmin_type_key: resolved.unmapped_key } : {}),
      max_hr: act.maxHR,
      steps: act.steps,
      vo2_max: act.vO2MaxValue,
    },
    end_time: endTime,
    external_id: externalId,
    source: 'garmin',
    start_time: startTime,
    title: exerciseTitle,
  }
  await deps.insertActivity(user, activity)

  const points: TimeSeriesPoint[] = []
  if (act.vO2MaxValue > 0) {
    points.push({
      metric: 'vo2_max',
      source: 'garmin',
      time: startTime,
      unit: 'mL/kg/min',
      value: act.vO2MaxValue,
    })
  }

  if (points.length > 0) await deps.insertTimeSeries(user, points)
}

const processActivities = async (
  user: string,
  data: IActivity[],
  deps: GarminProcessDeps,
): Promise<number> => {
  if (!Array.isArray(data) || data.length === 0) return 0

  const typeCache = new Map<string, ResolvedActivityType>()
  let count = 0
  for (const act of data) {
    if (!act?.activityId) continue

    // One bad activity must not cost us the rest of the batch — Garmin returns
    // the most recent activities on every day of the sync range, so a persistent
    // failure here would otherwise block every later activity indefinitely.
    try {
      await processActivity(user, act, deps, typeCache)
      count++
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      await deps.auditError(user, 'sync', `Failed to process Garmin activity ${act.activityId}`, {
        error: message,
      })
    }
  }
  return count
}

const processSpo2 = async (user: string, data: GarminSpo2Data, deps: GarminProcessDeps): Promise<number> => {
  if (!data?.calendarDate) return 0

  const time = dateAt(data.calendarDate)
  await deps.insertRawRecord(user, makeRaw('garmin_spo2', `garmin-spo2-${data.calendarDate}`, time, data))

  const rows = data as GarminSpo2Data & Record<string, unknown>
  const singles = spo2RowPoints(
    rows.spO2SingleValues,
    rows.spO2SingleValuesDescriptorList ?? rows.spO2ValueDescriptorsDTOList,
  )
  const points =
    singles.length > 0
      ? singles
      : spo2RowPoints(rows.spO2HourlyAverages, rows.spO2HourlyAveragesDescriptorList)
  if (points.length > 0) await deps.insertTimeSeries(user, points)
  await writeDayFigures(user, data.calendarDate, figures([['spo2', data.averageSpO2, 'percent']]), deps)
  return 1
}

/** A sample's time: epoch milliseconds (from 1e11 up), epoch seconds, or a GMT string. */
const sampleTime = (value: unknown): Date | null => {
  if (typeof value === 'number') {
    return Number.isFinite(value) && value > 0 ? new Date(value >= 1e11 ? value : value * 1000) : null
  }
  return typeof value === 'string' ? parseGarminGmt(value) : null
}

const firstOf = <T>(guard: (value: unknown) => value is T, ...values: unknown[]): T | undefined =>
  values.find(guard)

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)
const isString = (value: unknown): value is string => typeof value === 'string'

/**
 * The timestamp and SpO2 columns of a row, by the descriptor list next to the rows (whose field names
 * differ between the single values and the hourly averages); columns 0 and 1 where it names none.
 */
const spo2Columns = (descriptors: unknown): { time: number; value: number } => {
  let time: number | undefined
  let value: number | undefined
  for (const descriptor of Array.isArray(descriptors) ? descriptors : []) {
    if (descriptor === null || typeof descriptor !== 'object') continue
    const d = descriptor as Record<string, unknown>
    const index = firstOf(isNumber, d.spo2ValueDescriptorIndex, d.spo2ValueDescIndex, d.index)
    const key = firstOf(isString, d.spo2ValueDescriptorKey, d.spo2ValueDescKey, d.key)?.toLowerCase()
    if (index === undefined || key === undefined) continue
    if (time === undefined && key.includes('timestamp')) time = index
    else if (value === undefined && key.includes('spo2') && !key.includes('confidence')) value = index
  }
  return { time: time ?? 0, value: value ?? 1 }
}

const spo2RowPoints = (rows: unknown, descriptors: unknown): TimeSeriesPoint[] => {
  if (!Array.isArray(rows)) return []
  const columns = spo2Columns(descriptors)
  return rows.flatMap((row): TimeSeriesPoint[] => {
    if (!Array.isArray(row)) return []
    const time = sampleTime(row[columns.time])
    const value: unknown = row[columns.value]
    return time && isNumber(value) && value > 0 && value <= 100
      ? [{ metric: 'spo2', source: 'garmin', time, unit: 'percent', value }]
      : []
  })
}

const processRespiration = async (
  user: string,
  data: GarminRespirationData,
  deps: GarminProcessDeps,
): Promise<number> => {
  if (!data?.calendarDate) return 0

  const time = dateAt(data.calendarDate)
  await deps.insertRawRecord(
    user,
    makeRaw('garmin_respiration', `garmin-resp-${data.calendarDate}`, time, data),
  )

  const points = respirationSamplePoints(
    (data as GarminRespirationData & Record<string, unknown>).respirationValuesArray,
  )
  if (data.avgWakingRespirationValue > 0) {
    points.unshift({
      metric: 'respiratory_rate',
      source: 'garmin',
      time,
      unit: 'brpm',
      value: data.avgWakingRespirationValue,
    })
  }

  if (points.length > 0) await deps.insertTimeSeries(user, points)
  return 1
}

const respirationSamplePoints = (rows: unknown): TimeSeriesPoint[] =>
  (Array.isArray(rows) ? rows : []).flatMap((row): TimeSeriesPoint[] => {
    if (!Array.isArray(row)) return []
    const time = sampleTime(row[0])
    const value: unknown = row[1]
    return time && isNumber(value) && value > 0
      ? [{ metric: 'respiratory_rate', source: 'garmin', time, unit: 'brpm', value }]
      : []
  })

/** The entry Garmin computed last, by its `timestamp`; the first one when none carries it. */
const latestReadiness = (entries: GarminTrainingReadinessEntry[]): GarminTrainingReadinessEntry | undefined =>
  entries.reduce<GarminTrainingReadinessEntry | undefined>(
    (latest, entry) => (!latest || (entry.timestamp ?? '') > (latest.timestamp ?? '') ? entry : latest),
    undefined,
  )

/** The raw record is written before anything is read: no real answer of this endpoint has been seen yet. */
const processTrainingReadiness = async (
  user: string,
  data: GarminTrainingReadiness,
  deps: GarminProcessDeps,
  requestedDate?: string,
): Promise<number> => {
  if (isBlankAnswer(data)) return 0
  const entries = (Array.isArray(data) ? data : [data]).filter(
    (entry): entry is GarminTrainingReadinessEntry => entry !== null && typeof entry === 'object',
  )
  const entry = latestReadiness(entries)
  const date = entry?.calendarDate ?? requestedDate
  if (!date) {
    if (!isEmptyPayload(data)) warnUnplaced(user, 'trainingReadiness', data, undefined, deps)
    return 0
  }

  const time = dateAt(date)
  await deps.insertRawRecord(
    user,
    makeRaw('garmin_training_readiness', `garmin-tr-${date}`, time, rawData(data)),
  )

  if (!entry || !('score' in entry || 'overallScore' in entry)) {
    if (!isEmptyPayload(data)) warnUnplaced(user, 'trainingReadiness', data, date, deps)
    return 1
  }

  const score = entry.score ?? entry.overallScore
  if (score != null && score > 0) {
    await deps.insertTimeSeries(user, [
      { metric: 'training_readiness', source: 'garmin', time, unit: 'score', value: score },
    ])
  }
  return 1
}

const intensityMinuteKeys = [
  'moderateMinutes',
  'vigorousMinutes',
  'moderateIntensityMinutes',
  'vigorousIntensityMinutes',
] as const

const processIntensityMinutes = async (
  user: string,
  data: GarminIntensityMinutes,
  deps: GarminProcessDeps,
  requestedDate?: string,
): Promise<number> => {
  if (!data?.calendarDate) {
    return recordUnplaced(
      user,
      'intensityMinutes',
      'garmin_intensity_minutes',
      'garmin-im',
      data,
      requestedDate,
      deps,
    )
  }

  const time = dateAt(data.calendarDate)
  await deps.insertRawRecord(
    user,
    makeRaw('garmin_intensity_minutes', `garmin-im-${data.calendarDate}`, time, data),
  )

  if (!intensityMinuteKeys.some((key) => key in data)) {
    warnUnplaced(user, 'intensityMinutes', data, data.calendarDate, deps)
    return 1
  }

  const moderate = data.moderateMinutes ?? data.moderateIntensityMinutes ?? 0
  const vigorous = data.vigorousMinutes ?? data.vigorousIntensityMinutes ?? 0
  const totalMinutes = moderate + vigorous * 2
  if (totalMinutes > 0) {
    await deps.insertTimeSeries(user, [
      { metric: 'intensity_minutes', source: 'garmin', time, unit: 'min', value: totalMinutes },
    ])
  }
  return 1
}

// Per-second metrics come from /activity-service/activity/{id}/details.

interface DetailMetricMapping {
  metric: string
  unit: string
  /** Allow zero and negative values (e.g. elevation, vertical speed). Default: filter <= 0. */
  allowNegative?: boolean
  /** Transform the raw value (e.g. cm → m). */
  transform?: (v: number) => number
}

const DETAIL_METRIC_MAP: Record<string, DetailMetricMapping> = {
  directBodyBattery: { metric: 'body_battery', unit: 'score' },
  directCurrentStress: { metric: 'stress_level', unit: 'score' },
  directDoubleCadence: { metric: 'run_cadence', unit: 'spm' },
  directElevation: { allowNegative: true, metric: 'elevation', unit: 'm' },
  directGradeAdjustedSpeed: { metric: 'grade_adjusted_speed', unit: 'm/s' },
  directGroundContactTime: { metric: 'ground_contact_time', unit: 'ms' },
  directHeartRate: { metric: 'heart_rate', unit: 'bpm' },
  directPerformanceCondition: { allowNegative: true, metric: 'performance_condition', unit: 'score' },
  directPower: { metric: 'power', unit: 'W' },
  directRespirationRate: { metric: 'respiratory_rate', unit: 'brpm' },
  directSpeed: { metric: 'speed', unit: 'm/s' },
  directStrideLength: { metric: 'stride_length', transform: (v) => v / 100, unit: 'm' },
  directVerticalOscillation: { metric: 'vertical_oscillation', unit: 'cm' },
  directVerticalRatio: { metric: 'vertical_ratio', unit: 'percent' },
  directVerticalSpeed: { allowNegative: true, metric: 'vertical_speed', unit: 'm/s' },
}

/**
 * Extract a numeric value from a Garmin metric entry.
 * Some values are plain numbers, others are {source, parsedValue} objects.
 */
export const extractNumericValue = (value: unknown): number | null => {
  if (value == null) return null
  if (typeof value === 'number') return value
  if (typeof value === 'object' && 'parsedValue' in (value as Record<string, unknown>)) {
    const parsed = (value as { parsedValue: unknown }).parsedValue
    return typeof parsed === 'number' ? parsed : null
  }
  return null
}

const buildMetricIndexMap = (
  descriptors: GarminActivityDetailResponse['metricDescriptors'],
): Map<string, number> => {
  const map = new Map<string, number>()
  for (const desc of descriptors ?? []) {
    if (desc) map.set(desc.key, desc.metricsIndex)
  }
  return map
}

const extractDetailPoints = (
  metrics: unknown[],
  time: Date,
  indexMap: Map<string, number>,
): TimeSeriesPoint[] => {
  const points: TimeSeriesPoint[] = []
  for (const [garminKey, mapping] of Object.entries(DETAIL_METRIC_MAP)) {
    const idx = indexMap.get(garminKey)
    if (idx === undefined) continue
    const raw = extractNumericValue(metrics[idx])
    if (raw == null) continue
    if (!mapping.allowNegative && raw <= 0) continue
    const value = mapping.transform ? mapping.transform(raw) : raw
    points.push({ metric: mapping.metric, source: 'garmin', time, unit: mapping.unit, value })
  }
  return points
}

const extractGpsPoint = (metrics: unknown[], time: Date, latIdx: number, lonIdx: number): Location | null => {
  const lat = extractNumericValue(metrics[latIdx])
  const lon = extractNumericValue(metrics[lonIdx])
  if (lat == null || lon == null || (lat === 0 && lon === 0)) return null
  return { lat, lon, source: 'garmin' as const, time }
}

/** GPS downsampling interval for `locations` in milliseconds (0 = keep every sample). */
const GPS_DOWNSAMPLE_MS = 0

/** Extract GPS locations from geoPolylineDTO (fallback when metrics lack lat/lon). */
const extractPolylineGps = (data: GarminActivityDetailResponse): Location[] => {
  const polyline = data.geoPolylineDTO?.polyline
  if (!polyline?.length) return []

  const gpsPoints: Location[] = []
  let lastTime = 0

  for (const point of polyline) {
    const ts = point.timestampGMT
    if (!ts || ts <= 0) continue
    if (point.lat === 0 && point.lon === 0) continue
    if (ts - lastTime < GPS_DOWNSAMPLE_MS) continue

    gpsPoints.push({ lat: point.lat, lon: point.lon, source: 'garmin' as const, time: new Date(ts) })
    lastTime = ts
  }

  return gpsPoints
}

const extractMetricsAndGps = (
  data: GarminActivityDetailResponse,
): { gpsPoints: Location[]; points: TimeSeriesPoint[] } => {
  const indexMap = buildMetricIndexMap(data.metricDescriptors)
  const tsIdx = indexMap.get('directTimestamp')
  if (tsIdx === undefined) return { gpsPoints: [], points: [] }

  const latIdx = indexMap.get('directLatitude')
  const lonIdx = indexMap.get('directLongitude')

  const points: TimeSeriesPoint[] = []
  const gpsPoints: Location[] = []
  let lastGpsTime = 0

  for (const entry of data.activityDetailMetrics) {
    const ts = extractNumericValue(entry.metrics[tsIdx])
    if (!ts || ts <= 0) continue
    const time = new Date(ts)

    pushAll(points, extractDetailPoints(entry.metrics, time, indexMap))

    if (latIdx !== undefined && lonIdx !== undefined && ts - lastGpsTime >= GPS_DOWNSAMPLE_MS) {
      const gps = extractGpsPoint(entry.metrics, time, latIdx, lonIdx)
      if (gps) {
        gpsPoints.push(gps)
        lastGpsTime = ts
      }
    }
  }

  if (gpsPoints.length === 0) {
    pushAll(gpsPoints, extractPolylineGps(data))
  }

  return { gpsPoints, points }
}

const polylineTrackPoints = (data: GarminActivityDetailResponse): TrackPoint[] =>
  (data.geoPolylineDTO?.polyline ?? []).flatMap((point) =>
    point.timestampGMT && point.timestampGMT > 0
      ? [{ alt: point.altitude ?? null, lat: point.lat, lon: point.lon, time: new Date(point.timestampGMT) }]
      : [],
  )

/** Every GPS sample of an activity detail, for the activity track; geoPolylineDTO when the metrics carry none. */
export const extractTrackPoints = (data: GarminActivityDetailResponse): TrackPoint[] => {
  const indexMap = buildMetricIndexMap(data.metricDescriptors)
  const tsIdx = indexMap.get('directTimestamp')
  const latIdx = indexMap.get('directLatitude')
  const lonIdx = indexMap.get('directLongitude')
  const altIdx = indexMap.get('directElevation')

  const points: TrackPoint[] = []
  if (tsIdx !== undefined && latIdx !== undefined && lonIdx !== undefined) {
    for (const entry of data.activityDetailMetrics ?? []) {
      const ts = extractNumericValue(entry.metrics[tsIdx])
      const lat = extractNumericValue(entry.metrics[latIdx])
      const lon = extractNumericValue(entry.metrics[lonIdx])
      if (!ts || ts <= 0 || lat == null || lon == null) continue
      const alt = altIdx === undefined ? null : extractNumericValue(entry.metrics[altIdx])
      points.push({ alt, lat, lon, time: new Date(ts) })
    }
  }
  return points.length > 0 ? points : polylineTrackPoints(data)
}

interface ExtractedDetail {
  garminActivityId: number
  points: TimeSeriesPoint[]
  gpsPoints: Location[]
  trackPoints: TrackPoint[]
  raw: RawRecord | null
  /** The window whose earlier `garmin` samples of the points' metrics the points replace. */
  replaceWindow?: { start: Date; end: Date } | null
}

/**
 * The writing half both detail sources share: the raw record, the time series, GPS with
 * precedence over other sources across the activity span, and the track.
 */
const writeActivityDetail = async (
  user: string,
  { garminActivityId, gpsPoints, points, raw, replaceWindow, trackPoints }: ExtractedDetail,
  {
    activityId,
    activitySpan,
    activityStart,
    deps = defaultDeps,
    onTrackWritten,
  }: ProcessActivityDetailOptions,
): Promise<number> => {
  if (raw) await deps.insertRawRecord(user, raw)
  if (points.length > 0 && replaceWindow && deps.fitReplace) {
    await deps.fitReplace.replaceTimeSeriesInWindow(
      user,
      'garmin',
      points,
      replaceWindow.start,
      replaceWindow.end,
    )
  } else if (points.length > 0) {
    await deps.insertTimeSeries(user, points)
  }

  if (gpsPoints.length > 0) {
    const span = gpsPrecedenceSpan(gpsPoints, activitySpan)
    const replaced = span
      ? await deps.softDeleteSupersededLocations(user, activityTrackSources, span.start, span.end)
      : 0
    await deps.insertLocations(user, gpsPoints)

    if (span && replaced > 0) {
      deps.auditInfo(
        user,
        'sync',
        `🛰️ Garmin GPS took precedence over ${replaced} location point(s) from other sources`,
        {
          end: span.end.toISOString(),
          garmin_activity_id: garminActivityId,
          start: span.start.toISOString(),
        },
      )
    }
  }

  if (activityId && activityStart) {
    const track = buildTrack(trackPoints, activityStart)
    if (track) {
      await deps.upsertActivityTrack(user, {
        activity_id: activityId,
        ewkt: track.ewkt,
        full_resolution: true,
        source: 'garmin',
      })
      onTrackWritten?.(user, activityId)
    }
  }

  return points.length
}

const NO_METRICS = { gpsPoints: [], points: [], raw: null }

const extractJsonMetrics = (
  data: GarminActivityDetailResponse,
): Pick<ExtractedDetail, 'gpsPoints' | 'points' | 'raw'> => {
  if (!data.activityDetailMetrics?.length) return NO_METRICS

  const tsIdx = buildMetricIndexMap(data.metricDescriptors).get('directTimestamp')
  if (tsIdx === undefined) return NO_METRICS

  const firstTs = extractNumericValue(data.activityDetailMetrics[0]!.metrics[tsIdx])
  if (!firstTs) return NO_METRICS

  return {
    ...extractMetricsAndGps(data),
    raw: makeRaw(
      'garmin_activity_detail',
      `garmin-activity-detail-${data.activityId}`,
      new Date(firstTs),
      data,
    ),
  }
}

/** A detail with a polyline and no metrics still writes a track. */
export const processActivityDetail = async (
  user: string,
  data: GarminActivityDetailResponse,
  options: ProcessActivityDetailOptions = {},
): Promise<number> =>
  writeActivityDetail(
    user,
    { ...extractJsonMetrics(data), garminActivityId: data.activityId, trackPoints: extractTrackPoints(data) },
    options,
  )

/**
 * When the activity was synced through its JSON detail before, the window its samples lie in:
 * the activity's span widened to the file's samples. Null when there is nothing to replace.
 */
const jsonDetailWindow = async (
  user: string,
  garminActivityId: number,
  points: TimeSeriesPoint[],
  { activitySpan, deps = defaultDeps }: ProcessActivityDetailOptions,
): Promise<{ start: Date; end: Date } | null> => {
  if (points.length === 0 || !deps.fitReplace) return null
  const synced = await deps.fitReplace.hasRawRecord(
    user,
    'garmin',
    'garmin_activity_detail',
    `garmin-activity-detail-${garminActivityId}`,
  )
  if (!synced) return null
  const times = points.map((p) => p.time.getTime())
  if (activitySpan) times.push(activitySpan.start.getTime(), activitySpan.end.getTime())
  return { end: new Date(maxOf(times) ?? 0), start: new Date(minOf(times) ?? 0) }
}

/**
 * The activity's original FIT file in place of the JSON detail: the full recording. The raw
 * record keeps only its summary, under its own type, so the JSON detail's stays apart. `label`
 * names the activity in audits.
 */
export const processActivityFit = async (
  user: string,
  {
    fit,
    garminActivityId,
    label = `Garmin activity ${garminActivityId}`,
    rawExternalId = `garmin-activity-fit-${garminActivityId}`,
  }: { fit: FitActivity; garminActivityId: number; label?: string; rawExternalId?: string },
  options: ProcessActivityDetailOptions = {},
): Promise<number> => {
  const { gpsPoints, points, recordedAt, summary, trackPoints } = fitToDetail(
    fit,
    options.activityStart ?? new Date(),
  )
  const count = await writeActivityDetail(
    user,
    {
      garminActivityId,
      gpsPoints,
      points,
      raw: makeRaw('garmin_activity_fit', rawExternalId, recordedAt, summary),
      replaceWindow: await jsonDetailWindow(user, garminActivityId, points, options),
      trackPoints,
    },
    options,
  )
  if (options.activityId) await storeFitSets(user, fit, label, options.activityId, options.deps)
  return count
}

/**
 * The strength sets the file carries, stored on the row unless it is not strength training or the
 * login's reader already wrote it. A failure is audited and leaves the detail as written.
 */
const storeFitSets = async (
  user: string,
  fit: FitActivity,
  label: string,
  activityId: string,
  deps: GarminProcessDeps = defaultDeps,
): Promise<void> => {
  const setDeps = deps.fitSets
  if (!setDeps || fit.sets.length === 0) return
  try {
    const catalog = setDeps.loadExerciseCatalog()
    const built = fitToSets(fit, catalog)
    if (built.length === 0) return
    const named = await nameGarminSets(user, built, catalog, setDeps)
    if ('error' in named) {
      deps.auditError(user, 'sync', `Could not name the FIT sets of ${label}`, {
        error: named.error,
      })
      return
    }
    if (await setDeps.setGarminActivityFitSets(user, activityId, named.sets)) {
      deps.auditInfo(user, 'sync', `🏋️ Synced ${named.sets.length} sets for ${label} from its FIT file`)
    }
  } catch (error) {
    deps.auditError(user, 'sync', `Failed to store the FIT sets of ${label}`, {
      error: error instanceof Error ? error.message : String(error),
    })
  }
}
