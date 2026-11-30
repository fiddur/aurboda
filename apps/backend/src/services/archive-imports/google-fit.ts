import type { SleepStage } from '../../integrations/garmin/sleep-stages.ts'

type JsonObject = Record<string, unknown>

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const finite = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const string = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined

const time = (value: unknown): Date | undefined => {
  const raw = string(value)
  const parsed = raw ? new Date(raw) : undefined
  return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined
}

export interface FitSegment {
  activity: string
  start: Date
  end: Date
}

export interface FitSession {
  activity: string
  start: Date
  end: Date
  name?: string
  description?: string
  origin_app?: string
  calories?: number
  distance?: number
  steps?: number
  segments: FitSegment[]
}

const aggregate = (aggregates: unknown, metric: string): number | undefined => {
  if (!Array.isArray(aggregates)) return undefined
  const found = aggregates.find((entry) => isObject(entry) && entry.metricName === metric)
  return isObject(found) ? (finite(found.floatValue) ?? finite(found.intValue)) : undefined
}

const segmentOf = (value: unknown): FitSegment[] => {
  if (!isObject(value)) return []
  const activity = string(value.fitnessActivity)
  const start = time(value.startTime)
  const end = time(value.endTime)
  return activity && start && end ? [{ activity, end, start }] : []
}

/** A file of `Fit/All Sessions/`; null when it has no activity, start and end. */
export const parseFitSession = (json: unknown): FitSession | null => {
  if (!isObject(json)) return null
  const activity = string(json.fitnessActivity)
  const start = time(json.startTime)
  const end = time(json.endTime)
  if (!activity || !start || !end) return null
  return {
    activity,
    calories: aggregate(json.aggregate, 'com.google.calories.expended'),
    description: string(json.description),
    distance: aggregate(json.aggregate, 'com.google.distance.delta'),
    end,
    name: string(json.name),
    origin_app: isObject(json.application) ? string(json.application.packageName) : undefined,
    segments: Array.isArray(json.segment) ? json.segment.flatMap(segmentOf) : [],
    start,
    steps: aggregate(json.aggregate, 'com.google.step_count.delta'),
  }
}

const ACTIVITY_TYPES: Record<string, string> = {
  biking: 'biking',
  dancing: 'dancing',
  guided_breathing: 'meditation',
  gymnastics: 'gymnastics',
  hiking: 'hiking',
  meditation: 'meditation',
  pilates: 'pilates',
  running: 'running',
  'running.treadmill': 'running_treadmill',
  sleep: 'sleep',
  strength_training: 'strength_training',
  swimming: 'swimming_pool',
  'swimming.pool': 'swimming_pool',
  walking: 'walking',
  'walking.treadmill': 'walking',
  weightlifting: 'weightlifting',
  yoga: 'yoga',
}

/** The Aurboda activity type of a Google Fit `fitnessActivity`; one not known is `other_workout`. */
export const fitActivityType = (fitnessActivity: string): string =>
  ACTIVITY_TYPES[fitnessActivity.toLowerCase()] ?? 'other_workout'

/** Google Fit sleep segment → Health Connect sleep stage (1 awake, 2 sleeping, 4 light, 5 deep, 6 REM). */
const SLEEP_STAGES: Record<string, number> = {
  sleep: 2,
  'sleep.awake': 1,
  'sleep.deep': 5,
  'sleep.light': 4,
  'sleep.rem': 6,
}

export const fitSleepStages = (segments: FitSegment[]): SleepStage[] =>
  segments
    .flatMap((segment) => {
      const stage = SLEEP_STAGES[segment.activity.toLowerCase()]
      return stage === undefined
        ? []
        : [{ endTime: segment.end.toISOString(), stage, startTime: segment.start.toISOString() }]
    })
    .sort((a, b) => a.startTime.localeCompare(b.startTime))

export interface FitDataPoint {
  type: string
  time: Date
  /** The point's values in order (`fpVal` or `intVal`), NaN where one has neither. */
  values: number[]
}

export interface FitDataFile {
  data_source: string
  points: FitDataPoint[]
}

/**
 * Nanoseconds since the epoch as milliseconds. They exceed 2^53, so a JSON number has lost its last digits; that
 * is well below a millisecond. A string is read exactly.
 */
const nanosToMs = (value: unknown): number | undefined => {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.round(value / 1_000_000)
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(BigInt(value) / 1_000_000n)
  return undefined
}

const valueOf = (entry: unknown): number => {
  const value = isObject(entry) && isObject(entry.value) ? entry.value : undefined
  return finite(value?.fpVal) ?? finite(value?.intVal) ?? Number.NaN
}

const dataPointOf = (value: unknown, fallbackType: string): FitDataPoint[] => {
  if (!isObject(value)) return []
  const ms = nanosToMs(value.startTimeNanos)
  if (ms === undefined || !Array.isArray(value.fitValue)) return []
  return [
    {
      time: new Date(ms),
      type: string(value.dataTypeName) ?? fallbackType,
      values: value.fitValue.map(valueOf),
    },
  ]
}

/** The type in a data source id like `raw:com.google.heart_rate.bpm:fi.polar.polarflow:`. */
const typeOfDataSource = (dataSource: string): string => dataSource.split(':')[1] ?? ''

/** A file (or a part of one) of `Fit/All Data/`; null when it is not `{ "Data Source", "Data Points": [...] }`. */
export const parseFitDataFile = (json: unknown): FitDataFile | null => {
  if (!isObject(json) || !Array.isArray(json['Data Points'])) return null
  const dataSource = string(json['Data Source']) ?? ''
  const fallbackType = typeOfDataSource(dataSource)
  return {
    data_source: dataSource,
    points: json['Data Points'].flatMap((point) => dataPointOf(point, fallbackType)),
  }
}
