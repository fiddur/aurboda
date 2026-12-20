/**
 * Reading the export of Apple's Health app (`export.zip`): `export.xml`, one root element holding every sample as a
 * `Record` (by HealthKit type identifier), every `Workout` with its statistics, and a daily `ActivitySummary`; and
 * a GPX file per workout route. All values are attributes. Times are wall times with their offset
 * (`2024-05-01 07:00:00 +0200`). The page sends `export.xml` in parts, each whole elements wrapped in the root.
 */

import type { ExerciseTypeName, MetricType } from '@aurboda/api-spec'

import { XMLParser, XMLValidator } from 'fast-xml-parser'
import { createHash } from 'node:crypto'

import type { TimeSeriesPoint } from '../../db/index.ts'
import type { SleepStage } from '../../integrations/garmin/sleep-stages.ts'

import { definedOnly } from './outcomes.ts'

export const APPLE_HEALTH_SOURCE = 'apple_health'

const ATTRIBUTES = '@'

type Attributes = Record<string, string>

/** An element as the parser gives it: its attributes under `@`, each child element name with its list. */
export interface HealthElement {
  '@'?: Attributes
  [child: string]: HealthElement[] | Attributes | undefined
}

const parser = new XMLParser({
  attributeNamePrefix: '',
  attributesGroupName: ATTRIBUTES,
  htmlEntities: true,
  ignoreAttributes: false,
  isArray: (name, _path, _leaf, isAttribute) => !isAttribute && name !== ATTRIBUTES,
  parseAttributeValue: false,
  parseTagValue: false,
})

export const attributesOf = (element: HealthElement): Attributes => element['@'] ?? {}

export const childrenOf = (element: HealthElement, name: string): HealthElement[] => {
  const children = element[name]
  return Array.isArray(children) ? children : []
}

/**
 * The elements directly under the root, by name; null when the text holds no root element. Throws on text that is not
 * well-formed XML, e.g. a part cut in the middle of an element.
 */
export const readHealthXml = (xml: string): HealthElement | null => {
  if (xml.trim() === '') return null
  const valid = XMLValidator.validate(xml)
  if (valid !== true) throw new Error(`Not well-formed XML: ${valid.err.msg} (line ${valid.err.line})`)
  const document = parser.parse(xml) as Record<string, HealthElement[] | undefined>
  const rootName = Object.keys(document).find((name) => !name.startsWith('?'))
  return rootName ? (document[rootName]?.[0] ?? null) : null
}

const HEALTH_TIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?)\s*(Z|[+-]\d{2}:?\d{2})?$/

/** A time of the export (`2024-05-01 07:00:00 +0200`) as an instant; one without an offset is read as UTC. */
export const parseHealthTime = (value: string | undefined): Date | null => {
  const match = value ? HEALTH_TIME.exec(value.trim()) : null
  if (!match) return null
  const [, date, time, zone = 'Z'] = match
  const offset = zone === 'Z' ? zone : zone.replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2')
  const ms = Date.parse(`${date}T${time}${offset}`)
  return Number.isFinite(ms) ? new Date(ms) : null
}

