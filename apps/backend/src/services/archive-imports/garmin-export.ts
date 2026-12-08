/**
 * Reading a Garmin Connect data export. Garmin documents none of its JSON, so only fields whose meaning is
 * certain are read: anything unit-bearing whose unit is unverified is left in the record as it is.
 */

import { stripBom } from '@aurboda/api-spec'

import { fitEnumKey } from '../../integrations/garmin/fit.ts'
import { parseIsoTime } from '../activity-files/iso-time.ts'

type JsonObject = Record<string, unknown>

/** One activity of `summarizedActivities.json`. */
export interface GarminIndexEntry {
  activity_id: number
  name?: string
  /** Garmin's activity typeKey, e.g. `running`. */
  type_key?: string
  start_ms?: number
  /** `duration`, which the export gives in milliseconds. */
  duration_ms?: number
}

export interface SummarizedActivities {
  entries: GarminIndexEntry[]
  /** Records without a usable `activityId`. */
  left_out: number
}

/** A night of `sleepData.json` in the API's `SleepData` shape, as far as the sleep processor reads it. */
export interface GarminExportSleep {
  dailySleepDTO: {
    calendarDate: string
    sleepStartTimestampGMT: number
    sleepEndTimestampGMT: number
    deepSleepSeconds?: number
    lightSleepSeconds?: number
    remSleepSeconds?: number
    awakeSleepSeconds?: number
  }
  /** The record as the export has it, kept in the raw record. */
  archive_record: JsonObject
}

/** A day of a `UDSFile` in the API's `GarminDailySummary` shape, as far as its meaning is certain. */
export interface GarminExportDailySummary {
  calendarDate: string
  totalSteps?: number
  restingHeartRate?: number
  averageStressLevel?: number
  totalDistanceMeters?: number
  activeKilocalories?: number
  totalKilocalories?: number
  /** The record as the export has it, kept in the raw record. */
  archive_record: JsonObject
}

const DAILY_VALUE_KEYS = [
  'totalSteps',
  'restingHeartRate',
  'averageStressLevel',
  'totalDistanceMeters',
  'activeKilocalories',
  'totalKilocalories',
] as const

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const nonNegative = (value: unknown): number | undefined => {
  const number = finite(value)
  return number !== undefined && number >= 0 ? number : undefined
}

const positive = (value: unknown): number | undefined => {
  const number = finite(value)
  return number !== undefined && number > 0 ? number : undefined
}

const definedOnly = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T

export const garminActivityKey = (activityId: number): string => `activity:${activityId}`

export const parseExportJson = (bytes: Uint8Array): unknown =>
  JSON.parse(stripBom(new TextDecoder().decode(bytes)))

const MAX_KEYS_SHOWN = 30

/** The top-level keys of a record, to show in a message what was not recognised. */
export const recordKeys = (record: unknown): string => {
  if (!isObject(record)) {
    return Array.isArray(record) ? 'a list' : `a ${record === null ? 'null' : typeof record}`
  }
  const keys = Object.keys(record).sort()
  if (keys.length === 0) return 'no keys'
  const shown = keys.slice(0, MAX_KEYS_SHOWN).join(', ')
  return keys.length > MAX_KEYS_SHOWN ? `keys ${shown}, …` : `keys ${shown}`
}

/** What a JSON file holds, for a message: the keys of the object, or of the first record of the list. */
export const describeJson = (json: unknown): string =>
  Array.isArray(json) ? (json.length === 0 ? 'an empty list' : recordKeys(json[0])) : recordKeys(json)

/**
 * The records of an export file: a bare list, a list of objects that wrap lists (`[{ summarizedActivitiesExport:
 * […] }]`), or one object that wraps lists. Null when there is no list. `isRecord` tells a record holding lists of
 * its own from a wrapper.
 */
