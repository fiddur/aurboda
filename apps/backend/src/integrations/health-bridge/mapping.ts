import type { HealthBridgeBatchSample, HealthBridgeBatchSleepSession, MetricType } from '@aurboda/api-spec'

import { isKnownTimezone, UUID_RE } from '@aurboda/api-spec'

import type { HealthSleepPeriod } from '../../services/archive-imports/apple-health-export.ts'
import type { SleepStage } from '../garmin/sleep-stages.ts'

export interface HealthBridgeMetricMapping {
  metric: MetricType
  /** The unit the app sends the type in; a sample in any other is not mapped. */
  unit: string
  /** Multiplies the app's value into the metric's stored unit. */
  factor: number
  /** Summed per day: spread over its minutes, or written as the day's total. */
  cumulative: boolean
  /** A point-in-time measurement, kept as a raw record as well; streams are not. */
  keep_raw: boolean
}

const mapping = (
  metric: MetricType,
  unit: string,
  { cumulative = false, factor = 1, keep_raw = false } = {},
): HealthBridgeMetricMapping => ({ cumulative, factor, keep_raw, metric, unit })

const MG_DL_PER_MMOL_L = 18.016

/** By the app's `type_code`. */
export const healthBridgeMetricMappings: Readonly<Record<string, HealthBridgeMetricMapping>> = {
  blood_glucose: mapping('blood_glucose', 'mg/dL', { factor: 1 / MG_DL_PER_MMOL_L }),
  blood_pressure_diastolic: mapping('blood_pressure_diastolic', 'mmHg', { keep_raw: true }),
  blood_pressure_systolic: mapping('blood_pressure_systolic', 'mmHg', { keep_raw: true }),
  body_fat_percentage: mapping('body_fat', '%', { keep_raw: true }),
  body_mass: mapping('weight', 'kg', { keep_raw: true }),
  body_temperature: mapping('body_temperature', '°C', { keep_raw: true }),
  distance_walking_running: mapping('distance', 'm', { cumulative: true }),
  flights_climbed: mapping('floors_climbed', 'count', { cumulative: true }),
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
  steps: mapping('steps', 'count', { cumulative: true }),
  vo2_max: mapping('vo2_max', 'mL/kg/min', { keep_raw: true }),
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

/** A daily total of a cumulative type, with a real day and a known time zone; null when it cannot be one. */
export const dailyTotalOf = (sample: HealthBridgeBatchSample): DailyTotal | null => {
  const found = mappingOf(sample)
  const { calendar_day: date, time_zone_identifier: timezone } = sample.metadata
  if (!found?.cumulative || !isCalendarDay(date) || !timezone || !isKnownTimezone(timezone)) return null
  if (!Number.isFinite(sample.value) || sample.value < 0) return null
  return { date, metric: found.metric, timezone, value: mappedValue(found, sample.value) }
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
