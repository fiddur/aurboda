import { type MetricType, parseDelimited, stripBom } from '@aurboda/api-spec'

import type { Location, TimeSeriesPoint } from '../../db/index.ts'
import type { SleepStage } from '../../integrations/garmin/sleep-stages.ts'

/** A Google Health CSV: its header (lower-cased, trimmed) and its rows by column name. */
export interface HealthCsv {
  header: string[]
  rows: Record<string, string>[]
}

export const readHealthCsv = (text: string): HealthCsv => {
  const [head = [], ...records] = parseDelimited(stripBom(text), ',')
  const header = head.map((name) => name.trim().toLowerCase())
  const rows = records
    .filter((record) => record.some((cell) => cell.trim() !== ''))
    .map((record) => Object.fromEntries(header.map((name, i) => [name, (record[i] ?? '').trim()])))
  return { header, rows }
}

const number = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined
  const value = Number(raw)
  return Number.isFinite(value) ? value : undefined
}

const positive = (raw: string | undefined): number | undefined => {
  const value = number(raw)
  return value !== undefined && value > 0 ? value : undefined
}

/** A timestamp as the export writes it (UTC ISO 8601, e.g. `2015-09-09T00:00:03Z`); one without a zone is UTC. */
export const healthTime = (raw: string | undefined): Date | undefined => {
  if (!raw) return undefined
  const hasZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(raw)
  const time = new Date(hasZone ? raw : `${raw}Z`)
  return Number.isNaN(time.getTime()) ? undefined : time
}

/** Noon UTC of the timestamp's date, where a once-a-day value is stored. */
const noonOfDate = (raw: string | undefined): Date | undefined => {
  const date = /^\d{4}-\d{2}-\d{2}/.exec(raw ?? '')?.[0]
  return date ? healthTime(`${date}T12:00:00Z`) : undefined
}

export type HealthMetricKind =
  | 'heart_rate'
  | 'steps'
  | 'distance'
  | 'floors'
  | 'resting_heart_rate'
  | 'hrv'
  | 'respiratory_rate'
  | 'weight'

export type HealthFileKind = HealthMetricKind | 'gps'

interface HealthMetricSpec {
  folder: string
  file: string
  metric: MetricType
  column: string
  label: string
  cumulative: boolean
  daily: boolean
  scale: number
}

const spec = (
  folder: string,
  file: string,
  metric: MetricType,
  column: string,
  label: string,
  options: Partial<Pick<HealthMetricSpec, 'cumulative' | 'daily' | 'scale'>> = {},
): HealthMetricSpec => ({
  column,
  cumulative: false,
  daily: false,
  file,
  folder,
  label,
  metric,
  scale: 1,
  ...options,
})

export const healthMetricSpecs: Record<HealthMetricKind, HealthMetricSpec> = {
  distance: spec('Distance', 'distance_', 'distance', 'distance', 'distance samples', { cumulative: true }),
  floors: spec('Floors', 'floors_', 'floors_climbed', 'floors', 'floor samples', { cumulative: true }),
  heart_rate: spec('Heart Rate', 'heart_rate_', 'heart_rate', 'beats per minute', 'heart rate samples'),
  hrv: spec(
    'Heart Rate Variability',
    'heart_rate_variability_',
    'hrv_rmssd',
    'root mean square of successive differences milliseconds',
    'HRV samples',
  ),
  respiratory_rate: spec(
    'Daily Respiratory Rate',
    '',
    'respiratory_rate',
    'breaths per minute',
    'respiratory rates',
    {
      daily: true,
    },
  ),
  resting_heart_rate: spec(
    'Daily Resting Heart Rate',
    '',
    'resting_heart_rate',
    'beats per minute',
    'resting heart rates',
    { daily: true },
  ),
  steps: spec('Steps', 'steps_', 'steps', 'steps', 'step samples', { cumulative: true }),
  weight: spec('Weight', '', 'weight', 'weight grams', 'weights', { scale: 1 / 1000 }),
}

const GPS_FOLDER = 'Gps Location'
const GPS_FILE = 'gps_location_'

const folderAndFile = (path: string): [string, string] => {
  const segments = path.split('/')
  return [(segments.at(-2) ?? '').toLowerCase(), (segments.at(-1) ?? '').toLowerCase()]
}