const numberOf = (value: string | undefined): number | undefined => {
  if (value === undefined || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : undefined
}

type Convert = (value: number, unit: string) => number | null

const scaled =
  (factors: Record<string, number>): Convert =>
  (value, unit) =>
    unit in factors ? value * factors[unit] : null

const LENGTH_M = { cm: 0.01, ft: 0.3048, in: 0.0254, km: 1000, m: 1, mi: 1609.344, mm: 0.001, yd: 0.9144 }
const MASS_KG = { g: 0.001, kg: 1, lb: 0.45359237, oz: 0.028349523125, st: 6.35029318 }
const ENERGY_KCAL = { Cal: 1, J: 1 / 4184, cal: 0.001, kJ: 1 / 4.184, kcal: 1 }

const metres = scaled(LENGTH_M)
const kilograms = scaled(MASS_KG)
const kilocalories = scaled(ENERGY_KCAL)
const perMinute = scaled({ 'count/min': 1, 'count/s': 60 })
const milliseconds = scaled({ ms: 1, s: 1000 })
const count = scaled({ count: 1 })
const mmHg = scaled({ mmHg: 1 })
/** HealthKit keeps a percentage as a fraction of 1 (`0.97`); Aurboda as percent. */
const percent: Convert = (value, unit) => (unit === '%' && value <= 1 ? value * 100 : null)
const celsius: Convert = (value, unit) =>
  unit === 'degC' ? value : unit === 'degF' ? ((value - 32) * 5) / 9 : unit === 'K' ? value - 273.15 : null
/** `mL/min·kg`, however the dot and the order are written. */
const vo2: Convert = (value, unit) => {
  const letters = unit.toLowerCase().replaceAll(/[^a-z]/g, '')
  return letters === 'mlminkg' || letters === 'mlkgmin' ? value : null
}

export interface HealthMetricSpec {
  metric: MetricType
  label: string
  convert: Convert
  /** Summed per day: spread over the minutes it covers, and written by the daily rule. */
  cumulative?: boolean
}

const QUANTITY = 'HKQuantityTypeIdentifier'

/** The `Record` types read as time series, by their HealthKit identifier, as Health Connect's data is stored. */
export const healthMetricSpecs: Record<string, HealthMetricSpec> = {
  [`${QUANTITY}BloodPressureDiastolic`]: {
    convert: mmHg,
    label: 'diastolic blood pressures',
    metric: 'blood_pressure_diastolic',
  },
  [`${QUANTITY}BloodPressureSystolic`]: {
    convert: mmHg,
    label: 'systolic blood pressures',
    metric: 'blood_pressure_systolic',
  },
  [`${QUANTITY}BodyFatPercentage`]: { convert: percent, label: 'body fat readings', metric: 'body_fat' },
  [`${QUANTITY}BodyMass`]: { convert: kilograms, label: 'weights', metric: 'weight' },
  [`${QUANTITY}BodyTemperature`]: {
    convert: celsius,
    label: 'body temperatures',
    metric: 'body_temperature',
  },
  [`${QUANTITY}DistanceWalkingRunning`]: {
    convert: metres,
    cumulative: true,
    label: 'minutes of distance',
    metric: 'distance',
  },
  [`${QUANTITY}HeartRate`]: { convert: perMinute, label: 'heart rate samples', metric: 'heart_rate' },
  [`${QUANTITY}HeartRateVariabilitySDNN`]: {
    convert: milliseconds,
    label: 'HRV (SDNN) samples',
    metric: 'hrv_sdnn',
  },
  [`${QUANTITY}Height`]: { convert: metres, label: 'heights', metric: 'height' },
  [`${QUANTITY}LeanBodyMass`]: { convert: kilograms, label: 'lean body masses', metric: 'lean_body_mass' },
  [`${QUANTITY}OxygenSaturation`]: { convert: percent, label: 'SpO2 readings', metric: 'spo2' },
  [`${QUANTITY}RespiratoryRate`]: {
    convert: perMinute,
    label: 'respiratory rates',
    metric: 'respiratory_rate',
  },
  [`${QUANTITY}RestingHeartRate`]: {
    convert: perMinute,
    label: 'resting heart rates',
    metric: 'resting_heart_rate',
  },
  [`${QUANTITY}StepCount`]: { convert: count, cumulative: true, label: 'minutes of steps', metric: 'steps' },
  [`${QUANTITY}VO2Max`]: { convert: vo2, label: 'VO2max readings', metric: 'vo2_max' },
}

export const SLEEP_TYPE = 'HKCategoryTypeIdentifierSleepAnalysis'
export const MINDFUL_TYPE = 'HKCategoryTypeIdentifierMindfulSession'

/** A type identifier without its HealthKit prefix, for messages: `HKQuantityTypeIdentifierStepCount` → `StepCount`. */
export const shortTypeName = (type: string): string =>
  type.replace(/^HK(?:Quantity|Category|Correlation|Characteristic|Data)TypeIdentifier/, '')

const round3 = (value: number): number => Math.round(value * 1000) / 1000

export interface HealthSample {
  type: string
  source_name: string
  start: Date
  end: Date
  value: number
}

/** A `Record` of a metric type, its value in the metric's unit; null when its times, value or unit are not usable. */
export const healthMetricSample = (record: HealthElement, spec: HealthMetricSpec): HealthSample | null => {
  const attributes = attributesOf(record)
  const start = parseHealthTime(attributes.startDate)
  const end = parseHealthTime(attributes.endDate) ?? start
  const raw = numberOf(attributes.value)
  if (!start || !end || raw === undefined) return null
  const value = spec.convert(raw, attributes.unit ?? '')
  if (value === null || !Number.isFinite(value) || value <= 0) return null
  return {
    end,
    source_name: attributes.sourceName ?? '',
    start,
    type: attributes.type ?? '',
    value: round3(value),
  }
}

const MINUTE_MS = 60_000
const DAY_MS = 86_400_000

const floorMinute = (ms: number): number => Math.floor(ms / MINUTE_MS) * MINUTE_MS

/**
 * A cumulative sample spread over the minutes it covers, each minute (at its start) getting the share of the value
 * its overlap is of the sample. A sample of no length, or longer than a day, goes whole to the minute it starts in.
 */
export const spreadOverMinutes = (
  start: Date,
  end: Date,
  value: number,
): { time: number; value: number }[] => {
  const from = start.getTime()
  const to = end.getTime()
  const length = to - from
  if (length <= 0 || length > DAY_MS) return [{ time: floorMinute(from), value }]
  const shares: { time: number; value: number }[] = []
  for (let minute = floorMinute(from); minute < to; minute += MINUTE_MS) {
    const overlap = Math.min(to, minute + MINUTE_MS) - Math.max(from, minute)
    if (overlap > 0) shares.push({ time: minute, value: (value * overlap) / length })
  }
  return shares
}

/**
 * Cumulative samples as per-minute points of each metric. Every device counts on its own, so an iPhone and an Apple
 * Watch carried together both count the same steps: a device's samples add up within a minute, and of several
 * devices in one minute the largest count is kept rather than their sum.
 */
export const cumulativeMinutePoints = (samples: (HealthSample & { metric: string })[]): TimeSeriesPoint[] => {
  const bySource = new Map<string, number>()
  for (const sample of samples) {
    for (const { time, value } of spreadOverMinutes(sample.start, sample.end, sample.value)) {
      const key = `${sample.metric}|${time}|${sample.source_name}`
      bySource.set(key, (bySource.get(key) ?? 0) + value)
    }
  }
  const byMinute = new Map<string, TimeSeriesPoint>()
  for (const [key, value] of bySource) {
    const [metric, time] = key.split('|')
    const minuteKey = `${metric}|${time}`
    const existing = byMinute.get(minuteKey)
    if (!existing || existing.value < value) {
      byMinute.set(minuteKey, { metric, source: APPLE_HEALTH_SOURCE, time: new Date(Number(time)), value })
    }
  }
  return [...byMinute.values()].map((point) => ({ ...point, value: round3(point.value) }))
}

/** Health Connect's sleep stages: awake 1, asleep 2, light 4, deep 5, REM 6. */
const SLEEP_STAGES: Record<string, number> = {
  HKCategoryValueSleepAnalysisAsleep: 2,
  HKCategoryValueSleepAnalysisAsleepCore: 4,
  HKCategoryValueSleepAnalysisAsleepDeep: 5,
  HKCategoryValueSleepAnalysisAsleepREM: 6,
  HKCategoryValueSleepAnalysisAsleepUnspecified: 2,
  HKCategoryValueSleepAnalysisAwake: 1,
}
/** HealthKit's raw values: in bed 0, asleep 1, awake 2, core 3, deep 4, REM 5. */
const SLEEP_RAW_STAGES: Record<string, number> = { 1: 2, 2: 1, 3: 4, 4: 5, 5: 6 }
const IN_BED = new Set(['HKCategoryValueSleepAnalysisInBed', '0'])

export interface HealthSleepSample {
  source_name: string
  start: Date
  end: Date
  stage: number
}

/**
 * A sleep analysis `Record` as a stage, `in_bed` for time in bed (the iPhone's bedtime schedule, which is not sleep),
 * or null when unreadable.
 */
export const healthSleepSample = (record: HealthElement): HealthSleepSample | 'in_bed' | null => {
  const attributes = attributesOf(record)
  const value = attributes.value ?? ''
  if (IN_BED.has(value)) return 'in_bed'
  const stage = SLEEP_STAGES[value] ?? SLEEP_RAW_STAGES[value]
  const start = parseHealthTime(attributes.startDate)
  const end = parseHealthTime(attributes.endDate)
  if (stage === undefined || !start || !end || end <= start) return null
  return { end, source_name: attributes.sourceName ?? '', stage, start }
}

/** An in-bed `Record` as time asleep of no known stage, for a night no source has stages of; null when unreadable. */
export const healthInBedSample = (record: HealthElement): HealthSleepSample | null => {
  const attributes = attributesOf(record)
  const start = parseHealthTime(attributes.startDate)
  const end = parseHealthTime(attributes.endDate)
  if (!IN_BED.has(attributes.value ?? '') || !start || !end || end <= start) return null
  return { end, source_name: attributes.sourceName ?? '', stage: 2, start }
}

/** Samples of one source further apart than this are different sleeps. */
export const SLEEP_GAP_MS = 3_600_000

export interface HealthSleepPeriod {
  source_name: string
  start_ms: number
  end_ms: number
  stages: SleepStage[]
  /** Time in bed rather than sleep stages. */
  in_bed?: boolean
}

const stageOf = (sample: HealthSleepSample): SleepStage => ({
  endTime: sample.end.toISOString(),
  stage: sample.stage,
  startTime: sample.start.toISOString(),
})

/** Each source's samples as periods of sleep: a sample more than `SLEEP_GAP_MS` after the period so far starts another. */
export const groupSleepSamples = (samples: HealthSleepSample[]): HealthSleepPeriod[] => {
  const periods: HealthSleepPeriod[] = []
  const open = new Map<string, HealthSleepPeriod>()
  for (const sample of samples.toSorted((a, b) => a.start.getTime() - b.start.getTime())) {
    const current = open.get(sample.source_name)
    if (current && sample.start.getTime() - current.end_ms <= SLEEP_GAP_MS) {
      current.end_ms = Math.max(current.end_ms, sample.end.getTime())
      current.stages.push(stageOf(sample))
      continue
    }
    const period = {
      end_ms: sample.end.getTime(),
      source_name: sample.source_name,
      stages: [stageOf(sample)],
      start_ms: sample.start.getTime(),
    }
    periods.push(period)
    open.set(sample.source_name, period)
  }
  return periods
}

/** Each source's in-bed samples as periods, as `groupSleepSamples` groups sleep. */
export const groupInBedSamples = (samples: HealthSleepSample[]): HealthSleepPeriod[] =>
  groupSleepSamples(samples).map((period) => ({ ...period, in_bed: true }))

/** Periods of one source that touch, as one: a night the page sent in two parts. */
export const mergeSleepPeriods = (periods: HealthSleepPeriod[]): HealthSleepPeriod => ({
  ...(periods.some((p) => p.in_bed) ? { in_bed: true } : {}),
  end_ms: Math.max(...periods.map((p) => p.end_ms)),
  source_name: periods[0].source_name,
  stages: periods.flatMap((p) => p.stages).toSorted((a, b) => a.startTime.localeCompare(b.startTime)),
  start_ms: Math.min(...periods.map((p) => p.start_ms)),
})

const ASLEEP_STAGES = new Set([2, 4, 5, 6])

const stageMinutes = (stages: SleepStage[], included: (stage: number) => boolean): number =>
  Math.round(
    stages
      .filter((s) => included(s.stage))
      .reduce((sum, s) => sum + Date.parse(s.endTime) - Date.parse(s.startTime), 0) / MINUTE_MS,
  )

/** The data of a sleep stored from a period; null for a period of only awake time. */
export const healthSleepData = (period: HealthSleepPeriod): Record<string, unknown> | null => {
  const asleep = stageMinutes(period.stages, (stage) => ASLEEP_STAGES.has(stage))
  if (!period.stages.some((s) => ASLEEP_STAGES.has(s.stage))) return null
  return {
    minutes_asleep: asleep,
    minutes_awake: stageMinutes(period.stages, (stage) => stage === 1),
    source_name: period.source_name,
    stages: period.stages,
  }
}

/** Minutes covered by the stages, time covered by more than one counted once. */
const coveredMinutes = (stages: SleepStage[]): number => {
  let covered = 0
  let reached = -Infinity
  for (const stage of stages.toSorted((a, b) => a.startTime.localeCompare(b.startTime))) {
    const start = Math.max(Date.parse(stage.startTime), reached)
    const end = Date.parse(stage.endTime)
    if (end > start) covered += end - start
    reached = Math.max(reached, end)
  }
  return Math.round(covered / MINUTE_MS)
}

/** The data of a sleep stored from an in-bed period: its time in bed counted as asleep, flagged as bed time. */
export const healthInBedData = (period: HealthSleepPeriod): Record<string, unknown> => {
  const minutes = coveredMinutes(period.stages)
  return {
    in_bed_only: true,
    minutes_asleep: minutes,
    minutes_in_bed: minutes,
    source_name: period.source_name,
    stages: period.stages,
  }
}

const hashOf = (...parts: string[]): string =>
  createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 24)

