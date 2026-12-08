import type { OuraDataType } from '@aurboda/api-spec'

import type { MetricType } from '../../schema.ts'
import type { OuraSample, OuraSleepPeriodRaw, OuraTagWithComment } from './client.ts'

import {
  ensureActivityType,
  findActivityTypeForName,
  insertActivity,
  insertRawRecord,
  insertTimeSeries,
  type RawRecord,
  resolveOrCreateActivityType,
  softDeleteSourceActivitiesAt,
  softDeleteTimeSeriesInWindows,
  type TimeSeriesPoint,
  upsertSyncedNote,
} from '../../db/index.ts'
import { loadActivityTypeCatalog } from '../../services/activity-type-catalog.ts'
import { writeCumulativeImport } from '../../services/archive-imports/dedupe.ts'
import { dayStartInTz } from '../../services/day-keys.ts'
import { getUserTimezone } from '../../services/settings.ts'
import { resolveOuraTagLanding } from './tag-targets.ts'
import { mapOuraWorkoutActivity } from './workout-types.ts'

export type { OuraDataType }

/** A day-level Oura record: some carry a `timestamp`, the day-only ones (resilience, SpO2, stress…) only a `day`. */
interface OuraDailyRecord {
  id?: string
  timestamp?: string | null
  day?: string | null
}

interface OuraCardiovascularAge extends OuraDailyRecord {
  vascular_age?: number | null
}

interface OuraReadiness extends OuraDailyRecord {
  score?: number | null
}

interface OuraResilience extends OuraDailyRecord {
  level?: string | null
}

interface OuraSleep extends OuraDailyRecord {
  score?: number | null
  contributors?: Record<string, number | null> | null
}

interface OuraDailyActivity extends OuraDailyRecord {
  score?: number | null
  steps?: number | null
}

interface OuraDailySpo2 extends OuraDailyRecord {
  spo2_percentage?: { average?: number | null } | number | null
}

interface OuraDailyStress extends OuraDailyRecord {
  stress_high?: number | null
  recovery_high?: number | null
}

interface OuraHeartRateRow {
  timestamp?: string | null
  bpm?: number | null
}

interface OuraWorkout {
  id: string
  activity?: string | null
  calories?: number | null
  distance?: number | null
  intensity?: string | null
  label?: string | null
  source?: string | null
  start_datetime: string
  end_datetime: string
}

interface OuraSession {
  id: string
  startTime: Date
  endTime: Date
  type: string
  mood?: string
  heartRate?: OuraSample
  hrv?: OuraSample
  motion?: unknown
}

const HEART_RATE_BATCH = 5000

const DAY = /^\d{4}-\d{2}-\d{2}$/

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const isValidTime = (time: Date): boolean => !Number.isNaN(time.getTime())

const isDay = (day: unknown): day is string => typeof day === 'string' && DAY.test(day)

/**
 * A day-level record's instant: its `timestamp` when it has one, else the start of its `day` in the user's timezone,
 * so the value stays on its calendar day west of UTC as well.
 */
const dailyTime = (record: OuraDailyRecord, timezone: string): Date => {
  if (record.timestamp) return new Date(record.timestamp)
  return isDay(record.day) ? dayStartInTz(record.day, timezone) : new Date(Number.NaN)
}

const dailyExternalId = (recordType: string, record: OuraDailyRecord): string =>
  record.id || `${recordType}-${record.day}`

const rawRecord = (recordType: string, externalId: string, recordedAt: Date, data: unknown): RawRecord => ({
  data: data as Record<string, unknown>,
  external_id: externalId,
  record_type: recordType,
  recorded_at: recordedAt,
  source: 'oura',
})

/**
 * Runs `write` for every record, the rest still when one fails, and then throws the first failure: the sync keeps its
 * window (or its history pass) open, so the failed record is read again. Each record's raw record is written last, so
 * a record whose writes failed has none and the data export import does not take it as imported either.
 */
const eachRecord = async <T>(records: T[], write: (record: T) => Promise<void>): Promise<void> => {
  const failures: unknown[] = []
  for (const record of records) {
    try {
      await write(record)
    } catch (error) {
      failures.push(error)
    }
  }
  if (failures.length > 0) throw failures[0]
}

