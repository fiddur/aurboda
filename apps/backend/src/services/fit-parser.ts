/**
 * Supports files from QZ, Garmin, Polar, Suunto, and other devices that
 * produce standard FIT output.
 */
import type { ExerciseTypeName } from '@aurboda/api-spec'

import FitParser from 'fit-file-parser'

import { fitEnumKey } from '../integrations/garmin/fit.ts'

export interface FitActivity {
  activity_type: ExerciseTypeName | 'exercise'
  start_time: Date
  end_time: Date
  title: string
  notes?: string
  data: Record<string, unknown>
  timeSeries: { metric: string; time: Date; value: number }[]
}

/** Map FIT sport names (and TCX's `Biking`) to our exercise type names. */
const sportMap: Record<string, ExerciseTypeName> = {
  biking: 'biking',
  cycling: 'biking',
  e_biking: 'biking',
  fitness_equipment: 'other_workout',
  hiking: 'hiking',
  indoor_cycling: 'biking_stationary',
  rowing: 'rowing',
  running: 'running',
  stair_climbing: 'stair_climbing',
  swimming: 'swimming_pool',
  training: 'strength_training',
  walking: 'walking',
  yoga: 'yoga',
}

/** Map FIT sub_sport to override exercise type when more specific. */
const subSportMap: Record<string, ExerciseTypeName> = {
  indoor_cycling: 'biking_stationary',
  indoor_rowing: 'rowing_machine',
  open_water: 'swimming_open_water',
  treadmill: 'running_treadmill',
}

/** `virtual_activity` (Zwift, QZ) is indoors on a machine; which one the sport says, a treadmill when it does not. */
const virtualSportMap: Record<string, ExerciseTypeName> = {
  cycling: 'biking_stationary',
  rowing: 'rowing_machine',
}

const mapSport = (sport?: string, subSport?: string): ExerciseTypeName => {
  if (subSport === 'virtual_activity') return virtualSportMap[sport ?? ''] ?? 'running_treadmill'
  if (subSport && subSportMap[subSport]) return subSportMap[subSport]
  if (sport && sportMap[sport]) return sportMap[sport]
  return 'other_workout'
}

const formatDuration = (seconds: number): string => {
  const mins = Math.round(seconds / 60)
  if (mins < 60) return `${mins}min`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m > 0 ? `${h}h ${m}min` : `${h}h`
}

const prettySport = (exerciseType: ExerciseTypeName): string =>
  exerciseType.replaceAll('_', ' ').replaceAll(/\b\w/g, (c) => c.toUpperCase())

/** `indoorCycling` (FIT SDK), `indoor_cycling` (fit-file-parser), `Biking` (TCX), `mountain biking` (GPX): snake case. */
const sportKey = (name: string | undefined): string | undefined =>
  name ? fitEnumKey(name.trim()).replaceAll(/[\s-]+/g, '_') : undefined

export interface SportActivity {
  activity_type: ExerciseTypeName | 'exercise'
  title: string
}

/**
 * The type and default title of an activity of a FIT, TCX or GPX sport (and FIT sub sport) lasting `seconds`.
 * `other_workout` is FIT's catch-all for unmapped sports: it surfaces as the generic `exercise` rather than a
 * misleadingly specific type.
 */
export const sportActivity = (
  sport: string | undefined,
  subSport: string | undefined,
  seconds: number,
): SportActivity => {
  const exerciseType = mapSport(sportKey(sport), sportKey(subSport))
  return {
    activity_type: exerciseType === 'other_workout' ? 'exercise' : exerciseType,
    title: `${prettySport(exerciseType)} ${formatDuration(seconds)}`,
  }
}

type FitRecord = Record<string, unknown>

const timeSeriesMetrics = ['heart_rate', 'power', 'cadence', 'speed'] as const

const extractTimeSeries = (records: FitRecord[]): FitActivity['timeSeries'] => {
  const timeSeries: FitActivity['timeSeries'] = []

  for (const rec of records) {
    const ts = rec.timestamp ? new Date(rec.timestamp as string) : undefined
    if (!ts) continue

    for (const metric of timeSeriesMetrics) {
      if (typeof rec[metric] === 'number' && (rec[metric] as number) > 0) {
        timeSeries.push({ metric, time: ts, value: rec[metric] as number })
      }
    }
  }

  return timeSeries
}

/**
 * Prefers start + elapsed duration (some exporters set timestamp = start_time).
 * Falls back to session timestamp, then last record timestamp.
 */
const computeEndTime = (
  session: FitRecord,
  startTime: Date,
  totalElapsed: number | undefined,
  records: FitRecord[] | undefined,
): Date => {
  if (totalElapsed) return new Date(startTime.getTime() + totalElapsed * 1000)

  if (session.timestamp) {
    const ts = new Date(session.timestamp as string)
    if (ts.getTime() > startTime.getTime()) return ts
  }

  if (records?.length) return new Date(records[records.length - 1].timestamp as string)

  return startTime
}

/**
 * Why the bytes cannot be a FIT file, or null. The parser trusts the length the header declares and
 * checksums that many bytes without yielding, so a header claiming more than the file holds is refused
 * before it is parsed.
 */
export const fitHeaderProblem = (bytes: Uint8Array): string | null => {
  if (bytes.length < 12) return 'File too small to be a FIT file'
  const headerLength = bytes[0]
  if (headerLength !== 12 && headerLength !== 14) return 'Not a FIT file: incorrect header size'
  const mark = String.fromCharCode(...bytes.subarray(8, 12))
  if (mark !== '.FIT') return "Not a FIT file: missing '.FIT' in the header"
  const dataLength = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(4, true)
  if (headerLength + dataLength > bytes.length) return 'The FIT file is shorter than its header says'
  return null
}

export const parseFitBuffer = async (buffer: ArrayBuffer | Buffer<ArrayBuffer>): Promise<FitActivity[]> => {
  const problem = fitHeaderProblem(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer))
  if (problem) throw new Error(problem)

  const parser = new FitParser({ force: true, mode: 'list' })

  const data = await parser.parseAsync(buffer).catch((reason: unknown) => {
    throw typeof reason === 'string' ? new Error(reason) : reason
  })

  const sessions = data.sessions as FitRecord[] | undefined
  if (!sessions?.length) throw new Error('No sessions found in FIT file')

  const records = data.records as FitRecord[] | undefined

  return sessions.map((session) => {
    const startTime = new Date(session.start_time as string)
    const totalElapsed = session.total_elapsed_time as number | undefined
    const endTime = computeEndTime(session, startTime, totalElapsed, records)

    const summaryData: Record<string, unknown> = {
      source_detail: 'fit_import',
    }
    if (session.total_calories !== undefined) summaryData.calories = session.total_calories
    if (session.total_distance !== undefined) summaryData.distance_meters = session.total_distance

    const duration = totalElapsed ?? (endTime.getTime() - startTime.getTime()) / 1000
    const { activity_type: activityType, title } = sportActivity(
      session.sport as string | undefined,
      session.sub_sport as string | undefined,
      duration,
    )

    return {
      activity_type: activityType,
      data: summaryData,
      end_time: endTime,
      notes: undefined,
      start_time: startTime,
      timeSeries: records?.length ? extractTimeSeries(records) : [],
      title,
    }
  })
}