export const sleepExternalId = (period: HealthSleepPeriod): string =>
  period.in_bed
    ? `apple-health-sleep-${hashOf(period.source_name, new Date(period.start_ms).toISOString(), 'in_bed')}`
    : `apple-health-sleep-${hashOf(period.source_name, new Date(period.start_ms).toISOString())}`

export interface HealthActivity {
  /** What the import item of it is called. */
  key: string
  activity_type: string
  title: string
  external_id: string
  start_time: Date
  end_time: Date
  data: Record<string, unknown>
}

/** A mindful session as a meditation; null without readable times. */
export const healthMindfulSession = (record: HealthElement): HealthActivity | null => {
  const attributes = attributesOf(record)
  const start = parseHealthTime(attributes.startDate)
  const end = parseHealthTime(attributes.endDate)
  if (!start || !end || end < start) return null
  const source = attributes.sourceName ?? ''
  return {
    activity_type: 'meditation',
    data: { source_name: source },
    end_time: end,
    external_id: `apple-health-mindful-${hashOf(source, start.toISOString(), end.toISOString())}`,
    key: `mindful:${start.toISOString()}:${source}`,
    start_time: start,
    title: 'Mindful session',
  }
}

const WORKOUT_PREFIX = 'HKWorkoutActivityType'

const WORKOUT_TYPES: Record<string, ExerciseTypeName> = {
  AmericanFootball: 'football_american',
  AustralianFootball: 'football_australian',
  Badminton: 'badminton',
  Baseball: 'baseball',
  Basketball: 'basketball',
  Boxing: 'boxing',
  CardioDance: 'dancing',
  Climbing: 'rock_climbing',
  Cooldown: 'stretching',
  CoreTraining: 'strength_training',
  Cricket: 'cricket',
  CrossCountrySkiing: 'skiing',
  Cycling: 'biking',
  Dance: 'dancing',
  DiscSports: 'frisbee_disc',
  DownhillSkiing: 'skiing',
  Elliptical: 'elliptical',
  Fencing: 'fencing',
  Flexibility: 'stretching',
  FunctionalStrengthTraining: 'strength_training',
  Golf: 'golf',
  Gymnastics: 'gymnastics',
  Handball: 'handball',
  HighIntensityIntervalTraining: 'high_intensity_interval_training',
  Hiking: 'hiking',
  JumpRope: 'jump_rope',
  Kickboxing: 'martial_arts',
  MartialArts: 'martial_arts',
  PaddleSports: 'paddling',
  Pilates: 'pilates',
  Racquetball: 'racquetball',
  Rowing: 'rowing',
  Rugby: 'rugby',
  Running: 'running',
  Sailing: 'sailing',
  SkatingSports: 'skating',
  Snowboarding: 'snowboarding',
  Soccer: 'soccer',
  SocialDance: 'dancing',
  Softball: 'softball',
  Squash: 'squash',
  StairClimbing: 'stair_climbing',
  Stairs: 'stair_climbing',
  SurfingSports: 'surfing',
  Swimming: 'swimming_pool',
  TableTennis: 'table_tennis',
  Tennis: 'tennis',
  TraditionalStrengthTraining: 'weightlifting',
  Volleyball: 'volleyball',
  Walking: 'walking',
  WaterPolo: 'water_polo',
  WheelchairRunPace: 'wheelchair',
  WheelchairWalkPace: 'wheelchair',
  Yoga: 'yoga',
}