interface DailyBatch<T> {
  records: T[]
  timezone: string
}

/**
 * Writes the points of each record that has a time; a value that is not a number writes no point. A day-only record
 * was once stamped at UTC midnight: such a point of its metrics gives way to the one at the local day start.
 */
const processDailies = async <T extends OuraDailyRecord>(
  user: string,
  data: T[],
  valuesOf: (record: T) => [MetricType, unknown][],
): Promise<DailyBatch<T>> => {
  const timezone = await getUserTimezone(user)
  const records = data.filter((record) => isValidTime(dailyTime(record, timezone)))
  const points: TimeSeriesPoint[] = records.flatMap((record) => {
    const time = dailyTime(record, timezone)
    return valuesOf(record).flatMap(([metric, value]) =>
      finite(value) ? [{ metric, source: 'oura' as const, time, value }] : [],
    )
  })
  const utcMidnights = records.flatMap((record) => {
    if (record.timestamp || !isDay(record.day)) return []
    const utcMidnight = new Date(record.day)
    return valuesOf(record).map(([metric]) => ({ end: utcMidnight, metric, start: utcMidnight }))
  })
  if (utcMidnights.length > 0) await softDeleteTimeSeriesInWindows(user, 'oura', utcMidnights, points)
  if (points.length > 0) await insertTimeSeries(user, points)
  return { records, timezone }
}

const writeDailyRawRecords = (
  user: string,
  recordType: string,
  { records, timezone }: DailyBatch<OuraDailyRecord>,
) =>
  eachRecord(records, (record) =>
    insertRawRecord(
      user,
      rawRecord(recordType, dailyExternalId(recordType, record), dailyTime(record, timezone), record),
    ),
  )

const processDailyType = async <T extends OuraDailyRecord>(
  user: string,
  recordType: string,
  data: T[],
  valuesOf: (record: T) => [MetricType, unknown][],
) => writeDailyRawRecords(user, recordType, await processDailies(user, data, valuesOf))

/** Oura's resilience levels, `limited < adequate < solid < strong < exceptional`, as a score. */
export const RESILIENCE_LEVEL_SCORES: Record<string, number> = {
  adequate: 40,
  exceptional: 100,
  limited: 20,
  solid: 60,
  strong: 80,
}

const sleepContributorMetricMap: Record<string, MetricType> = {
  deep_sleep: 'sleep_deep_score',
  efficiency: 'sleep_efficiency',
  latency: 'sleep_latency',
  rem_sleep: 'sleep_rem_score',
  restfulness: 'sleep_restfulness',
  timing: 'sleep_timing',
  total_sleep: 'sleep_total_score',
}

const dailySleepValues = (record: OuraSleep): [MetricType, unknown][] => [
  ['sleep_score', record.score],
  ...Object.entries(record.contributors ?? {}).flatMap(([key, value]): [MetricType, unknown][] => {
    const metric = sleepContributorMetricMap[key]
    return metric ? [[metric, value]] : []
  }),
]

const spo2Average = (record: OuraDailySpo2): unknown =>
  typeof record.spo2_percentage === 'object' ? record.spo2_percentage?.average : record.spo2_percentage

/**
 * The day's steps go through the cumulative import path as an `oura` daily total at the day's local midnight, so a
 * day another trusted source covers keeps that source's total; the activity score is an ordinary daily point.
 */
const processDailyActivity = async (user: string, data: OuraDailyActivity[]) => {
  const batch = await processDailies(user, data, (record) => [['activity_score', record.score]])
  const { timezone } = batch
  const withSteps = batch.records.filter(
    (record): record is OuraDailyActivity & { day: string; steps: number } =>
      isDay(record.day) && finite(record.steps) && record.steps > 0,
  )
  if (withSteps.length > 0) {
    await writeCumulativeImport(
      user,
      'oura',
      withSteps.map((record) => ({
        metric: 'steps',
        source: 'oura',
        time: dayStartInTz(record.day, timezone),
        value: record.steps,
      })),
      timezone,
      { replace_own_days: withSteps.map((record) => record.day) },
    )
  }
  await writeDailyRawRecords(user, 'daily_activity', batch)
}

