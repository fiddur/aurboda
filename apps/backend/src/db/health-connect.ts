import { type DataSource, getExerciseTypeName, isKnownTimezone, type MetricType } from '@aurboda/api-spec'

import type { Queryable } from './pool.ts'
import type { Activity, DailyAggregate, MealFoodItem, RawRecord, TimeSeriesPoint } from './types.ts'

import {
  aurbodaOnlyMetrics,
  cumulativeMetrics,
  cumulativeSources,
  dailyTotalCumulativeSources,
  healthConnectActivityMapping,
  importCumulativeSources,
  healthConnectMetricMapping,
  isValidMetric,
  metricUnits,
} from '../schema.ts'
import { dayKey, dayStartInTz, shiftDayKey } from '../services/day-keys.ts'
import {
  healthConnectEventActivity,
  healthConnectEventTypes,
  mindfulnessActivityType,
} from '../services/health-connect-events.ts'
import {
  breakdownOfTimeline,
  breakdownOfTotals,
  type Implausible,
  judgeHrv,
  judgeSleepStages,
  type Rejection,
  STAGE_TOTAL_KEYS,
  withoutStageSplit,
} from '../services/plausibility.ts'
import { singleLiftExerciseName, singleLiftTypeForHealthConnect } from '../services/single-lift-types.ts'
import { applyVeryFitSleepNotes } from '../services/veryfit-sleep-notes.ts'

const EXERCISE_TYPE_OTHER_WORKOUT = 0

const resolveExerciseActivityType = (data: Record<string, unknown>): string => {
  const exerciseType = data.exerciseType as number | undefined
  if (exerciseType === undefined || exerciseType === EXERCISE_TYPE_OTHER_WORKOUT) return 'exercise'
  if (singleLiftTypeForHealthConnect(exerciseType)) return 'strength_training'
  return getExerciseTypeName(exerciseType) ?? 'exercise'
}

/** The activity type of a session record that `healthConnectActivityMapping` maps to `baseActivityType`. */
const sessionActivityType = (
  recordType: string,
  baseActivityType: string,
  data: Record<string, unknown>,
): string => {
  if (baseActivityType === 'exercise') return resolveExerciseActivityType(data)
  if (recordType === 'MindfulnessSessionRecord') return mindfulnessActivityType(data)
  return baseActivityType
}

/** A built-in type the user can neither merge nor delete, but a missing definition would fail the batch's FK. */
const ensureGuidedBreathing = async (user: string, activityTypes: string[]): Promise<void> => {
  if (activityTypes.includes('guided_breathing')) await landCatalogActivityType(user, 'guided_breathing')
}

/** The user's device time zone, else UTC: the rule Garmin's period uses, so both land on the same days. */
const healthConnectTimezone = async (user: string): Promise<string> => {
  const tz = (await getUserSettings(user))?.device_timezone
  return tz && isKnownTimezone(tz) ? tz : 'UTC'
}

/**
 * The menstruation and sexual-activity activities a batch of one record type becomes, on the type each
 * lands on (#1703). Empty for any other record type, and when the type cannot be landed.
 */
export const healthConnectEventActivities = async (
  user: string,
  recordType: string,
  records: Record<string, unknown>[],
): Promise<Activity[]> => {
  const target = healthConnectEventTypes[recordType]
  if (!target || records.length === 0) return []
  const tz = await healthConnectTimezone(user)
  const activities = records
    .map((data) => healthConnectEventActivity(recordType, data, tz))
    .filter((a) => a !== undefined)
  if (activities.length === 0) return []
  const activityType = await landCatalogActivityType(user, target)
  if (!activityType) {
    console.warn(`Health Connect ${recordType}: no activity type "${target}" to land on, dropped`)
    return []
  }
  return activities.map((a) => ({ ...a, activity_type: activityType }))
}

/**
 * Strip the HC exerciseType / exerciseTypeName keys before persisting to
 * activities.data — activity_type now carries that information, so keeping
 * them duplicates state and pollutes the daily-summary `data` passthrough.
 * The raw HC record (preserved in raw_records) still holds the originals.
 */
const stripExerciseTypeFromData = (data: Record<string, unknown>): Record<string, unknown> => {
  if (!('exerciseType' in data) && !('exerciseTypeName' in data)) return data
  const { exerciseType: _et, exerciseTypeName: _etn, ...rest } = data
  return rest
}

/** A session of an early-alpha single-lift type (#1651) becomes one set of a strength session. */
const singleLiftSets = (data: Record<string, unknown>): { sets?: { exercise: string }[] } => {
  const typeName = singleLiftTypeForHealthConnect(data.exerciseType)
  const exercise = typeName && singleLiftExerciseName(typeName)
  return exercise ? { sets: [{ exercise }] } : {}
}

/** Waking Up writes the text "null" as the notes of a session that has none (#1349). */
export const healthConnectNotes = (data: Record<string, unknown>): string | undefined => {
  const { notes } = data
  if (typeof notes !== 'string') return undefined
  const trimmed = notes.trim()
  return trimmed === '' || trimmed === 'null' ? undefined : notes
}

/** A sleep session's notes may be VeryFit's sleep result: parsed into data, a score, and leftover text. */
const recordNotes = (
  recordType: string,
  data: Record<string, unknown>,
): { data: Record<string, unknown>; notes: string | undefined; score: number | undefined } => {
  const notes = healthConnectNotes(data)
  const veryfit = recordType === 'SleepSessionRecord' ? applyVeryFitSleepNotes(data, notes) : undefined
  return veryfit ?? { data, notes, score: undefined }
}

