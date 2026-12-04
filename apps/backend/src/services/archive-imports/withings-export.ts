/**
 * The CSV files of a Withings data export (Health Mate → Settings → Download your data). The layout is not verified
 * against a real export, so columns are found by their header names, in any order, with the unit the header names.
 */

import { detectDelimiter, type MetricType, parseDelimited, stripBom } from '@aurboda/api-spec'

import type { TimeSeriesPoint } from '../../db/index.ts'

import { parseIsoTime } from '../activity-files/iso-time.ts'
import { dayStartInTz } from '../day-keys.ts'

const SOURCE = 'withings'

export type WithingsMeasurementKind = 'weight' | 'blood_pressure' | 'temperature' | 'spo2' | 'heart_rate'
export type WithingsFileKind = WithingsMeasurementKind | 'sleep' | 'steps' | 'distance'

const FILE_KINDS: [RegExp, WithingsFileKind][] = [
  [/^weight\.csv$/i, 'weight'],
  [/^bp\.csv$/i, 'blood_pressure'],
  [/^(?:body_)?temperature\.csv$/i, 'temperature'],
  [/spo2.*\.csv$/i, 'spo2'],
  [/^sleep\.csv$/i, 'sleep'],
  [/^aggregates_steps\.csv$/i, 'steps'],
  [/^aggregates_distance\.csv$/i, 'distance'],
  [/^raw_.*_hr\.csv$/i, 'heart_rate'],
]

export const withingsFileKind = (path: string): WithingsFileKind | null => {
  const name = path.split('/').at(-1) ?? path
  return FILE_KINDS.find(([pattern]) => pattern.test(name))?.[1] ?? null
}

/** A CSV of the export: its header as written, and its rows that hold anything. */
export interface WithingsCsv {
  header: string[]
  rows: string[][]
}

/** Comma, semicolon or tab separated, quoted or not, with or without a byte order mark. */
export const readWithingsCsv = (text: string): WithingsCsv => {
  const clean = stripBom(text)
  const [header = [], ...rows] = parseDelimited(clean, detectDelimiter(clean))
  return {
    header: header.map((name) => name.trim()),
    rows: rows.filter((row) => row.some((cell) => cell.trim() !== '')),
  }
}

interface Column {
  index: number
  /** Lower-cased, without the unit. */
  name: string
  /** What the header has in parentheses, lower-cased; empty without. */
  unit: string
}

const columnOf = (header: string, index: number): Column => {
  const text = header.toLowerCase().replaceAll(/\s+/g, ' ').trim()
  const match = /^(.*?)\s*\(([^)]*)\)$/.exec(text)
  return match ? { index, name: match[1].trim(), unit: match[2].trim() } : { index, name: text, unit: '' }
}

const columnsOf = (csv: WithingsCsv): Column[] => csv.header.map(columnOf)

const named = (columns: Column[], names: string[]): Column | undefined =>
  columns.find((column) => names.includes(column.name))

const cellOf = (row: string[], column: Column | undefined): string =>
  column ? (row[column.index] ?? '').trim() : ''

const DECIMAL_COMMA = /^[+-]?\d+,\d+$/

/** A number as the export writes it; a decimal comma (in a semicolon-separated file) is read too. */
export const withingsNumber = (raw: string): number | undefined => {
  const value = raw.trim()
  if (value === '') return undefined
  const parsed = Number(DECIMAL_COMMA.test(value) ? value.replace(',', '.') : value)
  return Number.isFinite(parsed) ? parsed : undefined
}

const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i
const EPOCH_SECONDS = /^\d{9,10}$/

/**
 * A time as the export writes it: with an offset (or `Z`) that instant, as epoch seconds that instant, and without an
 * offset (`2023-01-05 07:45:12`) the wall time in `timezone`.
 */