export const exportRecords = (json: unknown, isRecord: (value: JsonObject) => boolean): unknown[] | null => {
  const wraps = (value: unknown): value is JsonObject =>
    isObject(value) && !isRecord(value) && Object.values(value).some(Array.isArray)
  const unwrap = (value: JsonObject): unknown[] => Object.values(value).filter(Array.isArray).flat()
  if (Array.isArray(json)) return json.flatMap((entry) => (wraps(entry) ? unwrap(entry) : [entry]))
  return wraps(json) ? unwrap(json) : null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const DAY_MS = 86_400_000

const isoDate = (year: number, month: number, day: number): string | null => {
  const date = new Date(Date.UTC(year, month - 1, day))
  const valid =
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  return valid ? date.toISOString().slice(0, 10) : null
}

/**
 * A calendar date as `YYYY-MM-DD`, from `YYYY-MM-DD`, an older export's `{ date: 'Sep 2, 2026 12:00:00 AM' }`, or
 * epoch ms; null otherwise.
 */
export const parseCalendarDate = (value: unknown): string | null => {
  if (isObject(value)) return parseCalendarDate(value.date)
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null
    // The instant of the day's local midnight or of its UTC midnight: the nearest UTC midnight is the day
    // for any zone within ±12 h, where truncating would give the day before east of UTC.
    const date = new Date(Math.round(value / DAY_MS) * DAY_MS)
    return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null
  }
  if (typeof value !== 'string') return null
  const text = value.trim()
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:$|T| )/.exec(text)
  if (iso) return isoDate(Number(iso[1]), Number(iso[2]), Number(iso[3]))
  const named = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}),? (\d{4})(?:$|[ ,])/.exec(text)
  if (!named) return null
  const month = MONTHS.indexOf(named[1].toLowerCase())
  return month < 0 ? null : isoDate(Number(named[3]), month + 1, Number(named[2]))
}

/** Epoch ms, or ISO 8601 read as UTC when it has no offset (`2026-09-01T03:10:00.0`); null otherwise. */
export const parseExportTimestamp = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value !== 'string') return null
  return parseIsoTime(value)?.getTime() ?? null
}

const firstTimestamp = (record: JsonObject, keys: string[]): number | null => {
  for (const key of keys) {
    const time = parseExportTimestamp(record[key])
    if (time !== null) return time
  }
  return null
}

