import type { HealthBridgeBatchSample, HealthBridgeBatchSleepSession, MetricType } from '@aurboda/api-spec'

import { isKnownTimezone, UUID_RE } from '@aurboda/api-spec'

import type { HealthSleepPeriod } from '../../services/archive-imports/apple-health-export.ts'
import type { SleepStage } from '../garmin/sleep-stages.ts'

import { localMidnightToUtc } from '../../db/health-connect.ts'

interface MappingCommon {
  /** The unit the app sends the type in; a sample in any other is not mapped. */
  unit: string
  /** Multiplies the app's value into the metric's stored unit (a catalogue metric's: the entry's unit). */
  factor: number
  /** A point-in-time measurement, kept as a raw record as well; streams are not. */
  keep_raw: boolean
}

export interface BuiltInMetricMapping extends MappingCommon {
  metric: MetricType
  /** Summed per day: spread over its minutes, or written as the day's total. */
  cumulative: boolean
  catalog?: undefined
}

/** A metric of the metric catalogue, adopted into the user's custom metrics on its first value. */
export interface CatalogMetricMapping extends MappingCommon {
  metric: string
  cumulative: false
  catalog: {
    /** The catalogue entry's stored unit, the unit the value is in after `factor`. */
    unit: string
    /** Taken only as a completed day's total, one point a day; a single sample is not stored. */
    daily_total: boolean
  }
}

export type HealthBridgeMetricMapping = BuiltInMetricMapping | CatalogMetricMapping

const mapping = (
  metric: MetricType,
  unit: string,
  { cumulative = false, factor = 1, keep_raw = false } = {},
): BuiltInMetricMapping => ({ cumulative, factor, keep_raw, metric, unit })

const catalogMapping = (
  metric: string,
  unit: string,
  catalogUnit: string,
  { daily_total = false, factor = 1, keep_raw = false } = {},
): CatalogMetricMapping => ({
  catalog: { daily_total, unit: catalogUnit },
  cumulative: false,
  factor,
  keep_raw,
  metric,
  unit,
})

const MG_DL_PER_MMOL_L = 18.016

/** By the app's `type_code`. */
export const healthBridgeMetricMappings: Readonly<Record<string, HealthBridgeMetricMapping>> = {
  blood_glucose: mapping('blood_glucose', 'mg/dL', { factor: 1 / MG_DL_PER_MMOL_L }),
  blood_pressure_diastolic: mapping('blood_pressure_diastolic', 'mmHg', { keep_raw: true }),
  blood_pressure_systolic: mapping('blood_pressure_systolic', 'mmHg', { keep_raw: true }),
  body_fat_percentage: mapping('body_fat', '%', { keep_raw: true }),
  body_mass: mapping('weight', 'kg', { keep_raw: true }),
  body_mass_index: catalogMapping('bmi', 'kg/m²', 'kg/m²', { keep_raw: true }),
  body_temperature: mapping('body_temperature', '°C', { keep_raw: true }),
  distance_walking_running: mapping('distance', 'm', { cumulative: true }),
  environmental_audio_exposure: catalogMapping('ambient_sound_level', 'dBASPL', 'dB'),
  exercise_time: catalogMapping('exercise_time', 'minutes', 'min', { daily_total: true }),
  flights_climbed: mapping('floors_climbed', 'count', { cumulative: true }),
  headphone_audio_exposure: catalogMapping('headphone_sound_level', 'dBASPL', 'dB'),
  heart_rate: mapping('heart_rate', 'bpm'),
  heart_rate_variability_sdnn: mapping('hrv_sdnn', 'ms'),
  height: mapping('height', 'cm', { factor: 0.01, keep_raw: true }),
  hydration: mapping('hydration', 'mL', { keep_raw: true }),
  lean_body_mass: mapping('lean_body_mass', 'kg', { keep_raw: true }),
  oxygen_saturation: mapping('spo2', '%'),
  respiratory_rate: mapping('respiratory_rate', 'brpm'),
  resting_heart_rate: mapping('resting_heart_rate', 'bpm', { keep_raw: true }),
  running_ground_contact_time: mapping('ground_contact_time', 'ms'),
  running_power: mapping('power', 'watts'),
  running_speed: mapping('speed', 'm/s'),
  running_stride_length: mapping('stride_length', 'cm', { factor: 0.01 }),
  running_vertical_oscillation: mapping('vertical_oscillation', 'cm'),
  skin_temperature: catalogMapping('skin_temperature', '°C', '°C', { keep_raw: true }),
  stand_time: catalogMapping('stand_time', 'minutes', 'min', { daily_total: true }),
  steps: mapping('steps', 'count', { cumulative: true }),
  vo2_max: mapping('vo2_max', 'mL/kg/min', { keep_raw: true }),
  walking_asymmetry_percentage: catalogMapping('walking_asymmetry', '%', '%'),
  walking_double_support_percentage: catalogMapping('walking_double_support', '%', '%'),
  walking_speed: catalogMapping('walking_speed', 'm/s', 'm/s'),
  walking_steadiness: catalogMapping('walking_steadiness', '%', '%'),
  walking_step_length: catalogMapping('walking_step_length', 'cm', 'cm'),
  waist_circumference: catalogMapping('waist_circumference', 'cm', 'cm', { keep_raw: true }),
  weight: mapping('weight', 'kg', { keep_raw: true }),
}