/** Heart rate rows are too many for a raw record each: only the points are written, upserted in batches. */
const processHeartRate = async (user: string, data: OuraHeartRateRow[]) => {
  const points: TimeSeriesPoint[] = data.flatMap((row) => {
    const time = new Date(row.timestamp ?? '')
    return finite(row.bpm) && isValidTime(time)
      ? [{ metric: 'heart_rate', source: 'oura' as const, time, value: row.bpm }]
      : []
  })
  for (let i = 0; i < points.length; i += HEART_RATE_BATCH) {
    await insertTimeSeries(user, points.slice(i, i + HEART_RATE_BATCH))
  }
}

/** The sample's own start when it has one, else `fallback`. */
const sampleStart = (sample: OuraSample | null | undefined, fallback: Date): Date => {
  const own = sample?.timestamp ? new Date(sample.timestamp) : null
  return own && isValidTime(own) ? own : fallback
}

const extractIntervalPoints = (
  fallbackStart: Date,
  intervalData: OuraSample | null | undefined,
  metric: MetricType,
): TimeSeriesPoint[] => {
  if (!intervalData?.items || !finite(intervalData.interval)) return []

  const startTime = sampleStart(intervalData, fallbackStart)
  const intervalMs = intervalData.interval * 1000
  return intervalData.items.flatMap((value, i) =>
    finite(value)
      ? [{ metric, source: 'oura' as const, time: new Date(startTime.getTime() + i * intervalMs), value }]
      : [],
  )
}

const writeSeries = async (user: string, points: TimeSeriesPoint[]) => {
  if (points.length > 0) await insertTimeSeries(user, points)
}

/**
 * Process Oura session data (meditation).
 */
const processSessions = (user: string, data: OuraSession[]) =>
  eachRecord(data, async (record) => {
    await insertActivity(user, {
      activity_type: 'meditation',
      data: {
        heartRate: record.heartRate,
        hrv: record.hrv,
        mood: record.mood,
        motion: record.motion,
        sessionType: record.type,
      },
      end_time: record.endTime,
      source: 'oura',
      start_time: record.startTime,
      title: record.type,
    })

    await writeSeries(user, [
      ...extractIntervalPoints(record.startTime, record.heartRate, 'heart_rate'),
      ...extractIntervalPoints(record.startTime, record.hrv, 'hrv_rmssd'),
    ])

    await insertRawRecord(user, rawRecord('session', record.id, record.startTime, record))
  })

const withoutNulls = (data: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null && value !== undefined))

/**
 * A workout becomes an exercise activity under its Oura id. It goes through `insertActivity` like the other synced
 * workouts, so the supersession it materializes merges it with the same workout from Garmin, Strava or Health Connect,
 * where Oura's lower source priority lets the other row win.
 */
const processWorkouts = (user: string, data: OuraWorkout[]) =>
  eachRecord(data, async (record) => {
    const start = new Date(record.start_datetime)
    const end = new Date(record.end_datetime)
    if (!isValidTime(start)) return
    if (isValidTime(end) && end > start) {
      const activityType = await resolveOrCreateActivityType(
        user,
        mapOuraWorkoutActivity(record.activity),
        'exercise',
      )
      await insertActivity(user, {
        activity_type: activityType,
        data: withoutNulls({
          calories: record.calories,
          distance: record.distance,
          intensity: record.intensity,
          oura_source: record.source,
        }),
        end_time: end,
        external_id: record.id,
        source: 'oura',
        start_time: start,
        title: record.label || undefined,
      })
    }
    await insertRawRecord(user, rawRecord('workout', record.id, start, record))
  })

/**
 * Mapping from Oura sleep_phase_5_min digits to Health Connect stage numbers.
 *
 * Oura encoding:  1=deep, 2=light, 3=REM, 4=awake
 * HC encoding:    1=awake, 2=sleeping/unknown, 4=light, 5=deep, 6=REM
 */