const dataOriginOf = (data: Record<string, unknown>): string => {
  const origin = (data.metadata as Record<string, unknown> | undefined)?.dataOrigin
  return typeof origin === 'string' && origin !== '' ? origin : 'unknown'
}

type GatedSleep = { data: Record<string, unknown>; rejected: Implausible | null }

/**
 * A sleep's data with an implausible deep/light/REM split taken out, whether it comes as a timeline or as
 * per-stage totals; one rejection is reported, the timeline's first. A plain row gets its timeline collapsed
 * to asleep/awake rather than losing the key, since the upsert merge would keep an earlier upload's stages;
 * a row under a provider identity leaves `stages` to the provider. Sleep as Android is not judged: it tells
 * its phases from movement, and what it calls deep takes in part of what a sleep lab calls N2.
 */
const gateSleepData = (data: Record<string, unknown>, options: { providerIdentity: boolean }): GatedSleep => {
  if (dataOriginOf(data) === SLEEP_AS_ANDROID_HC_ORIGIN) return { data, rejected: null }
  const timeline = gateSleepTimeline(data, options)
  const totals = gateStageTotals(timeline.data)
  return { data: totals.data, rejected: timeline.rejected ?? totals.rejected }
}

const gateSleepTimeline = (
  data: Record<string, unknown>,
  { providerIdentity }: { providerIdentity: boolean },
): GatedSleep => {
  const timeline = breakdownOfTimeline(data.stages)
  const rejected = timeline && judgeSleepStages(timeline)
  if (!rejected) return { data, rejected: null }
  const { stages, ...rest } = data
  return {
    data: providerIdentity ? rest : { ...rest, stages: withoutStageSplit(stages as unknown[]) },
    rejected,
  }
}

const gateStageTotals = (data: Record<string, unknown>): GatedSleep => {
  const totals = breakdownOfTotals(data)
  const rejected = totals && judgeSleepStages(totals)
  if (!rejected) return { data, rejected: null }
  return {
    data: Object.fromEntries(
      Object.entries(data).filter(([key]) => !(STAGE_TOTAL_KEYS as readonly string[]).includes(key)),
    ),
    rejected,
  }
}

const gateHrvPoints = (
  recordType: string,
  points: TimeSeriesPoint[],
): { points: TimeSeriesPoint[]; rejected: (Implausible & { time: Date })[] } => {
  if (recordType !== 'HeartRateVariabilityRmssdRecord') return { points, rejected: [] }
  const accepted: TimeSeriesPoint[] = []
  const rejected: (Implausible & { time: Date })[] = []
  for (const point of points) {
    const implausible = judgeHrv('hrv_rmssd', point.value)
    if (implausible) rejected.push({ ...implausible, time: point.time })
    else accepted.push(point)
  }
  return { points: accepted, rejected }
}

interface ScoredSleep {
  activity: Activity
  end_time: Date
  score: number
}

const scoredSleep = (score: number | undefined, activity: Activity): ScoredSleep[] =>
  score !== undefined && activity.end_time ? [{ activity, end_time: activity.end_time, score }] : []

/**
 * Writes each session's `sleep_score` point at its end, removing the `health_connect` point the stored session
 * (same external id, or for a plain Health Connect row the same type and start) left at its previous end when
 * the end has moved (#2231). Must run before the sessions are upserted, which moves their stored end.
 */
const writeSleepScores = async (user: string, sessions: ScoredSleep[]): Promise<void> => {
  if (sessions.length === 0) return
  await withUserTransaction(user, async (tx) => {
    await query(
      tx,
      `DELETE FROM time_series t
        USING activities a,
              unnest($1::text[], $2::text[], $3::text[], $4::timestamptz[], $5::timestamptz[])
                AS s(external_id, source, activity_type, start_time, end_time)
        WHERE t.metric = 'sleep_score' AND t.source = 'health_connect' AND t.time = a.end_time
          AND a.deleted_at IS NULL AND a.source = s.source AND a.end_time <> s.end_time
          AND CASE
                WHEN s.external_id IS NULL
                  THEN a.external_id IS NULL AND a.activity_type = s.activity_type AND a.start_time = s.start_time
                ELSE a.external_id = s.external_id
              END`,
      [
        sessions.map((s) => s.activity.external_id ?? null),
        sessions.map((s) => s.activity.source),
        sessions.map((s) => s.activity.activity_type),
        sessions.map((s) => s.activity.start_time),
        sessions.map((s) => s.end_time),
      ],
    )
    await insertTimeSeries(
      tx,
      sessions.map((s) => ({
        metric: 'sleep_score',
        source: 'health_connect',
        time: s.end_time,
        value: s.score,
      })),
    )
  })
}

/**
 * Claim a legacy row for a session that maps to a synced provider (#1080), so
 * the insert that follows enriches it instead of adding a duplicate. Besides
 * the identity's own matchers, an older `health_connect` row at exactly this
 * type + start (HC re-sending a record from before re-sourcing existed) is
 * adopted too, for a provider Aurboda syncs itself. Other apps write a Sleep as
 * Android session back with the same start, so there the row at that start can
 * be somebody else's and only the client record tells.
 */
