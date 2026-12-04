import type { RecordMesg } from '@garmin/fitsdk'

import type { ActivitySample, ParsedActivityFile } from './types.ts'

import { parseActivityFile } from '../../integrations/garmin/fit.ts'

const SEMICIRCLE_TO_DEGREES = 180 / 2 ** 31

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const validDate = (value: unknown): Date | undefined =>
  value instanceof Date && Number.isFinite(value.getTime()) ? value : undefined

const recordSample = (record: RecordMesg): ActivitySample | null => {
  const time = validDate(record.timestamp)
  if (!time) return null
  const lat = num(record.positionLat)
  const lon = num(record.positionLong)
  const hasPosition = lat !== undefined && lon !== undefined && !(lat === 0 && lon === 0)
  return {
    altitude: num(record.enhancedAltitude) ?? num(record.altitude),
    cadence: num(record.cadence),
    distance: num(record.distance),
    heart_rate: num(record.heartRate),
    lat: hasPosition ? lat * SEMICIRCLE_TO_DEGREES : undefined,
    lon: hasPosition ? lon * SEMICIRCLE_TO_DEGREES : undefined,
    power: num(record.power),
    speed: num(record.enhancedSpeed) ?? num(record.speed),
    temperature: num(record.temperature),
    time,
  }
}

/** The activity of a bare FIT file, or null when it has no session with a start time. */
export const parseFitActivity = (bytes: Uint8Array): ParsedActivityFile | null => {
  const fit = parseActivityFile(bytes)
  const session = fit?.sessions.find((s) => validDate(s.startTime))
  const start = validDate(session?.startTime)
  if (!fit || !session || !start) return null

  const samples = fit.records.flatMap((record) => recordSample(record) ?? [])
  const elapsed = num(session.totalElapsedTime)
  const end =
    elapsed !== undefined ? new Date(start.getTime() + elapsed * 1000) : (samples.at(-1)?.time ?? start)

  return {
    calories: num(session.totalCalories),
    distance_meters: num(session.totalDistance),
    end_time: end,
    fit,
    format: 'fit',
    samples,
    sport: session.sport === undefined ? undefined : String(session.sport),
    start_time: start,
    sub_sport: session.subSport === undefined ? undefined : String(session.subSport),
  }
}