export const withingsTime = (raw: string, timezone: string): Date | undefined => {
  const value = raw.trim()
  if (EPOCH_SECONDS.test(value)) return new Date(Number(value) * 1000)
  const match = DATE_TIME.exec(value)
  if (!match) return undefined
  const [, year, month, day, hour, minute, second = '0', zone] = match
  if (zone) return parseIsoTime(value)
  try {
    const local = Temporal.PlainDateTime.from(
      {
        day: Number(day),
        hour: Number(hour),
        minute: Number(minute),
        month: Number(month),
        second: Number(second),
        year: Number(year),
      },
      { overflow: 'reject' },
    )
    return new Date(local.toZonedDateTime(timezone).epochMilliseconds)
  } catch {
    return undefined
  }
}

const DATE = /^(\d{4}-\d{2}-\d{2})(?:[T ].*)?$/

/** The calendar date `YYYY-MM-DD` a cell starts with. */
export const withingsDate = (raw: string): string | undefined => {
  const match = DATE.exec(raw.trim())
  if (!match) return undefined
  try {
    return Temporal.PlainDate.from(match[1], { overflow: 'reject' }).toString()
  } catch {
    return undefined
  }
}

type Convert = (value: number) => number
type Units = Partial<Record<string, Convert>>

const round = (value: number, decimals: number): number => {
  const factor = 10 ** decimals
  return Math.round(value * factor) / factor
}

const same: Convert = (value) => value
const times =
  (factor: number, decimals = 3): Convert =>
  (value) =>
    round(value * factor, decimals)

const POUND = 0.45359237

const KILOGRAMS: Units = { '': same, g: times(0.001), kg: same, lb: times(POUND), lbs: times(POUND) }
const PERCENT: Units = { '': same, '%': same }
const BEATS: Units = { '': same, bpm: same }
const MMHG: Units = { '': same, mmhg: same }
const fahrenheit: Convert = (value) => round(((value - 32) * 5) / 9, 2)
const CELSIUS: Units = {
  '': same,
  '°c': same,
  '°f': fahrenheit,
  c: same,
  celsius: same,
  f: fahrenheit,
  fahrenheit,
}
const SECONDS: Units = { '': same, min: times(60, 0), minutes: times(60, 0), s: same, sec: same }
const COUNT: Units = { '': same }
const METRES: Units = { '': same, km: times(1000), m: same, mi: times(1609.344) }

const unitOf = (units: Units, unit: string): Convert | undefined =>
  Object.hasOwn(units, unit) ? units[unit] : undefined

interface Reading {
  column: Column
  convert: Convert
}

interface Readings {
  columns: Column[]
  /** Headers of columns this import reads whose unit it does not know. */
  unread: string[]
  /** The column of the first of `names` there is; one of a unit not in `units` is noted as unread instead. */
  find: (names: string[], units: Units) => Reading | undefined
}

const readingsOf = (csv: WithingsCsv): Readings => {
  const columns = columnsOf(csv)
  const unread: string[] = []
  return {
    columns,
    find: (names, units) => {
      const column = named(columns, names)
      if (!column) return undefined
      const convert = unitOf(units, column.unit)
      if (convert) return { column, convert }
      unread.push(csv.header[column.index])
      return undefined
    },
    unread,
  }
}

const valueOf = (row: string[], reading: Reading | undefined): number | undefined => {
  if (!reading) return undefined
  const value = withingsNumber(cellOf(row, reading.column))
  return value === undefined ? undefined : reading.convert(value)
}

const positive = (value: number | undefined): number | undefined =>
  value !== undefined && value > 0 ? value : undefined

const point = (metric: MetricType, time: Date, value: number): TimeSeriesPoint => ({
  metric,
  source: SOURCE,
  time,
  value,
})

/** The points of a file of measurements, and what of it could not be read. */
export interface WithingsMeasurements {
  points: TimeSeriesPoint[]
  /** Rows left out because their time, or in a raw series their lists, could not be read. */
  unreadable: number
  /** Headers of measurement columns of a unit this import does not know. */
  unread: string[]
}