const adoptForIdentity = async (
  user: string,
  identity: SourceIdentity,
  activityType: string,
  startTime: Date,
): Promise<void> => {
  const sameStart: LegacyMatch = {
    activity_type: activityType,
    kind: 'source_type_start',
    source: 'health_connect',
    start_time: startTime,
  }
  const matches = identity.provider ? [...identity.legacy, sameStart] : identity.legacy
  await adoptLegacyActivity(user, identity, matches)
}

import {
  type LegacyMatch,
  resolveHealthConnectIdentity,
  SLEEP_AS_ANDROID_HC_ORIGIN,
  type SourceArrival,
  type SourceIdentity,
  toArrivals,
} from '../services/source-identity.ts'
import { pushAll } from '../utils.ts'
import {
  adoptLegacyActivity,
  daysCovered,
  deleteArrivalsOfDeletedSleeps,
  insertActivities,
  insertActivity,
  linkSleepCopiesToEdits,
  materializeSupersededOnDays,
} from './activities/index.ts'
import { landCatalogActivityType } from './activity-type-definitions.ts'
import { query, withUserTransaction } from './connection.ts'
import { hasDailyTotalIn, writeDailyTotalIn } from './daily-totals.ts'
import { energySourcesFor } from './energy-sources.ts'
import { insertMeal } from './meals.ts'
import { deleteNotesForEntitiesIn, upsertSyncedNote, upsertSyncedNoteIn } from './notes.ts'
import { insertRawRecord, insertRawRecords } from './raw-records.ts'
import { getUserSettings } from './settings.ts'
import { insertTimeSeries } from './time-series.ts'

export interface HealthConnectSession {
  activity: Activity
  identity: SourceIdentity | null
  notes: string | undefined
  rejected: Implausible | null
  score: number | undefined
}

/** The activity an exercise, sleep or mindfulness record is stored as, or null for another record type. */
export const healthConnectSession = (
  recordType: string,
  data: Record<string, unknown>,
): HealthConnectSession | null => {
  const baseActivityType = healthConnectActivityMapping[recordType]
  if (!baseActivityType) return null

  const identity = resolveHealthConnectIdentity(recordType, data)
  const parsed = recordNotes(recordType, data)
  const gated =
    recordType === 'SleepSessionRecord'
      ? gateSleepData(parsed.data, { providerIdentity: Boolean(identity?.provider) })
      : { data: parsed.data, rejected: null }
  return {
    activity: {
      activity_type: sessionActivityType(recordType, baseActivityType, data),
      data: { ...stripExerciseTypeFromData(gated.data), ...singleLiftSets(data), ...identity?.data },
      end_time: data.endTime ? new Date(data.endTime as string) : undefined,
      external_id: identity?.external_id,
      source: identity?.source ?? 'health_connect',
      start_time: new Date(data.startTime as string),
      title: data.title as string | undefined,
    },
    identity,
    notes: parsed.notes,
    rejected: gated.rejected,
    score: parsed.score,
  }
}

/** A provider's own sync is the authority on type and title. Without one, the latest record is. */
const isProvidersOwn = ({ source }: Activity): boolean =>
  source !== 'health_connect' && source !== 'sleep_as_android'

/**
 * Applies what the user did to a night to the session or copy of it that was just stored: an edit covers it, and
 * a deletion deletes it.
 */
const followUserChanges = async (user: string, activities: Activity[]): Promise<void> => {
  const starts = activities.filter((a) => a.activity_type === 'sleep').map((a) => a.start_time)
  const changed = [
    ...(await linkSleepCopiesToEdits(user, starts)),
    ...(await deleteArrivalsOfDeletedSleeps(user, starts)),
  ]
  if (changed.length === 0) return
  await materializeSupersededOnDays(
    user,
    daysCovered(changed.map((start_time) => ({ activity_type: 'sleep', start_time }))),
  )
}

/**
 * Store one exercise / sleep record as an activity (single-record path).
 * A session from an app we sync directly is stored under that provider's
 * identity so its own sync enriches this row rather than duplicating it.
 * Returns the arrival to enrich, if any. Writes nothing to `raw_records`, so a
 * record already there can be stored again from it.
 */
export const storeHealthConnectActivity = async (
  user: string,
  recordType: string,
  data: Record<string, unknown>,
): Promise<SourceArrival[]> => {
  const session = healthConnectSession(recordType, data)
  if (!session) return []

  const { activity, identity, notes, score } = session
  const { end_time: endTime, start_time: startTime } = activity
  await ensureGuidedBreathing(user, [activity.activity_type])
  if (identity) await adoptForIdentity(user, identity, activity.activity_type, startTime)
  await writeSleepScores(user, scoredSleep(score, activity))
  const activityId = await insertActivity(user, activity, {
    onConflict: isProvidersOwn(activity) ? 'fill_in' : 'overwrite',
  })
  await followUserChanges(user, [activity])
  // HC sends `notes` as a single string. Persist it as a synced note row
  // (source='health_connect') so it round-trips cleanly: outbound HC sync
  // only includes user-authored (source IS NULL) notes, so this row never
  // gets echoed back as user input.
  if (activityId && notes) {
    await upsertSyncedNote(user, 'activity', activityId, 'health_connect', notes, startTime, endTime)
  }
  return identity ? toArrivals(identity) : []
}