/** Which Google Health activity file a path is, by its folder and file name; null for any other. */
export const healthFileKind = (path: string): HealthFileKind | null => {
  const [folder, file] = folderAndFile(path)
  if (!file.endsWith('.csv')) return null
  if (folder === GPS_FOLDER.toLowerCase() && file.startsWith(GPS_FILE)) return 'gps'
  const kinds = Object.keys(healthMetricSpecs) as HealthMetricKind[]
  return (
    kinds.find((kind) => {
      const { file: prefix, folder: name } = healthMetricSpecs[kind]
      return folder === name.toLowerCase() && file.startsWith(prefix)
    }) ?? null
  )
}

/**
 * The points of a Google Health metric file, as `google_health`. A row without a readable time or value, or with a
 * value of 0 or less (no reading), is left out. A once-a-day value is stored at noon UTC of its date.
 */
export const parseHealthMetricCsv = (kind: HealthMetricKind, csv: HealthCsv): TimeSeriesPoint[] => {
  const { column, daily, metric, scale } = healthMetricSpecs[kind]
  return csv.rows.flatMap((row) => {
    const time = daily ? noonOfDate(row.timestamp) : healthTime(row.timestamp)
    const value = positive(row[column])
    return time && value !== undefined
      ? [{ metric, source: 'google_health' as const, time, value: value * scale }]
      : []
  })
}

export const parseHealthGpsCsv = (csv: HealthCsv): Location[] =>
  csv.rows.flatMap((row) => {
    const time = healthTime(row.timestamp)
    const lat = number(row.latitude)
    const lon = number(row.longitude)
    if (!time || lat === undefined || lon === undefined || (lat === 0 && lon === 0)) return []
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return []
    const altitude = number(row.altitude)
    return [{ altitude, lat, lon, source: 'google_health' as const, time }]
  })

export type HealthIndexKind = 'sleeps' | 'stages' | 'scores' | 'exercises'

const INDEX_FILES: [RegExp, HealthIndexKind][] = [
  [/^usersleeps_/, 'sleeps'],
  [/^usersleepstages_/, 'stages'],
  [/^usersleepscores_/, 'scores'],
  [/^userexercises_/, 'exercises'],
]

export const healthIndexKind = (path: string): HealthIndexKind | null => {
  const [, file] = folderAndFile(path)
  return INDEX_FILES.find(([pattern]) => pattern.test(file))?.[1] ?? null
}

export interface HealthSleep {
  sleep_id: string
  start: string
  end: string
  sleep_type?: string
  minutes_asleep?: number
  minutes_awake?: number
  data_source?: string
}

export interface HealthSleepStage {
  start: string
  end: string
  type: string
}

export interface HealthSleepScore {
  time: string
  overall_score: number
}

export interface HealthExercise {
  exercise_id: string
  start: string
  end: string
  activity_name: string
  log_type?: string
  calories?: number
  steps?: number
  distance_mm?: number
  average_hr?: number
  max_hr?: number
}

/** What the index knows of a sleep or an exercise, merged from the files that mention it. */
export type HealthIndexEntry = {
  sleep?: HealthSleep
  stages?: HealthSleepStage[]
  score?: HealthSleepScore
  exercise?: HealthExercise
}

export const sleepKey = (sleepId: string): string => `sleep:${sleepId}`
export const exerciseKey = (exerciseId: string): string => `exercise:${exerciseId}`

const iso = (raw: string | undefined): string | undefined => healthTime(raw)?.toISOString()

const text = (raw: string | undefined): string | undefined => (raw ? raw : undefined)

const parseSleep = (row: Record<string, string>): HealthSleep | null => {
  const start = iso(row.sleep_start)
  const end = iso(row.sleep_end)
  if (!row.sleep_id || !start || !end) return null
  return {
    data_source: text(row.data_source),
    end,
    minutes_asleep: number(row.minutes_asleep),
    minutes_awake: number(row.minutes_awake),
    sleep_id: row.sleep_id,
    sleep_type: text(row.sleep_type),
    start,
  }
}

const parseStage = (row: Record<string, string>): HealthSleepStage | null => {
  const start = iso(row.sleep_stage_start)
  const end = iso(row.sleep_stage_end)
  if (!row.sleep_id || !start || !end || !row.sleep_stage_type) return null
  return { end, start, type: row.sleep_stage_type }
}