const TIME_NAMES = ['date', 'datetime', 'time', 'timestamp']

/** `weight.csv`: weight, body fat (a percentage, or the fat mass over the weight), bone mass and body water. */
export const parseWithingsWeights = (csv: WithingsCsv, timezone: string): WithingsMeasurements | null => {
  const readings = readingsOf(csv)
  const time = named(readings.columns, TIME_NAMES)
  const weight = readings.find(['weight'], KILOGRAMS)
  const fatMass = readings.find(['fat mass'], KILOGRAMS)
  const fatRatio = readings.find(['fat ratio', 'fat', 'body fat'], PERCENT)
  const bone = readings.find(['bone mass'], KILOGRAMS)
  const water = readings.find(['hydration', 'water', 'body water'], KILOGRAMS)
  const read = [weight, fatMass, fatRatio, bone, water].some(Boolean)
  if (!time || (!read && readings.unread.length === 0)) return null

  let unreadable = 0
  const points = csv.rows.flatMap((row): TimeSeriesPoint[] => {
    const at = withingsTime(cellOf(row, time), timezone)
    if (!at) {
      unreadable++
      return []
    }
    const kg = positive(valueOf(row, weight))
    const fatKg = positive(valueOf(row, fatMass))
    const fat =
      positive(valueOf(row, fatRatio)) ??
      (kg !== undefined && fatKg !== undefined ? round((fatKg / kg) * 100, 2) : undefined)
    const values: [MetricType, number | undefined][] = [
      ['weight', kg],
      ['body_fat', fat !== undefined && fat < 100 ? fat : undefined],
      ['bone_mass', positive(valueOf(row, bone))],
      ['body_water_mass', positive(valueOf(row, water))],
    ]
    return values.flatMap(([metric, value]) => (value === undefined ? [] : [point(metric, at, value)]))
  })
  return { points, unread: readings.unread, unreadable }
}

interface Measure {
  metric: MetricType
  names: string[]
  units: Units
  /** The largest plausible value, if there is one. */
  max?: number
}

const TABLE_MEASURES: Record<Exclude<WithingsMeasurementKind, 'weight'>, Measure[]> = {
  blood_pressure: [
    { metric: 'blood_pressure_systolic', names: ['systolic'], units: MMHG },
    { metric: 'blood_pressure_diastolic', names: ['diastolic'], units: MMHG },
    { metric: 'heart_rate', names: ['heart rate', 'pulse'], units: BEATS },
  ],
  heart_rate: [{ metric: 'heart_rate', names: ['heart rate', 'value'], units: BEATS }],
  spo2: [{ max: 100, metric: 'spo2', names: ['spo2', 'oxygen saturation', 'value'], units: PERCENT }],
  temperature: [
    { metric: 'body_temperature', names: ['temperature', 'body temperature', 'value'], units: CELSIUS },
  ],
}

const ANNOTATIONS = ['comments', 'comment', 'note', 'notes']

/**
 * A time column and a column per measure. A file of one measure whose value column has another name is read when it
 * has just that one column besides the time (and comments): `Date` and one value.
 */
const parseTable = (csv: WithingsCsv, timezone: string, measures: Measure[]): WithingsMeasurements | null => {
  const readings = readingsOf(csv)
  const time = named(readings.columns, TIME_NAMES)
  if (!time) return null
  const others = readings.columns.filter(
    (column) => column !== time && !ANNOTATIONS.includes(column.name) && column.name !== '',
  )
  const found = measures.map((measure) => {
    const lone = measures.length === 1 && others.length === 1 ? others[0] : undefined
    const names = lone && !measure.names.includes(lone.name) ? [lone.name] : measure.names
    return { measure, reading: readings.find(names, measure.units) }
  })
  if (found.every(({ reading }) => !reading) && readings.unread.length === 0) return null

  let unreadable = 0
  const points = csv.rows.flatMap((row): TimeSeriesPoint[] => {
    const at = withingsTime(cellOf(row, time), timezone)
    if (!at) {
      unreadable++
      return []
    }
    return found.flatMap(({ measure, reading }) => {
      const value = positive(valueOf(row, reading))
      return value === undefined || value > (measure.max ?? Infinity)
        ? []
        : [point(measure.metric, at, value)]
    })
  })
  return { points, unread: readings.unread, unreadable }
}