export const processHealthConnectData = async (
  user: string,
  recordType: string,
  data: Record<string, unknown>,
): Promise<SourceArrival[]> => {
  const externalId = (data.metadata as Record<string, unknown>)?.id as string | undefined

  await insertRawRecord(user, {
    data,
    external_id: externalId,
    record_type: recordType,
    recorded_at: new Date((data.startTime || data.time) as string),
    source: 'health_connect',
  })

  const metric = healthConnectMetricMapping[recordType]
  if (metric) {
    // The batch path reports what the gate rejects; this path, which no route calls, only stores the same.
    const { points } = gateHrvPoints(recordType, extractTimeSeriesPoints(recordType, metric, data))
    if (points.length > 0) {
      await insertTimeSeries(user, points)
    }
  }

  if (recordType === 'BloodPressureRecord') {
    const time = new Date((data.time as string) || (data.startTime as string))
    await insertTimeSeries(user, [
      {
        metric: 'blood_pressure_systolic',
        source: 'health_connect',
        time,
        value: data.systolicInMmHg as number,
      },
      {
        metric: 'blood_pressure_diastolic',
        source: 'health_connect',
        time,
        value: data.diastolicInMmHg as number,
      },
    ])
  }

  if (recordType === 'NutritionRecord') {
    await processNutritionRecord(user, data)
  }

  const events = await healthConnectEventActivities(user, recordType, [data])
  if (events.length > 0) await insertActivities(user, events)

  return storeHealthConnectActivity(user, recordType, data)
}

export interface HealthConnectBatchResult {
  arrivals: SourceArrival[]
  rejected: Rejection[]
}

/**
 * Process a batch of Health Connect records efficiently using bulk inserts.
 *
 * Instead of inserting each record individually (2 queries per record),
 * this collects all raw records, time series points, and activities across
 * the batch and inserts each category in a single query.
 *
 * Meals (NutritionRecord) are still inserted individually since they're rare
 * and don't support upsert.
 */
// eslint-disable-next-line complexity -- record-type fan-out across HC types
export const processHealthConnectBatch = async (
  user: string,
  recordType: string,
  records: Record<string, unknown>[],
): Promise<HealthConnectBatchResult> => {
  if (records.length === 0) return { arrivals: [], rejected: [] }

  const rawRecords: RawRecord[] = []
  const allTimeSeriesPoints: TimeSeriesPoint[] = []
  const activities: Activity[] = []
  /** Sessions that map to a synced provider (#1080): adopted before insert, reported after. */
  const identified: { identity: SourceIdentity; activityType: string; startTime: Date }[] = []
  const activityNotes: {
    externalId: string | undefined
    activityType: string
    startTime: Date
    endTime?: Date
    content: string
  }[] = []
  const mealRecords: Record<string, unknown>[] = []
  const sleepScores: ScoredSleep[] = []
  const rejected: Rejection[] = []

  for (const data of records) {
    const origin = dataOriginOf(data)
    const externalId = (data.metadata as Record<string, unknown>)?.id as string | undefined

    rawRecords.push({
      data,
      external_id: externalId,
      record_type: recordType,
      recorded_at: new Date((data.startTime || data.time) as string),
      source: 'health_connect',
    })

    const metric = healthConnectMetricMapping[recordType]
    if (metric) {
      const gated = gateHrvPoints(recordType, extractTimeSeriesPoints(recordType, metric, data))
      pushAll(allTimeSeriesPoints, gated.points)
      pushAll(
        rejected,
        gated.rejected.map((r) => ({ ...r, origin })),
      )
    }

    if (recordType === 'BloodPressureRecord') {
      const time = new Date((data.time as string) || (data.startTime as string))
      allTimeSeriesPoints.push(
        {
          metric: 'blood_pressure_systolic',
          source: 'health_connect',
          time,
          value: data.systolicInMmHg as number,
        },
        {
          metric: 'blood_pressure_diastolic',
          source: 'health_connect',
          time,
          value: data.diastolicInMmHg as number,
        },
      )
    }

    if (recordType === 'NutritionRecord') {
      mealRecords.push(data)
    }

    const session = healthConnectSession(recordType, data)
    if (session) {
      const { activity, identity, notes } = session
      const { activity_type: activityType, end_time: endTime, start_time: startTime } = activity
      if (identity) identified.push({ activityType, identity, startTime })
      if (session.rejected) rejected.push({ ...session.rejected, origin, time: endTime ?? startTime })
      pushAll(sleepScores, scoredSleep(session.score, activity))
      activities.push(activity)
      if (notes) {
        activityNotes.push({
          activityType,
          content: notes,
          endTime,
          externalId: identity?.external_id,
          startTime,
        })
      }
    }
  }

  await insertRawRecords(user, rawRecords)
  pushAll(activities, await healthConnectEventActivities(user, recordType, records))
  await ensureGuidedBreathing(
    user,
    activities.map((a) => a.activity_type),
  )

  if (allTimeSeriesPoints.length > 0) {
    await insertTimeSeries(user, allTimeSeriesPoints)
  }
  for (const { identity, activityType, startTime } of identified) {
    await adoptForIdentity(user, identity, activityType, startTime)
  }
  await writeSleepScores(user, sleepScores)

  if (activities.length > 0) {
    const inserted = [
      ...(await insertActivities(
        user,
        activities.filter((a) => !isProvidersOwn(a)),
      )),
      ...(await insertActivities(user, activities.filter(isProvidersOwn), { onConflict: 'fill_in' })),
    ]
    await followUserChanges(user, activities)
    // Persist notes for activities that carry them. Match on (external_id) for
    // sessions stored under an identity of their own and on (type + start_time)
    // for plain HC rows, which carry no external_id. A Sleep as Android session
    // and its copy share type and start, so neither may take the other's note.
    // upsertSyncedNote is idempotent so re-syncing the same HC record
    // updates the existing note in place.
    //
    // Soft-deleted-row caveat: insertActivities' upsert is gated by
    // `WHERE activities.deleted_at IS NULL`, so a re-sync that targets a
    // soft-deleted row produces no RETURNING row. We then drop the note
    // attachment silently. That's the intended behaviour — surfacing a note
    // on a deleted activity would be confusing — but worth flagging here so
    // a future reader doesn't chase it as a "lost note" bug.
    if (activityNotes.length > 0) {
      const idByExternalId = new Map<string, string>()
      const idByTypeStart = new Map<string, string>()
      for (const row of inserted) {
        if (row.external_id) idByExternalId.set(row.external_id, row.id)
        else idByTypeStart.set(`${row.activity_type}|${row.start_time.toISOString()}`, row.id)
      }
      await withUserTransaction(user, async (tx) => {
        for (const note of activityNotes) {
          const id = note.externalId
            ? idByExternalId.get(note.externalId)
            : idByTypeStart.get(`${note.activityType}|${note.startTime.toISOString()}`)
          if (!id) continue
          await upsertSyncedNoteIn(
            tx,
            'activity',
            id,
            'health_connect',
            note.content,
            note.startTime,
            note.endTime,
          )
        }
      })
    }
  }

  // Meals don't have upsert logic and are rare -- insert individually
  for (const data of mealRecords) {
    await processNutritionRecord(user, data)
  }

  return { arrivals: identified.flatMap(({ identity }) => toArrivals(identity)), rejected }
}