const parseScore = (row: Record<string, string>): HealthSleepScore | null => {
  const time = iso(row.score_time)
  const overall = number(row.overall_score)
  if (!row.sleep_id || !time || overall === undefined) return null
  return { overall_score: overall, time }
}

/** A total the tracker measured, else the one logged by hand; an empty cell, 0 or -1 is none. */
const total = (row: Record<string, string>, name: string): number | undefined =>
  positive(row[`tracker_total_${name}`]) ?? positive(row[`manually_logged_total_${name}`])

const parseExercise = (row: Record<string, string>): HealthExercise | null => {
  const start = iso(row.exercise_start)
  const end = iso(row.exercise_end)
  if (!row.exercise_id || !start || !end) return null
  return {
    activity_name: row.activity_name ?? '',
    average_hr: positive(row.tracker_avg_heart_rate),
    calories: total(row, 'calories'),
    distance_mm: total(row, 'distance_mm'),
    end,
    exercise_id: row.exercise_id,
    log_type: text(row.log_type),
    max_hr: positive(row.tracker_peak_heart_rate),
    start,
    steps: total(row, 'steps'),
  }
}

/** The index entries a sleep or exercise file contributes, keyed; a sleep's stages are collected across its rows. */
export const parseHealthIndexCsv = (
  kind: HealthIndexKind,
  csv: HealthCsv,
): { key: string; data: HealthIndexEntry }[] => {
  if (kind === 'stages') {
    const bySleep = new Map<string, HealthSleepStage[]>()
    for (const row of csv.rows) {
      const stage = parseStage(row)
      if (!stage) continue
      bySleep.set(row.sleep_id, [...(bySleep.get(row.sleep_id) ?? []), stage])
    }
    return [...bySleep].map(([id, stages]) => ({ data: { stages }, key: sleepKey(id) }))
  }
  return csv.rows.flatMap((row): { key: string; data: HealthIndexEntry }[] => {
    if (kind === 'sleeps') {
      const sleep = parseSleep(row)
      return sleep ? [{ data: { sleep }, key: sleepKey(sleep.sleep_id) }] : []
    }
    if (kind === 'scores') {
      const score = parseScore(row)
      return score ? [{ data: { score }, key: sleepKey(row.sleep_id) }] : []
    }
    const exercise = parseExercise(row)
    return exercise ? [{ data: { exercise }, key: exerciseKey(exercise.exercise_id) }] : []
  })
}

/** Google Health stage → Health Connect sleep stage (1 awake, 2 sleeping, 4 light, 5 deep, 6 REM). */
const STAGE_CODES: Record<string, number> = {
  ASLEEP: 2,
  AWAKE: 1,
  DEEP: 5,
  LIGHT: 4,
  REM: 6,
  RESTLESS: 1,
  WAKE: 1,
}

/** The stages in the Health Connect shape, by start; a stage of an unknown type is left out. */
export const healthSleepStages = (stages: HealthSleepStage[]): SleepStage[] =>
  stages
    .flatMap((stage) => {
      const code = STAGE_CODES[stage.type.toUpperCase()]
      return code === undefined ? [] : [{ endTime: stage.end, stage: code, startTime: stage.start }]
    })
    .sort((a, b) => a.startTime.localeCompare(b.startTime))

const EXERCISE_TYPES: Record<string, string> = {
  bike: 'biking',
  elliptical: 'elliptical',
  hike: 'hiking',
  'outdoor bike': 'biking',
  'outdoor run': 'running',
  'outdoor walk': 'walking',
  run: 'running',
  spinning: 'biking_stationary',
  swim: 'swimming_pool',
  'treadmill run': 'running_treadmill',
  'treadmill walk': 'walking',
  walk: 'walking',
  weights: 'strength_training',
  yoga: 'yoga',
}

/** The Aurboda activity type of a Google Health exercise name; one not known is `other_workout`. */
export const healthExerciseType = (name: string): string =>
  EXERCISE_TYPES[name.trim().toLowerCase()] ?? 'other_workout'

/** The exercise's totals as activity data, only those it has. */
export const healthExerciseData = (exercise: HealthExercise): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries({
      average_hr: exercise.average_hr,
      calories: exercise.calories,
      distance: exercise.distance_mm === undefined ? undefined : exercise.distance_mm / 1000,
      log_type: exercise.log_type,
      max_hr: exercise.max_hr,
      steps: exercise.steps,
    }).filter(([, value]) => value !== undefined),
  )