const INDOOR_TYPES: Partial<Record<ExerciseTypeName, ExerciseTypeName>> = {
  biking: 'biking_stationary',
  rowing: 'rowing_machine',
  running: 'running_treadmill',
}

/** HealthKit's swimming location: 1 a pool, 2 open water. */
const OPEN_WATER = '2'

/** The Aurboda type of a workout: by its activity type, indoors and swimming location; one not known is `other_workout`. */
export const healthWorkoutType = (
  workoutActivityType: string,
  metadata: Record<string, string> = {},
): ExerciseTypeName => {
  const type = WORKOUT_TYPES[workoutActivityType.replace(WORKOUT_PREFIX, '')] ?? 'other_workout'
  if (type === 'swimming_pool' && metadata.HKSwimmingLocationType === OPEN_WATER) return 'swimming_open_water'
  if (metadata.HKIndoorWorkout === '1') return INDOOR_TYPES[type] ?? type
  return type
}

/** `HKWorkoutActivityTypeTraditionalStrengthTraining` → `Traditional strength training`. */
export const healthWorkoutTitle = (workoutActivityType: string): string => {
  const words = workoutActivityType
    .replace(WORKOUT_PREFIX, '')
    .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
  return words ? words[0].toUpperCase() + words.slice(1) : 'Workout'
}