const listOf = (raw: string): number[] | undefined => {
  const inner = raw.trim().replace(/^\[/, '').replace(/\]$/, '').trim()
  if (inner === '') return []
  const values = inner.split(',').map((part) => withingsNumber(part))
  return values.every((value) => value !== undefined) ? (values as number[]) : undefined
}

/**
 * A raw series (`start`, `duration`, `value`): each row a start, a list of durations in seconds and a list of values,
 * value _i_ at the start plus the durations before it (one duration for all when the list has one).
 */
const parseRawSeries = (csv: WithingsCsv, timezone: string, measure: Measure): WithingsMeasurements => {
  const columns = columnsOf(csv)
  const start = named(columns, ['start'])
  const duration = named(columns, ['duration'])
  const value = named(columns, ['value'])
  let unreadable = 0
  const points = csv.rows.flatMap((row): TimeSeriesPoint[] => {
    const at = withingsTime(cellOf(row, start), timezone)
    const values = listOf(cellOf(row, value))
    const durations = listOf(cellOf(row, duration)) ?? []
    if (!at || !values || (values.length > 1 && durations.length === 0)) {
      unreadable++
      return []
    }
    let offset = 0
    return values.flatMap((v, i) => {
      const time = new Date(at.getTime() + offset * 1000)
      offset += durations[i] ?? durations.at(-1) ?? 0
      return v > 0 && v <= (measure.max ?? Infinity) ? [point(measure.metric, time, v)] : []
    })
  })
  return { points, unread: [], unreadable }
}

const isRawSeries = (csv: WithingsCsv): boolean => {
  const columns = columnsOf(csv)
  return named(columns, ['start']) !== undefined && named(columns, ['value']) !== undefined
}

/** A file of measurements of its kind; null when its header has no time or no column this import reads. */
export const parseWithingsMeasurements = (
  kind: WithingsMeasurementKind,
  csv: WithingsCsv,
  timezone: string,
): WithingsMeasurements | null => {
  if (kind === 'weight') return parseWithingsWeights(csv, timezone)
  const measures = TABLE_MEASURES[kind]
  if (measures.length === 1 && isRawSeries(csv)) return parseRawSeries(csv, timezone, measures[0])
  return parseTable(csv, timezone, measures)
}

/** A night of `sleep.csv`, with what the activity's `data` holds of it. */
export interface WithingsNight {
  start: Date
  end: Date
  data: Record<string, number>
}

export interface WithingsSleep {
  nights: WithingsNight[]
  /** Rows without a readable start and end, or ending before they start. */
  left_out: number
  unread: string[]
}

interface SleepField {
  key: string
  names: string[]
  units: Units
  /** Leaves out 0, which a heart rate is not. */
  positive?: boolean
}

const SLEEP_FIELDS: SleepField[] = [
  { key: 'light_sleep_seconds', names: ['light'], units: SECONDS },
  { key: 'deep_sleep_seconds', names: ['deep'], units: SECONDS },
  { key: 'rem_sleep_seconds', names: ['rem'], units: SECONDS },
  { key: 'awake_seconds', names: ['awake'], units: SECONDS },
  { key: 'wake_up_count', names: ['wake up', 'wake ups', 'wakeup', 'wakeups', 'wake-ups'], units: COUNT },
  { key: 'sleep_latency_seconds', names: ['duration to sleep'], units: SECONDS },
  { key: 'wake_up_latency_seconds', names: ['duration to wake up'], units: SECONDS },
  { key: 'snoring_seconds', names: ['snoring'], units: SECONDS },
  { key: 'snoring_episodes', names: ['snoring episodes'], units: COUNT },
  { key: 'average_hr', names: ['average heart rate'], positive: true, units: BEATS },
]

