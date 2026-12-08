/**
 * Reading a Garmin monitoring FIT file (the all-day recordings among an export's uploaded files) as time series
 * samples, and the days the Garmin sync already covers.
 */

import { Decoder, type Mesg, Profile, Stream } from '@garmin/fitsdk'

import { isPlainObject, pushCalendarDate } from '../../integrations/garmin/push-adapters.ts'
import { garminPushRecordType } from '../../integrations/garmin/push.ts'

/** Seconds from the Unix epoch to the FIT epoch, 1989-12-31T00:00:00Z. */
const FIT_EPOCH_SECONDS = 631_065_600

const MONITORING_FILE_TYPES = new Set(['monitoringA', 'monitoringB', 'monitoringDaily'])

export type MonitoringMetric = 'heart_rate' | 'stress_level' | 'respiratory_rate' | 'spo2'

export interface MonitoringSample {
  metric: MonitoringMetric
  time: Date
  value: number
}

export interface MonitoringFile {
  samples: MonitoringSample[]
}

export const MONITORING_UNITS: Record<MonitoringMetric, string> = {
  heart_rate: 'bpm',
  respiratory_rate: 'brpm',
  spo2: 'percent',
  stress_level: 'score',
}

export const MONITORING_LABELS: Record<MonitoringMetric, string> = {
  heart_rate: 'heart rate',
  respiratory_rate: 'respiration',
  spo2: 'SpO2',
  stress_level: 'stress',
}

/** In the order a message names them. */
export const MONITORING_METRICS: MonitoringMetric[] = [
  'heart_rate',
  'stress_level',
  'respiratory_rate',
  'spo2',
]

/**
 * A 16-bit timestamp on the FIT epoch, in seconds, against the last full one: the FIT rule, which also carries it
 * past a wrap of its 16 bits.
 */
export const expandTimestamp16 = (last: number, timestamp16: number): number =>
  last + ((timestamp16 - (last & 0xffff)) & 0xffff)

const fitTime = (seconds: number): Date => new Date((seconds + FIT_EPOCH_SECONDS) * 1000)

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

const valid = (value: unknown, ok: (n: number) => boolean): number | undefined => {
  const n = num(value)
  return n !== undefined && ok(n) ? n : undefined
}

type Message = Record<string, unknown>

interface SampleReader {
  metric: MonitoringMetric
  /** FIT-epoch seconds, given those of the message's own (expanded) timestamp. */
  time: (message: Message, seconds: number | undefined) => number | undefined
  value: (message: Message) => number | undefined
}

const SAMPLE_READERS = new Map<number, SampleReader>([
  [
    Profile.MesgNum.MONITORING,
    { metric: 'heart_rate', time: (_, seconds) => seconds, value: (m) => valid(m.heartRate, (v) => v > 0) },
  ],
  [
    Profile.MesgNum.STRESS_LEVEL,
    {
      metric: 'stress_level',
      time: (m) => num(m.stressLevelTime),
      value: (m) => valid(m.stressLevelValue, (v) => v >= 0),
    },
  ],
  [
    Profile.MesgNum.RESPIRATION_RATE,
    {
      metric: 'respiratory_rate',
      time: (m) => num(m.timestamp),
      value: (m) => valid(m.respirationRate, (v) => v > 0),
    },
  ],
  [
    Profile.MesgNum.SPO2_DATA,
    {
      metric: 'spo2',
      time: (m) => num(m.timestamp),
      value: (m) => valid(m.readingSpo2, (v) => v > 0 && v <= 100),
    },
  ],
])

/**
 * The samples of a monitoring FIT file: heart rate of its `monitoring` messages (a `timestamp16` one taken against
 * the last full timestamp before it), stress of its `stress_level` messages (negative is no data), and the
 * `respiration_rate` and `spo2_data` readings. Null when the bytes are not a readable FIT file or not a monitoring
 * file.
 */
export const readMonitoringFit = (bytes: Uint8Array): MonitoringFile | null => {
  const samples: MonitoringSample[] = []
  let last: number | undefined
  const onMessage = (mesgNum: number, mesg: Mesg) => {
    const message = mesg as Message
    const short = num(message.timestamp16)
    const seconds =
      num(message.timestamp) ??
      (short !== undefined && last !== undefined ? expandTimestamp16(last, short) : undefined)
    if (seconds !== undefined) last = seconds
    const reader = SAMPLE_READERS.get(mesgNum)
    if (!reader) return
    const time = reader.time(message, seconds)
    const value = reader.value(message)
    if (time === undefined || value === undefined) return
    samples.push({ metric: reader.metric, time: fitTime(time), value })
  }

  try {
    const decoder = new Decoder(Stream.fromBuffer(Buffer.from(bytes)))
    if (!decoder.isFIT() || !decoder.checkIntegrity()) return null
    const { errors, messages } = decoder.read({
      convertDateTimesToDates: false,
      includeUnknownData: false,
      mergeHeartRates: false,
      mesgListener: onMessage,
    })
    if (errors.length > 0) return null
    const fileType = messages.fileIdMesgs?.[0]?.type
    return typeof fileType === 'string' && MONITORING_FILE_TYPES.has(fileType) ? { samples } : null
  } catch {
    return null
  }
}

/** The calendar date (`YYYY-MM-DD`) of an instant in a time zone. */
export const localDate = (time: Date, timezone: string): string =>
  Temporal.Instant.fromEpochMilliseconds(time.getTime()).toZonedDateTimeISO(timezone).toPlainDate().toString()

/**
 * Where the Garmin sync keeps a day of a metric: the pull's raw record per calendar date (the login's and the
 * Personal API's), and the push summary type that carries its samples, under any of `push_samples`.
 */
interface MetricCoverage {
  pull_record_type: string
  pull_id_prefix: string
  push_record_type: string
  push_samples: string[]
}

export const MONITORING_COVERAGE: Record<MonitoringMetric, MetricCoverage> = {
  heart_rate: {
    pull_id_prefix: 'garmin-hr-',
    pull_record_type: 'garmin_heart_rate',
    push_record_type: garminPushRecordType('dailies'),
    push_samples: ['timeOffsetHeartRateSamples'],
  },
  respiratory_rate: {
    pull_id_prefix: 'garmin-resp-',
    pull_record_type: 'garmin_respiration',
    push_record_type: garminPushRecordType('allDayRespiration'),
    push_samples: ['timeOffsetEpochToBreaths', 'timeOffsetRespirationValues'],
  },
  spo2: {
    pull_id_prefix: 'garmin-spo2-',
    pull_record_type: 'garmin_spo2',
    push_record_type: garminPushRecordType('pulseox'),
    push_samples: ['timeOffsetSpo2Values'],
  },
  stress_level: {
    pull_id_prefix: 'garmin-stress-',
    pull_record_type: 'garmin_stress',
    push_record_type: garminPushRecordType('stressDetails'),
    push_samples: ['timeOffsetStressLevelValues'],
  },
}

/** The calendar date a stored push summary is of, when it carries samples of the metric; null otherwise. */
export const pushedSampleDate = (metric: MonitoringMetric, data: Record<string, unknown>): string | null => {
  const samples = MONITORING_COVERAGE[metric].push_samples.map((key) => data[key])
  const carries = samples.some((value) => isPlainObject(value) && Object.keys(value).length > 0)
  return carries ? (pushCalendarDate(data) ?? null) : null
}