const OURA_PHASE_TO_HC_STAGE: Record<string, number> = {
  '1': 5, // deep
  '2': 4, // light
  '3': 6, // REM
  '4': 1, // awake
}

interface SleepStage {
  startTime: string
  endTime: string
  stage: number
}

/**
 * Convert Oura's sleep_phase_5_min string into Health Connect sleep stages.
 *
 * Each character represents a 5-minute epoch starting from bedtimeStart.
 * Consecutive same-stage epochs are merged into a single entry.
 */
export const convertOuraSleepPhases = (phases: string | null, bedtimeStart: Date): SleepStage[] => {
  if (!phases) return []

  const stages: SleepStage[] = []
  const epochMs = 5 * 60 * 1000

  let currentStage: number | null = null
  let stageStart: Date | null = null

  for (let i = 0; i < phases.length; i++) {
    const hcStage = OURA_PHASE_TO_HC_STAGE[phases[i]]
    if (hcStage === undefined) continue

    const epochStart = new Date(bedtimeStart.getTime() + i * epochMs)

    if (hcStage !== currentStage) {
      if (currentStage !== null && stageStart !== null) {
        stages.push({
          endTime: epochStart.toISOString(),
          stage: currentStage,
          startTime: stageStart.toISOString(),
        })
      }
      currentStage = hcStage
      stageStart = epochStart
    }
  }

  if (currentStage !== null && stageStart !== null) {
    const finalEnd = new Date(bedtimeStart.getTime() + phases.length * epochMs)
    stages.push({
      endTime: finalEnd.toISOString(),
      stage: currentStage,
      startTime: stageStart.toISOString(),
    })
  }

  return stages
}

/** Minimum minutes of actual sleep stages (non-awake) for Oura short sleep to qualify as a nap. */
const NAP_SLEEP_MINUTES_THRESHOLD = 15

/** HC stage number for "awake". */
const HC_STAGE_AWAKE = 1

/**
 * Compute total non-awake sleep time in minutes from HC-encoded sleep stages.
 *
 * Stages use Health Connect encoding where 1 = awake. All other stages
 * (light=4, deep=5, REM=6, sleeping/unknown=2) count as actual sleep.
 */
export const computeSleepMinutes = (stages: SleepStage[]): number =>
  stages.reduce((total, s) => {
    if (s.stage === HC_STAGE_AWAKE) return total
    const ms = new Date(s.endTime).getTime() - new Date(s.startTime).getTime()
    return total + ms / 60_000
  }, 0)

/** Map Oura sleep period type to Aurboda activity type (for non-short-sleep types). */
const OURA_SLEEP_TYPE_MAP: Record<string, 'sleep' | 'meditation'> = {
  long_sleep: 'sleep',
  rest: 'meditation',
}

/** The activity types an Oura sleep period becomes, by `processSleep`'s classification. */
const OURA_SLEEP_ACTIVITY_TYPES = ['sleep', 'nap', 'rest', 'meditation']

const sleepActivityType = (record: OuraSleepPeriodRaw, stages: SleepStage[]): string =>
  record.type === 'sleep'
    ? computeSleepMinutes(stages) >= NAP_SLEEP_MINUTES_THRESHOLD
      ? 'nap'
      : 'rest'
    : (OURA_SLEEP_TYPE_MAP[record.type] ?? 'sleep')

const sleepTitle = (record: OuraSleepPeriodRaw, activityType: string): string => {
  if (record.type === 'sleep') return activityType === 'nap' ? 'Nap' : 'Rest'
  const titleMap: Record<string, string> = { long_sleep: 'Sleep', rest: 'Rest' }
  return titleMap[record.type] ?? record.type
}

/**
 * A period Oura has deleted (`type: 'deleted'`) is no sleep: the activity an earlier sync made of it, keyed on source
 * and start time, is soft-deleted.
 */