const activityIdOf = (value: unknown): number | null => {
  const id = typeof value === 'string' && /^\d+$/.test(value.trim()) ? Number(value) : value
  return typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

const typeKeyOf = (value: unknown): string | undefined => {
  const key = isObject(value) ? value.typeKey : value
  return typeof key === 'string' && key.trim() !== '' ? key.trim() : undefined
}

const nameOf = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

/** An activity of the summarized list: its id, name, typeKey, start and duration only; null without an id. */
export const garminIndexEntry = (record: unknown): GarminIndexEntry | null => {
  if (!isObject(record)) return null
  const activityId = activityIdOf(record.activityId)
  if (activityId === null) return null
  const start = firstTimestamp(record, ['startTimeGmt', 'beginTimestamp'])
  return definedOnly({
    activity_id: activityId,
    duration_ms: positive(record.duration),
    name: nameOf(record.name),
    start_ms: start === null ? undefined : Math.round(start),
    type_key: typeKeyOf(record.activityType),
  })
}

/** Null when the file holds no list of activities. */
export const parseSummarizedActivities = (json: unknown): SummarizedActivities | null => {
  const records = exportRecords(json, (value) => 'activityId' in value)
  if (!records) return null
  const entries = records.flatMap((record) => garminIndexEntry(record) ?? [])
  return { entries, left_out: records.length - entries.length }
}

export const isSleepRecord = (value: JsonObject): boolean =>
  'calendarDate' in value || 'sleepStartTimestampGMT' in value || 'sleepStartTimestampGmt' in value

export const isDailyRecord = (value: JsonObject): boolean => 'calendarDate' in value

const STAGE_KEYS = ['deepSleepSeconds', 'lightSleepSeconds', 'remSleepSeconds', 'awakeSleepSeconds'] as const

/**
 * A night of sleep; null without a date, a start and end, or any time in deep, light or REM sleep (e.g. an
 * unconfirmed sleep window).
 */
export const garminExportSleep = (record: unknown): GarminExportSleep | null => {
  if (!isObject(record)) return null
  const calendarDate = parseCalendarDate(record.calendarDate) ?? parseCalendarDate(record.sleepDate)
  const start = firstTimestamp(record, ['sleepStartTimestampGMT', 'sleepStartTimestampGmt', 'startTimeGMT'])
  const end = firstTimestamp(record, ['sleepEndTimestampGMT', 'sleepEndTimestampGmt', 'endTimeGMT'])
  const stages = definedOnly(Object.fromEntries(STAGE_KEYS.map((key) => [key, nonNegative(record[key])])))
  const slept = STAGE_KEYS.slice(0, 3).some((key) => (stages[key] ?? 0) > 0)
  if (!calendarDate || start === null || end === null || end <= start || !slept) return null
  return {
    archive_record: record,
    dailySleepDTO: {
      calendarDate,
      sleepEndTimestampGMT: end,
      sleepStartTimestampGMT: start,
      ...stages,
    },
  }
}

/** The day's average stress: the `TOTAL` entry of `allDayStress`, else a flat value; negative means no data. */
const averageStress = (record: JsonObject): number | undefined => {
  const list = isObject(record.allDayStress) ? record.allDayStress.aggregatorList : undefined
  const total = Array.isArray(list)
    ? list.find((entry) => isObject(entry) && entry.type === 'TOTAL')
    : undefined
  const value = finite(isObject(total) ? total.averageStressLevel : undefined) ?? record.averageStressLevel
  return nonNegative(value)
}

/** A day of daily summaries; null without a date. */
export const garminExportDailySummary = (record: unknown): GarminExportDailySummary | null => {
  if (!isObject(record)) return null
  const calendarDate = parseCalendarDate(record.calendarDate)
  if (!calendarDate) return null
  return definedOnly({
    activeKilocalories: nonNegative(record.activeKilocalories),
    archive_record: record,
    averageStressLevel: averageStress(record),
    calendarDate,
    restingHeartRate: positive(record.restingHeartRate) ?? positive(record.currentDayRestingHeartRate),
    totalDistanceMeters: nonNegative(record.totalDistanceMeters),
    totalKilocalories: nonNegative(record.totalKilocalories),
    totalSteps: nonNegative(record.totalSteps),
  })
}

export const hasDailyValues = (day: GarminExportDailySummary): boolean =>
  DAILY_VALUE_KEYS.some((key) => day[key] !== undefined)

/** The Garmin activity id an uploaded file's name may end with: the last run of six or more digits of its stem. */
export const garminIdInFileName = (path: string): number | null => {
  const stem = (path.split('/').at(-1) ?? '').replace(/\.[^.]*$/, '')
  const id = Number(stem.match(/\d{6,}/g)?.at(-1))
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

const SUB_SPORT_TYPE_KEYS: Record<string, Record<string, string>> = {
  cycling: {
    gravel_cycling: 'gravel_cycling',
    indoor_cycling: 'indoor_cycling',
    mountain: 'mountain_biking',
    road: 'road_biking',
    virtual_activity: 'virtual_ride',
  },
  fitness_equipment: {
    elliptical: 'elliptical',
    indoor_rowing: 'indoor_rowing',
    stair_climbing: 'stair_climbing',
  },
  running: { indoor_running: 'indoor_running', trail: 'trail_running', treadmill: 'treadmill_running' },
  swimming: { lap_swimming: 'lap_swimming', open_water: 'open_water_swimming' },
  training: {
    breathing: 'breathwork',
    cardio_training: 'cardio',
    pilates: 'pilates',
    strength_training: 'strength_training',
    yoga: 'yoga',
  },
  walking: { indoor_walking: 'indoor_walking' },
}

const SPORT_TYPE_KEYS: Record<string, string> = {
  alpine_skiing: 'resort_skiing_snowboarding',
  // TCX writes its sport as Running, Biking or Other.
  biking: 'cycling',
  cross_country_skiing: 'cross_country_skiing',
  cycling: 'cycling',
  fitness_equipment: 'fitness_equipment',
  hiking: 'hiking',
  rowing: 'rowing',
  running: 'running',
  swimming: 'swimming',
  training: 'training',
  walking: 'walking',
}

/** The Garmin typeKey for a FIT sport and sub sport (`running` + `trail` → `trail_running`); `other` when unknown. */
export const fitSportTypeKey = (sport?: string, subSport?: string): string => {
  const sportKey = sport ? fitEnumKey(sport) : ''
  const subSportKey = subSport ? fitEnumKey(subSport) : ''
  return SUB_SPORT_TYPE_KEYS[sportKey]?.[subSportKey] ?? SPORT_TYPE_KEYS[sportKey] ?? 'other'
}