/** The sample's mapping, or null when its type is not mapped or it comes in another unit. */
export const mappingOf = (sample: Pick<HealthBridgeBatchSample, 'type_code' | 'unit'>) => {
  const found = Object.hasOwn(healthBridgeMetricMappings, sample.type_code)
    ? healthBridgeMetricMappings[sample.type_code]
    : undefined
  return found && found.unit === sample.unit ? found : null
}

const round3 = (value: number): number => Math.round(value * 1000) / 1000

export const mappedValue = (found: HealthBridgeMetricMapping, value: number): number =>
  round3(value * found.factor)

/**
 * A calendar day's total from HealthKit statistics, rather than one sample. A `daily_sum` without a calendar day
 * (older versions of the app) is one too: read as a sample it would be spread over the day's minutes.
 */
export const isDailyTotal = ({ metadata }: Pick<HealthBridgeBatchSample, 'metadata'>): boolean =>
  metadata.sample_kind === 'daily_aggregate' || metadata.aggregation === 'daily_sum'

const isCalendarDay = (value: string | undefined): value is string => {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = Date.parse(`${value}T00:00:00Z`)
  return Number.isFinite(ms) && new Date(ms).toISOString().startsWith(value)
}

export interface DailyTotal {
  metric: MetricType
  date: string
  timezone: string
  value: number
}

type DailySample = Pick<HealthBridgeBatchSample, 'metadata' | 'type_code' | 'unit' | 'value'>

/** The total's day and time zone, when both are real and its value is one. */
const dayOf = ({ metadata, value }: DailySample): { date: string; timezone: string } | null => {
  const { calendar_day: date, time_zone_identifier: timezone } = metadata
  if (!isCalendarDay(date) || !timezone || !isKnownTimezone(timezone)) return null
  if (!Number.isFinite(value) || value < 0) return null
  return { date, timezone }
}

export const HEALTH_BRIDGE_ENERGY_UNIT = 'kcal'

/**
 * The energy types, by `type_code`, taken only as a completed day's total: `energy` is the active energy
 * (`active_energy` its older name), `basal_energy` the resting energy. A single sample of them is not stored.
 */
export const healthBridgeEnergyTypes: Readonly<Record<string, 'active' | 'basal'>> = {
  active_energy: 'active',
  basal_energy: 'basal',
  energy: 'active',
}

export interface DailyEnergy {
  kind: 'active' | 'basal'
  date: string
  timezone: string
  value: number
}

/** A daily total of active or basal energy in kcal, with a real day and a known time zone; null otherwise. */
export const dailyEnergyOf = (sample: DailySample): DailyEnergy | null => {
  const kind = Object.hasOwn(healthBridgeEnergyTypes, sample.type_code)
    ? healthBridgeEnergyTypes[sample.type_code]
    : undefined
  if (!kind || sample.unit !== HEALTH_BRIDGE_ENERGY_UNIT || !isDailyTotal(sample)) return null
  const day = dayOf(sample)
  return day && { ...day, kind, value: round3(sample.value) }
}

/** `dailyEnergyOf` a daily total as its raw record keeps it; null when the record is not one. */
export const storedDailyEnergyOf = (data: Record<string, unknown>): DailyEnergy | null => {
  const { metadata, type_code: typeCode, unit, value } = data
  if (typeof typeCode !== 'string' || typeof unit !== 'string' || typeof value !== 'number') return null
  if (typeof metadata !== 'object' || metadata === null) return null
  const strings = Object.entries(metadata).filter((e): e is [string, string] => typeof e[1] === 'string')
  return dailyEnergyOf({ metadata: Object.fromEntries(strings), type_code: typeCode, unit, value })
}

const energyKey = ({ date, timezone }: DailyEnergy): string => `${date}|${timezone}`

/**
 * Each day's `calories_total`, its active plus its basal energy, for every day and time zone `received` has
 * either of them and the other is known: from `received` (the last one wins) or else from `stored` (the first
 * one wins: the most recently received first).
 */
export const dailyTotalEnergy = (received: DailyEnergy[], stored: DailyEnergy[]): DailyTotal[] => {
  const days = new Map<string, { date: string; timezone: string; active?: number; basal?: number }>()
  const dayFor = (e: DailyEnergy) =>
    days.getOrInsertComputed(energyKey(e), () => ({ date: e.date, timezone: e.timezone }))
  for (const e of received) dayFor(e)[e.kind] = e.value
  for (const e of stored) {
    const day = days.get(energyKey(e))
    if (day && day[e.kind] === undefined) day[e.kind] = e.value
  }
  return [...days.values()].flatMap(({ active, basal, date, timezone }) =>
    active === undefined || basal === undefined
      ? []
      : [{ date, metric: 'calories_total' as const, timezone, value: round3(active + basal) }],
  )
}