const metadataOf = (element: HealthElement): Record<string, string> =>
  Object.fromEntries(
    childrenOf(element, 'MetadataEntry').flatMap((entry) => {
      const { key, value } = attributesOf(entry)
      return key && value !== undefined ? [[key, value]] : []
    }),
  )

/** A metadata quantity with its unit (`2850 cm`) in metres. */
const metadataMetres = (value: string | undefined): number | undefined => {
  const match = value ? /^\s*([\d.]+)\s*([A-Za-z]+)\s*$/.exec(value) : null
  if (!match) return undefined
  return metres(Number(match[1]), match[2]) ?? undefined
}

const positive = (value: number | null | undefined): number | undefined =>
  value !== null && value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined

export const round1 = (value: number | undefined): number | undefined =>
  value === undefined ? undefined : Math.round(value * 10) / 10

/** The workout's statistics, its own and those of each of its activities (a multisport workout has several). */
const statisticsOf = (workout: HealthElement): Attributes[] =>
  [workout, ...childrenOf(workout, 'WorkoutActivity')].flatMap((element) =>
    childrenOf(element, 'WorkoutStatistics').map(attributesOf),
  )

const sumStatistic = (
  statistics: Attributes[],
  matches: (type: string) => boolean,
  convert: Convert,
): number | undefined => {
  const values = statistics.flatMap((s) => {
    const sum = numberOf(s.sum)
    const value = sum === undefined || !matches(s.type ?? '') ? null : convert(sum, s.unit ?? '')
    return value === null ? [] : [value]
  })
  return values.length > 0 ? values.reduce((total, value) => total + value, 0) : undefined
}