// eslint-disable-next-line complexity -- TODO: refactor
function extractTimeSeriesPoints(
  recordType: string,
  metric: MetricType,
  data: Record<string, unknown>,
): TimeSeriesPoint[] {
  // Records with samples (HeartRateRecord, SpeedRecord, PowerRecord, etc.)
  if (data.samples && Array.isArray(data.samples)) {
    const sampleValueField: Record<string, string> = {
      HeartRateRecord: 'beatsPerMinute',
      SpeedRecord: 'speedInMetersPerSecond',
      PowerRecord: 'powerInWatts',
    }
    const field = sampleValueField[recordType]
    if (!field) return []

    return (data.samples as { time: string; [key: string]: unknown }[]).map((sample) => ({
      metric,
      source: 'health_connect' as DataSource,
      time: new Date(sample.time),
      value: (sample[field] as number) || 0,
    }))
  }

  // Instant records (WeightRecord, BodyFatRecord, etc.)
  const time = data.time || data.startTime
  if (!time) return []

  let value: number | undefined

  switch (recordType) {
    case 'WeightRecord':
      value = data.weightInKilograms as number
      break
    case 'BodyFatRecord':
      value = data.percentage as number
      break
    case 'BoneMassRecord':
    case 'LeanBodyMassRecord':
    case 'BodyWaterMassRecord':
      value = data.massInKilograms as number
      break
    case 'HeightRecord':
      value = data.heightInMeters as number
      break
    case 'StepsRecord':
      value = data.count as number
      break
    case 'DistanceRecord':
      value = data.distanceInMeters as number
      break
    case 'FloorsClimbedRecord':
      value = data.floors as number
      break
    case 'ActiveCaloriesBurnedRecord':
    case 'TotalCaloriesBurnedRecord':
      value = data.energyInKilocalories as number
      break
    case 'BasalMetabolicRateRecord':
      value = data.basalMetabolicRateInKcalPerDay as number
      break
    case 'OxygenSaturationRecord':
      value = data.percentage as number
      break
    case 'RespiratoryRateRecord':
      value = data.rate as number
      break
    case 'BodyTemperatureRecord':
    case 'BasalBodyTemperatureRecord':
      value = data.temperatureInCelsius as number
      break
    case 'BloodGlucoseRecord':
      value = data.levelInMmolPerL as number
      break
    case 'Vo2MaxRecord':
      value = data.vo2MillilitersPerMinuteKilogram as number
      break
    case 'RestingHeartRateRecord':
      value = data.beatsPerMinute as number
      break
    case 'HeartRateVariabilityRmssdRecord':
      // Accept both field names for backwards compatibility with stored raw_records
      value = (data.heartRateVariabilityMillis ?? data.hrvInMilliseconds) as number
      break
    default:
      return []
  }

  if (value === undefined) return []

  return [
    {
      metric,
      source: 'health_connect' as DataSource,
      time: new Date(time as string),
      value,
    },
  ]
}

/**
 * Map Health Connect meal type enum to a readable string.
 * See: https://developer.android.com/reference/kotlin/androidx/health/connect/client/records/MealType
 */
const HC_MEAL_TYPES: Record<number, string> = {
  1: 'breakfast',
  2: 'lunch',
  3: 'dinner',
  4: 'snack',
}