/** `Heart rate (min)`: the parentheses hold which, not a unit. */
const heartRateColumn = (columns: Column[], which: 'min' | 'max'): Reading | undefined => {
  const column = columns.find(
    (c) =>
      (c.name === 'heart rate' && c.unit === which) ||
      ([`${which} heart rate`, `${which}imum heart rate`].includes(c.name) && unitOf(BEATS, c.unit)),
  )
  return column ? { column, convert: same } : undefined
}

const STAGE_KEYS = ['light_sleep_seconds', 'deep_sleep_seconds', 'rem_sleep_seconds']

/**
 * `sleep.csv`: per night its `from` and `to`, the seconds in each stage, wake-ups, the time to fall asleep and to get
 * up, snoring, and the average, lowest and highest heart rate. `total_sleep_duration` is light, deep and REM sleep
 * together, as the sleep readers take it.
 */
export const parseWithingsSleep = (csv: WithingsCsv, timezone: string): WithingsSleep | null => {
  const readings = readingsOf(csv)
  const from = named(readings.columns, ['from', 'start'])
  const to = named(readings.columns, ['to', 'end'])
  if (!from || !to) return null
  const fields = SLEEP_FIELDS.map((field) => ({ field, reading: readings.find(field.names, field.units) }))
  const heartRates = [
    { key: 'min_hr', reading: heartRateColumn(readings.columns, 'min') },
    { key: 'max_hr', reading: heartRateColumn(readings.columns, 'max') },
  ]

  let leftOut = 0
  const nights = csv.rows.flatMap((row): WithingsNight[] => {
    const start = withingsTime(cellOf(row, from), timezone)
    const end = withingsTime(cellOf(row, to), timezone)
    if (!start || !end || end <= start) {
      leftOut++
      return []
    }
    const data: Record<string, number> = {}
    for (const { field, reading } of fields) {
      const value = valueOf(row, reading)
      if (value !== undefined && (field.positive ? value > 0 : value >= 0)) data[field.key] = value
    }
    for (const { key, reading } of heartRates) {
      const value = positive(valueOf(row, reading))
      if (value !== undefined) data[key] = value
    }
    const stages = STAGE_KEYS.flatMap((key) => (data[key] === undefined ? [] : [data[key]]))
    const asleep = stages.reduce((sum, seconds) => sum + seconds, 0)
    if (asleep > 0) data.total_sleep_duration = asleep
    return [{ data, end, start }]
  })
  return { left_out: leftOut, nights, unread: readings.unread }
}

/** `aggregates_steps.csv` or `aggregates_distance.csv`: one total per calendar day. */
export interface WithingsDailyTotals {
  /** Each day's total at local midnight of its date in the timezone. */
  points: TimeSeriesPoint[]
  days: string[]
  /** Rows without a readable date. */
  undated: number
  unread: string[]
}

/** `date` and `value` (steps, or metres of distance); a day of 0 is no data. */
export const parseWithingsDailyTotals = (
  csv: WithingsCsv,
  metric: 'steps' | 'distance',
  timezone: string,
): WithingsDailyTotals | null => {
  const readings = readingsOf(csv)
  const date = named(readings.columns, ['date', 'day'])
  const total = readings.find(['value', metric], metric === 'steps' ? COUNT : METRES)
  if (!date || (!total && readings.unread.length === 0)) return null

  let undated = 0
  const days = new Map<string, TimeSeriesPoint>()
  for (const row of csv.rows) {
    const day = withingsDate(cellOf(row, date))
    if (!day) {
      undated++
      continue
    }
    const value = positive(valueOf(row, total))
    if (value !== undefined) days.set(day, point(metric, dayStartInTz(day, timezone), value))
  }
  return { days: [...days.keys()], points: [...days.values()], undated, unread: readings.unread }
}