const heartRateStatistic = (statistics: Attributes[], field: 'average' | 'maximum'): number | undefined => {
  const heartRate = statistics.find((s) => s.type === `${QUANTITY}HeartRate`)
  const value = heartRate ? numberOf(heartRate[field]) : undefined
  return value === undefined ? undefined : positive(perMinute(value, heartRate?.unit ?? ''))
}

/** A total the workout's attribute gives, in its own unit attribute. */
const workoutTotal = (attributes: Attributes, name: string, convert: Convert): number | undefined => {
  const value = numberOf(attributes[name])
  return value === undefined ? undefined : positive(convert(value, attributes[`${name}Unit`] ?? ''))
}

/** The workout's distance and energy from its totals, else its statistics; its heart rate from its statistics. */
const workoutTotals = (attributes: Attributes, statistics: Attributes[]) => {
  const averageHr = heartRateStatistic(statistics, 'average')
  const maxHr = heartRateStatistic(statistics, 'maximum')
  return {
    average_hr: averageHr === undefined ? undefined : Math.round(averageHr),
    calories: round1(
      workoutTotal(attributes, 'totalEnergyBurned', kilocalories) ??
        positive(sumStatistic(statistics, (type) => type === `${QUANTITY}ActiveEnergyBurned`, kilocalories)),
    ),
    distance: round1(
      workoutTotal(attributes, 'totalDistance', metres) ??
        positive(sumStatistic(statistics, (type) => type.startsWith(`${QUANTITY}Distance`), metres)),
    ),
    max_hr: maxHr === undefined ? undefined : Math.round(maxHr),
  }
}