const processNutritionRecord = async (user: string, data: Record<string, unknown>) => {
  const startTime = data.startTime as string | undefined
  const mealType = data.mealType as number | undefined
  const name = data.name as string | undefined

  await insertMeal(user, {
    calories: data.energyInKilocalories as number | undefined,
    carbs: data.totalCarbohydrateInGrams as number | undefined,
    fat: data.totalFatInGrams as number | undefined,
    fiber: data.dietaryFiberInGrams as number | undefined,
    food_items: data.foodItems ? (data.foodItems as MealFoodItem[]) : undefined,
    meal_type: mealType ? HC_MEAL_TYPES[mealType] : undefined,
    name,
    protein: data.proteinInGrams as number | undefined,
    source: 'health_connect',
    time: new Date(startTime ?? (data.time as string)),
  })
}

interface HealthConnectDeletes {
  activities: { activityType: string; startTime: Date }[]
  eventExternalIds: string[]
  sleepAsAndroidStarts: Date[]
  timeSeries: { time: Date; metric: string }[]
}

interface DeletedRawRecord {
  data: Record<string, unknown>
  external_id: string | null
  record_type: string
}

const timeSeriesDeletesOf = (
  recordType: string,
  data: Record<string, unknown>,
): HealthConnectDeletes['timeSeries'] => {
  const metric = healthConnectMetricMapping[recordType]
  const points = metric
    ? extractTimeSeriesPoints(recordType, metric, data).map((p) => ({
        metric: p.metric as string,
        time: p.time,
      }))
    : []
  if (recordType === 'BloodPressureRecord') {
    const time = new Date((data.time as string) || (data.startTime as string))
    points.push({ metric: 'blood_pressure_systolic', time }, { metric: 'blood_pressure_diastolic', time })
  }
  return points
}

const sessionDeletesOf = (
  recordType: string,
  data: Record<string, unknown>,
): HealthConnectDeletes['activities'] => {
  const baseActivityType = healthConnectActivityMapping[recordType]
  if (!baseActivityType || !data.startTime) return []
  const activityType = sessionActivityType(recordType, baseActivityType, data)
  const startTime = new Date(data.startTime as string)
  // A breathing session stored as meditation before #1703, which the history one-off may not have retyped yet.
  return activityType === 'guided_breathing'
    ? [
        { activityType, startTime },
        { activityType: 'meditation', startTime },
      ]
    : [{ activityType, startTime }]
}

const isSleepAsAndroidSleep = (recordType: string, data: Record<string, unknown>): boolean =>
  resolveHealthConnectIdentity(recordType, data)?.source === 'sleep_as_android'

/** What deleted raw records leave behind: time-series points, session rows by type and start, event rows by id. */
const collectDeletes = (rows: DeletedRawRecord[]): HealthConnectDeletes => {
  const deletes: HealthConnectDeletes = {
    activities: [],
    eventExternalIds: [],
    sleepAsAndroidStarts: [],
    timeSeries: [],
  }
  for (const { data, external_id: externalId, record_type: recordType } of rows) {
    pushAll(deletes.timeSeries, timeSeriesDeletesOf(recordType, data))
    if (isSleepAsAndroidSleep(recordType, data)) {
      deletes.sleepAsAndroidStarts.push(new Date(data.startTime as string))
    } else pushAll(deletes.activities, sessionDeletesOf(recordType, data))
    if (healthConnectEventTypes[recordType] && externalId) deletes.eventExternalIds.push(externalId)
  }
  return deletes
}

const deleteTimeSeriesPoints = async (tx: Queryable, points: HealthConnectDeletes['timeSeries']) => {
  if (points.length === 0) return
  const params: unknown[] = []
  const conditions = points.map((d, i) => {
    params.push(d.time, d.metric)
    return `($${i * 2 + 1}::timestamptz, $${i * 2 + 2}::text)`
  })
  await query(
    tx,
    `DELETE FROM time_series
     WHERE source = 'health_connect'
       AND (time, metric) IN (VALUES ${conditions.join(', ')})`,
    params,
  )
}

type DeletedActivity = { activity_type: string; end_time: Date | null; id: string; start_time: Date }

/** Deletes the matched activity rows and their notes, returning the rows. */
const deleteActivitiesWhere = async (
  tx: Queryable,
  condition: string,
  params: unknown[],
): Promise<DeletedActivity[]> => {
  const deleted = await query<DeletedActivity>(
    tx,
    `DELETE FROM activities
     WHERE ${condition}
     RETURNING id, activity_type, start_time, end_time`,
    params,
  )
  await deleteNotesForEntitiesIn(
    tx,
    'activity',
    deleted.rows.map((r) => r.id),
  )
  return deleted.rows
}

const deleteSessionActivities = async (
  tx: Queryable,
  sessions: HealthConnectDeletes['activities'],
): Promise<DeletedActivity[]> => {
  if (sessions.length === 0) return []
  const params: unknown[] = []
  const conditions = sessions.map((d, i) => {
    params.push(d.activityType, d.startTime)
    return `($${i * 2 + 1}::text, $${i * 2 + 2}::timestamptz)`
  })
  return deleteActivitiesWhere(
    tx,
    `source = 'health_connect' AND (activity_type, start_time) IN (VALUES ${conditions.join(', ')})`,
    params,
  )
}

const deleteEventActivities = async (tx: Queryable, externalIds: string[]): Promise<DeletedActivity[]> =>
  externalIds.length === 0
    ? []
    : deleteActivitiesWhere(tx, `source = 'health_connect' AND external_id = ANY($1)`, [externalIds])

/**
 * Only Health Connect fills a Sleep as Android session, so a deletion there takes its row along, also one the
 * one-off has not moved to its own source yet. An edited session is a new record at the same start, so the row
 * goes only with the last record there.
 */