/**
 * A daily total of a cumulative type, or of active energy (`calories_active`), with a real day and a known time
 * zone; null when it cannot be one.
 */
export const dailyTotalOf = (sample: HealthBridgeBatchSample): DailyTotal | null => {
  const energy = dailyEnergyOf(sample)
  if (energy) {
    const { date, kind, timezone, value } = energy
    return kind === 'active' ? { date, metric: 'calories_active', timezone, value } : null
  }
  const found = mappingOf(sample)
  const day = dayOf(sample)
  if (!found?.cumulative || !day) return null
  return { ...day, metric: found.metric, value: mappedValue(found, sample.value) }
}

export interface CatalogPoint {
  type_code: string
  metric: string
  /** The catalogue entry's stored unit, which `value` is in. */
  unit: string
  time: Date
  value: number
  daily_total: boolean
}

/**
 * A sample of a catalogue metric as a point in the entry's unit: of a type taken as daily totals only, a completed
 * day's total at the local midnight of its day; of any other type, a single sample at its start. Null for a sample of
 * another metric, a single sample of a daily-total type, a day or time zone that is not real, or a value below zero.
 */
export const catalogPointOf = (sample: HealthBridgeBatchSample): CatalogPoint | null => {
  const found = mappingOf(sample)
  if (!found?.catalog || !Number.isFinite(sample.value) || sample.value < 0) return null
  const point = {
    daily_total: found.catalog.daily_total,
    metric: found.metric,
    type_code: sample.type_code,
    unit: found.catalog.unit,
    value: mappedValue(found, sample.value),
  }
  if (!found.catalog.daily_total) {
    return isDailyTotal(sample) ? null : { ...point, time: new Date(sample.start_time) }
  }
  const day = isDailyTotal(sample) ? dayOf(sample) : null
  return day && { ...point, time: localMidnightToUtc(day.date, day.timezone) }
}

const HEALTHKIT_WORKOUT_NAMES: Readonly<Record<string, string>> = { hiit: 'HighIntensityIntervalTraining' }

/** `traditional_strength_training` → `HKWorkoutActivityTypeTraditionalStrengthTraining`. */
export const healthKitWorkoutName = (workoutType: string): string => {
  const name = Object.hasOwn(HEALTHKIT_WORKOUT_NAMES, workoutType)
    ? HEALTHKIT_WORKOUT_NAMES[workoutType]
    : workoutType
        .split('_')
        .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : ''))
        .join('')
  return `HKWorkoutActivityType${name}`
}

/** Health Connect's stage numbers, as the archive import stores them; time in bed is not sleep. */
const SLEEP_STAGE_NUMBERS: Readonly<Record<string, number | undefined>> = {
  awake: 1,
  core: 4,
  deep: 5,
  in_bed: undefined,
  rem: 6,
}

export const HEALTH_BRIDGE_SLEEP_SOURCE_NAME = 'Health Bridge'

export const sleepPeriodOf = (session: HealthBridgeBatchSleepSession): HealthSleepPeriod => ({
  end_ms: Date.parse(session.end_time),
  source_name: HEALTH_BRIDGE_SLEEP_SOURCE_NAME,
  stages: session.stage_intervals
    .flatMap((interval): SleepStage[] => {
      const stage = SLEEP_STAGE_NUMBERS[interval.stage]
      return stage === undefined
        ? []
        : [
            {
              endTime: new Date(interval.end_time).toISOString(),
              stage,
              startTime: new Date(interval.start_time).toISOString(),
            },
          ]
    })
    .toSorted((a, b) => a.startTime.localeCompare(b.startTime)),
  start_ms: Date.parse(session.start_time),
})

const PHONE_INSTALLATION_PREFIX = 'apple_health.phone.'

/** The installation id an `apple_health.phone.<installation id>` key names, or null for any other key. */
export const installationIdOf = (sourceKey: string): string | null => {
  if (!sourceKey.startsWith(PHONE_INSTALLATION_PREFIX)) return null
  const id = sourceKey.slice(PHONE_INSTALLATION_PREFIX.length)
  return UUID_RE.test(id) ? id : null
}

const ORDERED_RESET_PREFIX = 'v2:'
const RESET_EPOCH = /^v2:([1-9]\d{0,15})$/

/** Whether a sleep baseline reset cursor's value is of the ordered kind, `v2:<epoch>`; older apps sent an unordered name. */
export const isOrderedReset = (value: string): boolean => value.startsWith(ORDERED_RESET_PREFIX)

/** The epoch of `v2:<epoch>` (the app counts it up from Unix milliseconds), or null when it does not parse. */
export const parseResetEpoch = (value: string): number | null => {
  const match = RESET_EPOCH.exec(value)
  const epoch = match ? Number(match[1]) : Number.NaN
  return Number.isSafeInteger(epoch) ? epoch : null
}