const durationMs = scaled({ h: 3_600_000, hr: 3_600_000, min: MINUTE_MS, s: 1000 })

/**
 * The workout's end: its `endDate`, or its start plus its `duration` when the end is missing or not after the start
 * (Strava wrote its workouts so).
 */
const workoutEnd = (attributes: Attributes, start: Date, end: Date | null): Date | null => {
  if (end && end > start) return end
  const value = numberOf(attributes.duration)
  const duration =
    value === undefined ? undefined : positive(durationMs(value, attributes.durationUnit ?? ''))
  return duration === undefined ? end : new Date(start.getTime() + duration)
}

/**
 * A workout as an activity, with the totals it has; null without readable times. Its id hashes the export's own
 * `endDate`, not the end taken from its duration, so rows stored before that end was read keep their id.
 */
export const healthWorkout = (workout: HealthElement): HealthActivity | null => {
  const attributes = attributesOf(workout)
  const start = parseHealthTime(attributes.startDate)
  const exportedEnd = parseHealthTime(attributes.endDate)
  const end = start ? workoutEnd(attributes, start, exportedEnd) : null
  if (!start || !end || end < start) return null
  const kind = attributes.workoutActivityType ?? ''
  const source = attributes.sourceName ?? ''
  const metadata = metadataOf(workout)
  const short = kind.replace(WORKOUT_PREFIX, '') || 'Workout'
  return {
    activity_type: healthWorkoutType(kind, metadata),
    data: definedOnly({
      ...workoutTotals(attributes, statisticsOf(workout)),
      elevation_gain: round1(positive(metadataMetres(metadata.HKElevationAscended))),
      indoor: metadata.HKIndoorWorkout === undefined ? undefined : metadata.HKIndoorWorkout === '1',
      source_name: source,
      workout_type: kind || undefined,
    }),
    end_time: end,
    external_id: `apple-health-workout-${hashOf(source, kind, start.toISOString(), (exportedEnd ?? start).toISOString())}`,
    key: `workout:${start.toISOString()}:${short}:${source}`,
    start_time: start,
    title: healthWorkoutTitle(kind),
  }
}