const deleteSleepAsAndroidSleeps = async (tx: Queryable, starts: Date[]): Promise<DeletedActivity[]> =>
  starts.length === 0
    ? []
    : deleteActivitiesWhere(
        tx,
        `activity_type = 'sleep' AND start_time = ANY($1::timestamptz[])
         AND (source = 'sleep_as_android'
              OR (source = 'health_connect' AND external_id IS NULL AND data->'metadata'->>'dataOrigin' = $2))
         AND NOT EXISTS (
           SELECT 1 FROM raw_records r
            WHERE r.source = 'health_connect' AND r.record_type = 'SleepSessionRecord'
              AND r.recorded_at = activities.start_time AND r.data->'metadata'->>'dataOrigin' = $2)`,
        [starts, SLEEP_AS_ANDROID_HC_ORIGIN],
      )

/**
 * Removes the raw_record and cleans up corresponding time_series and activity entries.
 * Only deletes time_series entries with source='health_connect' (preserves aggregates).
 * Supersession is then re-materialized on the days the deleted activities could mark rows on, so a row
 * that pointed at a deleted one is released.
 *
 * @returns Number of raw records actually deleted.
 */
export const deleteHealthConnectRecords = async (user: string, externalIds: string[]): Promise<number> => {
  const { deleted, removed } = await withUserTransaction(user, async (tx) => {
    const result = await query<DeletedRawRecord>(
      tx,
      `DELETE FROM raw_records
       WHERE source = 'health_connect' AND external_id = ANY($1)
       RETURNING record_type, data, external_id`,
      [externalIds],
    )
    if (result.rows.length === 0) return { deleted: 0, removed: [] }

    const deletes = collectDeletes(result.rows)
    await deleteTimeSeriesPoints(tx, deletes.timeSeries)
    const rows = [
      ...(await deleteSessionActivities(tx, deletes.activities)),
      ...(await deleteEventActivities(tx, deletes.eventExternalIds)),
      ...(await deleteSleepAsAndroidSleeps(tx, deletes.sleepAsAndroidStarts)),
    ]
    return { deleted: result.rows.length, removed: rows }
  })
  if (removed.length > 0) await materializeSupersededOnDays(user, daysCovered(removed))
  return deleted
}

/**
 * Convert a date string (YYYY-MM-DD) to midnight in the given IANA timezone, returned as UTC.
 * E.g., "2026-03-18" + "Europe/Stockholm" (CET, UTC+1) → 2026-03-17T23:00:00Z
 *
 * Falls back to UTC midnight if timezone is invalid or missing.
 */
export const localMidnightToUtc = (dateStr: string, timezone?: string): Date => {
  if (!timezone) {
    const time = new Date(dateStr)
    time.setUTCHours(0, 0, 0, 0)
    return time
  }

  try {
    const [y, m, d] = dateStr.split('-').map(Number)
    const formatter = new Intl.DateTimeFormat('en-US', {
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
      minute: '2-digit',
      month: '2-digit',
      second: '2-digit',
      timeZone: timezone,
      year: 'numeric',
    })
    /** How far local wall-clock time in `timezone` is ahead of UTC at the instant `ms`. */
    const offsetAt = (ms: number): number => {
      const part = (type: Intl.DateTimeFormatPartTypes) =>
        Number(formatter.formatToParts(new Date(ms)).find((p) => p.type === type)?.value ?? 0)
      const wall = Date.UTC(
        part('year'),
        part('month') - 1,
        part('day'),
        part('hour'),
        part('minute'),
        part('second'),
      )
      return wall - Math.floor(ms / 1000) * 1000
    }

    const wallMidnight = Date.UTC(y, m - 1, d, 0, 0, 0)
    const localDate = (ms: number) => new Date(ms + offsetAt(ms)).toISOString().slice(0, 10)
    // Across a DST change the offset at local midnight can differ from the one at UTC midnight, and where the
    // clocks skip midnight the day starts at the change: the earliest candidate that is on the day is its start.
    const guess = wallMidnight - offsetAt(wallMidnight)
    const start = [guess, wallMidnight - offsetAt(guess)]
      .filter((ms) => localDate(ms) === dateStr)
      .toSorted((a, b) => a - b)[0]
    return new Date(start ?? guess)
  } catch {
    // Invalid timezone: fall back to UTC midnight
    const time = new Date(dateStr)
    time.setUTCHours(0, 0, 0, 0)
    return time
  }
}

/** The sources a deduplicated daily total of a cumulative metric is stored as. */
export type DailyTotalSource = Extract<DataSource, 'health_connect_aggregate' | 'apple_health_aggregate'>

interface DailyAggregateRow {
  metric: MetricType
  value: number
  date: string
  time: Date
  next_day: Date
}

/** Where a daily aggregate is stored, or null (with a warning) when it is not of a cumulative metric. */
const dailyAggregateRow = (aggregate: DailyAggregate & { timezone?: string }): DailyAggregateRow | null => {
  if (!isValidMetric(aggregate.metric)) {
    console.warn(`Invalid metric in daily aggregate: ${aggregate.metric}`)
    return null
  }

  const metric = aggregate.metric as MetricType
  if (!cumulativeMetrics.includes(metric)) {
    console.warn(`Metric ${metric} is not a cumulative metric, skipping aggregate`)
    return null
  }

  return {
    date: aggregate.date,
    metric,
    next_day: localMidnightToUtc(shiftDayKey(aggregate.date, 1), aggregate.timezone),
    time: localMidnightToUtc(aggregate.date, aggregate.timezone),
    value: aggregate.value,
  }
}