const processSleep = (user: string, data: OuraSleepPeriodRaw[]) =>
  eachRecord(data, async (record) => {
    const bedtimeStart = new Date(record.bedtime_start)
    const bedtimeEnd = new Date(record.bedtime_end)
    if (!isValidTime(bedtimeStart)) return

    if (record.type === 'deleted') {
      await softDeleteSourceActivitiesAt(user, 'oura', bedtimeStart, OURA_SLEEP_ACTIVITY_TYPES)
    } else {
      const stages = convertOuraSleepPhases(record.sleep_phase_5_min, bedtimeStart)
      const activityType = sleepActivityType(record, stages)

      await insertActivity(user, {
        activity_type: activityType,
        data: {
          averageHeartRate: record.average_heart_rate,
          averageHrv: record.average_hrv,
          lowestHeartRate: record.lowest_heart_rate,
          ouraType: record.type,
          stages,
        },
        end_time: bedtimeEnd,
        source: 'oura',
        start_time: bedtimeStart,
        title: sleepTitle(record, activityType),
      })

      await writeSeries(user, [
        ...extractIntervalPoints(bedtimeStart, record.heart_rate, 'heart_rate'),
        ...extractIntervalPoints(bedtimeStart, record.hrv ?? record.heart_rate_variability, 'hrv_rmssd'),
      ])
    }

    await insertRawRecord(user, rawRecord('sleep', record.id, bedtimeStart, record))
  })

const processTags = (user: string, data: OuraTagWithComment[]) =>
  eachRecord(data, async (record) => {
    const landing = await resolveOuraTagLanding(
      { ensureActivityType, findActivityTypeForName, resolveOrCreateActivityType },
      user,
      record,
      loadActivityTypeCatalog(),
    )
    const activityData = { ...landing.data, ...(record.tag_key ? { tag_key: record.tag_key } : {}) }

    const activityId = await insertActivity(user, {
      activity_type: landing.activity_type,
      data: Object.keys(activityData).length > 0 ? activityData : undefined,
      end_time: record.end_time,
      external_id: record.external_id,
      source: 'oura',
      start_time: record.start_time,
    })

    await upsertSyncedNote(
      user,
      'activity',
      activityId,
      'oura',
      record.comment,
      record.start_time,
      record.end_time,
    )

    await insertRawRecord(user, rawRecord('enhanced_tag', record.external_id, record.start_time, record))
  })

export const processOuraData = async (
  user: string,
  dataType: OuraDataType,
  data: unknown[],
): Promise<void> => {
  if (!data || data.length === 0) return

  switch (dataType) {
    case 'dailyActivity':
      return processDailyActivity(user, data as OuraDailyActivity[])
    case 'dailyCardiovascularAge':
      return processDailyType(user, 'daily_cardiovascular_age', data as OuraCardiovascularAge[], (record) => [
        ['cardiovascular_age', record.vascular_age],
      ])
    case 'dailyReadiness':
      return processDailyType(user, 'daily_readiness', data as OuraReadiness[], (record) => [
        ['readiness_score', record.score],
      ])
    case 'dailyResilience':
      return processDailyType(user, 'daily_resilience', data as OuraResilience[], (record) => [
        ['resilience_score', record.level ? RESILIENCE_LEVEL_SCORES[record.level] : undefined],
      ])
    case 'dailySleep':
      return processDailyType(user, 'daily_sleep', data as OuraSleep[], dailySleepValues)
    case 'dailySpo2':
      return processDailyType(user, 'daily_spo2', data as OuraDailySpo2[], (record) => [
        ['spo2', spo2Average(record)],
      ])
    case 'dailyStress':
      return processDailyType(user, 'daily_stress', data as OuraDailyStress[], (record) => [
        ['stress_high_sec', record.stress_high],
        ['recovery_high_sec', record.recovery_high],
      ])
    case 'heartRate':
      return processHeartRate(user, data as OuraHeartRateRow[])
    case 'sessions':
      return processSessions(user, data as OuraSession[])
    case 'sleep':
      return processSleep(user, data as OuraSleepPeriodRaw[])
    case 'tags':
      return processTags(user, data as OuraTagWithComment[])
    case 'workouts':
      return processWorkouts(user, data as OuraWorkout[])
  }
}