const writeDailyAggregate = async (
  client: Queryable,
  row: DailyAggregateRow,
  source: DailyTotalSource,
): Promise<void> => {
  const total = {
    date: row.date,
    metric: row.metric,
    source,
    time: row.time,
    unit: metricUnits[row.metric],
    value: row.value,
  }
  // A day's total drops to 0 when its records are deleted, but a metric the user has no data of is sent as 0 every
  // day too: a 0 only replaces a total the source already has.
  if (row.value <= 0 && !(await hasDailyTotalIn(client, total))) return
  await writeDailyTotalIn(client, total, { sweepUnindexed: true })
  // The day's total now comes from a daily-total source: an import's per-sample deltas for it would count twice.
  await query(
    client,
    `UPDATE time_series SET deleted_at = NOW()
      WHERE metric = $1 AND source = ANY($2) AND time >= $3 AND time < $4 AND deleted_at IS NULL`,
    [row.metric, importCumulativeSources, row.time, row.next_day],
  )
}

/**
 * When timezone is provided, the aggregate is stored at local midnight
 * converted to UTC, ensuring correct day alignment for gap-fill.
 */
export const processDailyAggregate = async (
  user: string,
  aggregate: DailyAggregate & { timezone?: string },
  source: DailyTotalSource = 'health_connect_aggregate',
): Promise<string | undefined> => {
  const row = dailyAggregateRow(aggregate)
  if (!row) return
  await withUserTransaction(user, (client) => writeDailyAggregate(client, row, source))
  return aggregate.timezone
}

/** `processDailyAggregate` for each of `aggregates`, in one transaction. */
export const processDailyAggregates = async (
  user: string,
  aggregates: (DailyAggregate & { timezone?: string })[],
  source: DailyTotalSource,
): Promise<void> => {
  const rows = aggregates.flatMap((aggregate) => dailyAggregateRow(aggregate) ?? [])
  if (rows.length === 0) return
  await withUserTransaction(user, async (client) => {
    for (const row of rows) await writeDailyAggregate(client, row, source)
  })
}

/**
 * One value per day from the trusted cumulative sources: the daily-total sources' value when the day has
 * one, else the sum of the import sources' deltas.
 */
const DAILY_CUMULATIVE_VALUE = `COALESCE(
    MAX(value) FILTER (WHERE source = ANY($4)),
    SUM(value) FILTER (WHERE source = ANY($5))
  )`

/**
 * How a day's value of `metric` is read, its parameters from $4 on. A calorie metric's day is the sum of its
 * rows from the user's energy sources: Aurboda's per-minute rows, or the chosen provider's one row a day.
 */
const dailyValueOf = async (
  user: string,
  metric: MetricType,
): Promise<{ value: string; where: string; params: unknown[] }> =>
  aurbodaOnlyMetrics.includes(metric)
    ? {
        params: [await energySourcesFor(user, [metric])],
        value: 'SUM(value)',
        where: 'source = ANY($4)',
      }
    : {
        params: [dailyTotalCumulativeSources, importCumulativeSources, cumulativeSources],
        value: DAILY_CUMULATIVE_VALUE,
        where: 'source = ANY($6)',
      }

export const getDailyAggregateValue = async (
  user: string,
  metric: MetricType,
  date: Date,
  tz = 'UTC',
): Promise<number | null> => {
  const key = dayKey(date, tz)
  const start = dayStartInTz(key, tz)
  const end = dayStartInTz(shiftDayKey(key, 1), tz)

  const daily = await dailyValueOf(user, metric)
  const result = await query(
    user,
    `SELECT ${daily.value} AS value FROM time_series
     WHERE metric = $1 AND ${daily.where} AND deleted_at IS NULL
     AND time >= $2 AND time < $3`,
    [metric, start, end, ...daily.params],
  )

  const value = result.rows[0]?.value
  return value == null ? null : Number(value)
}

/**
 * `getDailyAggregateValue` for every day in `tz` from `start`'s day through `end`'s day, in one query.
 * Days without a value are absent. Each day is `[local midnight, next local midnight)` in `tz`, so a
 * 23- or 25-hour day keeps all its hours.
 */
export const getDailyAggregateValues = async (
  user: string,
  metric: MetricType,
  start: Date,
  end: Date,
  tz = 'UTC',
): Promise<Map<string, number>> => {
  const rangeStart = dayStartInTz(dayKey(start, tz), tz)
  const rangeEnd = dayStartInTz(shiftDayKey(dayKey(end, tz), 1), tz)

  const daily = await dailyValueOf(user, metric)
  const tzParam = daily.params.length + 4
  const result = await query(
    user,
    `SELECT date_trunc('day', time, $${tzParam}::text) AS day, ${daily.value} AS value
       FROM time_series
      WHERE metric = $1 AND ${daily.where} AND deleted_at IS NULL
        AND time >= $2 AND time < $3
      GROUP BY 1
      ORDER BY 1`,
    [metric, rangeStart, rangeEnd, ...daily.params, tz],
  )

  return new Map(
    result.rows.flatMap((row) =>
      row.value == null ? [] : [[dayKey(row.day as Date, tz), Number(row.value)] as const],
    ),
  )
}
