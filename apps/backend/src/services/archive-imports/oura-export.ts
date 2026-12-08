/**
 * Reading the Oura data export (the membership hub's data export): a file per category, JSON or CSV, whose records
 * are read as the Oura API v2 documents of that category. The layout has not been checked against a real export, so
 * several shapes are read: a JSON list, the API's page (`{ "data": [...] }`), one object of lists keyed by category,
 * and CSV (`,` or `;`) whose header names the API's fields, with nested fields as JSON in a cell. The category is told
 * by the file name, else by the fields of each record.
 */

import { archivePartBasePath, parseDelimited, stripBom } from '@aurboda/api-spec'

import type { OuraDataType } from '../../integrations/oura/process.ts'

import { ouraWebhookDataTypeMap, type OuraWebhookDataType } from '../../integrations/oura/webhook-api.ts'
import { describeJson } from './garmin-export.ts'

type JsonObject = Record<string, unknown>

/**
 * The categories the Oura sync stores, by their API v2 names; the raw records are stored under the same names, except
 * heart rate, which is stored as points only.
 */
export type OuraExportCategory = OuraWebhookDataType | 'heartrate'

/** The sync's data type each category is processed as. */
export const ouraCategoryDataTypes: Record<OuraExportCategory, OuraDataType> = {
  ...ouraWebhookDataTypeMap,
  heartrate: 'heartRate',
}

export const ouraCategoryLabels: Record<OuraExportCategory, string> = {
  daily_activity: 'daily activity',
  daily_cardiovascular_age: 'cardiovascular ages',
  daily_readiness: 'daily readiness scores',
  daily_resilience: 'daily resilience levels',
  daily_sleep: 'daily sleep scores',
  daily_spo2: 'daily SpO2',
  daily_stress: 'daily stress',
  enhanced_tag: 'tags',
  heartrate: 'heart rate',
  session: 'sessions',
  sleep: 'sleep periods',
  workout: 'workouts',
}

/** Names of a category, lower-cased without anything but letters and digits; a trailing `s` is also read. */
const CATEGORY_NAMES: Record<string, OuraExportCategory> = {
  activity: 'daily_activity',
  cardiovascularage: 'daily_cardiovascular_age',
  dailyactivity: 'daily_activity',
  dailycardiovascularage: 'daily_cardiovascular_age',
  dailyreadiness: 'daily_readiness',
  dailyresilience: 'daily_resilience',
  dailysleep: 'daily_sleep',
  dailyspo2: 'daily_spo2',
  dailystress: 'daily_stress',
  enhancedtag: 'enhanced_tag',
  heartrate: 'heartrate',
  readiness: 'daily_readiness',
  resilience: 'daily_resilience',
  session: 'session',
  sleep: 'sleep',
  sleepmodel: 'sleep',
  sleepperiod: 'sleep',
  tag: 'enhanced_tag',
  workout: 'workout',
}

const isObject = (value: unknown): value is JsonObject =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const fileNameOf = (path: string): string => archivePartBasePath(path).split('/').at(-1) ?? path

/** The category a file or key name says, e.g. `dailysleep.csv`, `daily_sleep`, `SleepModel.json`. */
export const ouraCategoryOfName = (name: string): OuraExportCategory | null => {
  const key = name
    .toLowerCase()
    .replace(/\.(?:json|csv)$/, '')
    .replaceAll(/[^a-z0-9]/g, '')
  return CATEGORY_NAMES[key] ?? (key.endsWith('s') ? (CATEGORY_NAMES[key.slice(0, -1)] ?? null) : null)
}

const has = (record: JsonObject, ...keys: string[]): boolean => keys.every((key) => key in record)
const hasAny = (record: JsonObject, ...keys: string[]): boolean => keys.some((key) => key in record)

/** The first rule a record matches tells its category; `contributors` is the record's, or empty. */
const RECORD_RULES: [(record: JsonObject, contributors: JsonObject) => boolean, OuraExportCategory][] = [
  [(r) => has(r, 'bedtime_start', 'bedtime_end'), 'sleep'],
  [(r) => has(r, 'vascular_age'), 'daily_cardiovascular_age'],
  [(r) => has(r, 'tag_type_code') || has(r, 'custom_name', 'start_time'), 'enhanced_tag'],
  [(r) => has(r, 'bpm'), 'heartrate'],
  [(r) => has(r, 'spo2_percentage'), 'daily_spo2'],
  [(r) => hasAny(r, 'stress_high', 'recovery_high'), 'daily_stress'],
  [(r) => has(r, 'start_datetime', 'end_datetime') && hasAny(r, 'activity', 'intensity'), 'workout'],
  [(r) => has(r, 'start_datetime', 'end_datetime'), 'session'],
  [(r, c) => has(r, 'level') && hasAny(c, 'sleep_recovery', 'daytime_recovery'), 'daily_resilience'],
  [
    (r, c) => has(r, 'temperature_deviation') || hasAny(c, 'hrv_balance', 'recovery_index'),
    'daily_readiness',
  ],
  [(_r, c) => hasAny(c, 'deep_sleep', 'rem_sleep', 'total_sleep'), 'daily_sleep'],
  [(r) => hasAny(r, 'steps', 'active_calories'), 'daily_activity'],
]

/** The category a record's fields say, for a file whose name does not. */
export const ouraCategoryOfRecord = (record: JsonObject): OuraExportCategory | null => {
  const contributors = isObject(record.contributors) ? record.contributors : {}
  return RECORD_RULES.find(([matches]) => matches(record, contributors))?.[1] ?? null
}

const NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:e[+-]?\d+)?$/i
/** Fields kept as text even when they look like a number: ids, names, and the digit strings of 5-minute phases. */
const TEXT_FIELDS = new Set(['comment', 'custom_name', 'id', 'label', 'mood', 'tag_type_code', 'type'])
const isTextField = (name: string): boolean => TEXT_FIELDS.has(name) || /_(?:5_min|30_sec)$/.test(name)

const cellValue = (name: string, raw: string, delimiter: ',' | ';'): unknown => {
  const text = raw.trim()
  if (text === '' || /^(?:null|none)$/i.test(text)) return undefined
  if (text.startsWith('{') || text.startsWith('[')) {
    try {
      return JSON.parse(text)
    } catch {
      return text
    }
  }
  if (isTextField(name)) return text
  if (/^(?:true|false)$/i.test(text)) return text.toLowerCase() === 'true'
  const decimal = delimiter === ';' ? text.replace(/^(-?\d+),(\d+)$/, '$1.$2') : text
  return NUMBER.test(decimal) ? Number(decimal) : text
}

const count = (text: string, char: string): number => text.split(char).length - 1

/**
 * The records of a CSV file whose header names their fields: `,` or `;` as the header line has more of, a cell
 * holding `{` or `[` read as JSON, numbers as numbers. An empty cell (or `null`, `None`) leaves its field out.
 */
export const readOuraCsv = (text: string): { header: string[]; records: JsonObject[] } => {
  const body = stripBom(text)
  const headerLine = body.split(/\r\n|\n|\r/, 1)[0] ?? ''
  const delimiter = count(headerLine, ';') > count(headerLine, ',') ? ';' : ','
  const [head = [], ...rows] = parseDelimited(body, delimiter)
  const header = head.map((name) => name.trim())
  const records = rows
    .filter((row) => row.some((cell) => cell.trim() !== ''))
    .map((row) =>
      Object.fromEntries(
        header.flatMap((name, i) => {
          const value = name === '' ? undefined : cellValue(name, row[i] ?? '', delimiter)
          return value === undefined ? [] : [[name, value]]
        }),
      ),
    )
  return { header, records }
}

export interface OuraExportSection {
  category: OuraExportCategory
  records: JsonObject[]
}

export interface OuraExportFile {
  sections: OuraExportSection[]
  /** Records whose category neither the name nor the fields tell. */
  unrecognised: number
  /** What the file holds, for a message when nothing in it is recognised. */
  description: string
}

interface Grouped {
  sections: Map<OuraExportCategory, JsonObject[]>
  unrecognised: number
}

const group = (into: Grouped, records: unknown[], category: OuraExportCategory | null): void => {
  if (category && !into.sections.has(category)) into.sections.set(category, [])
  for (const record of records) {
    const recordCategory = isObject(record) ? (category ?? ouraCategoryOfRecord(record)) : null
    if (!recordCategory || !isObject(record)) {
      into.unrecognised++
      continue
    }
    const section = into.sections.get(recordCategory)
    if (section) section.push(record)
    else into.sections.set(recordCategory, [record])
  }
}

/** A list, the API's page `{ data: [...] }`, an object of lists keyed by category, or one record. */
const groupJson = (into: Grouped, json: unknown, byName: OuraExportCategory | null): void => {
  if (Array.isArray(json)) return group(into, json, byName)
  if (!isObject(json)) return
  if (Array.isArray(json.data)) return group(into, json.data, byName)
  const lists = Object.entries(json).filter(([, value]) => Array.isArray(value))
  if (lists.length === 0) return group(into, [json], byName)
  for (const [key, list] of lists) group(into, list as unknown[], ouraCategoryOfName(key))
}

/** The records of a file of the export by category. A JSON file that cannot be parsed throws. */
export const readOuraExportFile = (path: string, bytes: Uint8Array): OuraExportFile => {
  const name = fileNameOf(path)
  const byName = ouraCategoryOfName(name)
  const text = new TextDecoder().decode(bytes)
  const grouped: Grouped = { sections: new Map(), unrecognised: 0 }
  let description: string
  if (/\.csv$/i.test(name)) {
    const csv = readOuraCsv(text)
    group(grouped, csv.records, byName)
    description = csv.header.length > 0 ? `columns ${csv.header.join(', ')}` : 'no header'
  } else {
    const json: unknown = JSON.parse(stripBom(text))
    groupJson(grouped, json, byName)
    description = describeJson(json)
  }
  return {
    description,
    sections: [...grouped.sections].map(([category, records]) => ({ category, records })),
    unrecognised: grouped.unrecognised,
  }
}

const TIME_FIELDS = [
  'timestamp',
  'bedtime_start',
  'bedtime_end',
  'start_datetime',
  'end_datetime',
  'start_time',
  'end_time',
]
const OFFSET = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/

/**
 * A timestamp as the processing reads it: one with an offset as written (made readable by `Date` when it is not), one
 * without in `timezone`. Undefined when it is not a time.
 */
export const ouraTime = (raw: string, timezone: string): string | undefined => {
  const text = raw.trim().replace(' ', 'T')
  try {
    if (OFFSET.test(text)) {
      return Number.isNaN(Date.parse(text)) ? Temporal.Instant.from(text).toString() : text
    }
    return Temporal.PlainDateTime.from(text).toZonedDateTime(timezone).toString({ timeZoneName: 'never' })
  } catch {
    return undefined
  }
}

const nonEmpty = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

const zoned = (record: JsonObject, timezone: string): JsonObject => {
  const out: JsonObject = { ...record }
  for (const field of TIME_FIELDS) {
    if (!(field in out)) continue
    const raw = out[field]
    const time = typeof raw === 'string' ? ouraTime(raw, timezone) : undefined
    if (time === undefined) delete out[field]
    else out[field] = time
  }
  if (out.day !== undefined && !(typeof out.day === 'string' && DATE.test(out.day))) delete out.day
  return out
}

/** The time a record is keyed on, and without which it is left out. */
const recordTime = (category: OuraExportCategory, record: JsonObject): string | undefined => {
  switch (category) {
    case 'sleep':
      return nonEmpty(record.bedtime_end) && nonEmpty(record.bedtime_start)
    case 'session':
    case 'workout':
      return nonEmpty(record.end_datetime) && nonEmpty(record.start_datetime)
    case 'enhanced_tag':
      return nonEmpty(record.start_time)
    default:
      return nonEmpty(record.timestamp) ?? nonEmpty(record.day)
  }
}

const SAMPLE_FIELDS = ['heart_rate', 'heart_rate_variability']

const isSamples = (value: unknown): boolean =>
  isObject(value) && finite(value.interval) && Array.isArray(value.items)

/** What the processing reads, and whether a value is of that kind; a value that is not is left out. */
const READ_FIELDS: [string, (value: unknown) => boolean][] = [
  ['score', finite],
  ['vascular_age', finite],
  ['level', (value) => typeof value === 'string'],
  ['contributors', isObject],
]

/** A null or text where the processing writes a number is left out, so it writes no point. */
const typed = (category: OuraExportCategory, record: JsonObject): JsonObject => {
  const out = { ...record }
  for (const [field, valid] of READ_FIELDS) {
    if (field in out && !valid(out[field])) delete out[field]
  }
  if (isObject(out.contributors)) {
    out.contributors = Object.fromEntries(
      Object.entries(out.contributors).filter(([, value]) => finite(value)),
    )
  }
  if (category === 'sleep' || category === 'session') {
    for (const field of SAMPLE_FIELDS) {
      if (field in out && !isSamples(out[field])) out[field] = null
    }
  }
  if ('sleep_phase_5_min' in out && typeof out.sleep_phase_5_min !== 'string') out.sleep_phase_5_min = null
  return out
}

/** The id the API gives a record, else one made of its category and time, so the same record is found again. */
const recordId = (category: OuraExportCategory, record: JsonObject, time: string): string => {
  if (nonEmpty(record.id)) return record.id as string
  if (finite(record.id)) return String(record.id)
  const what =
    category === 'enhanced_tag'
      ? `-${nonEmpty(record.tag_type_code) ?? nonEmpty(record.custom_name) ?? ''}`
      : ''
  return `${category}-${time}${what}`
}

export interface OuraDocuments {
  /** API v2 documents, each with an id. */
  documents: JsonObject[]
  /** Records without the time they are keyed on. */
  left_out: number
}

/**
 * The records as the API answers them, for the sync's processing: times without an offset read in `timezone`, an id
 * where the record has none, and values the processing would write as points left out unless they are numbers.
 */
export const ouraDocuments = (
  category: OuraExportCategory,
  records: JsonObject[],
  timezone: string,
): OuraDocuments => {
  const documents: JsonObject[] = []
  let leftOut = 0
  for (const record of records) {
    const withTimes = zoned(record, timezone)
    const time = recordTime(category, withTimes)
    if (time === undefined) {
      leftOut++
      continue
    }
    documents.push({ ...typed(category, withTimes), id: recordId(category, withTimes, time) })
  }
  return { documents, left_out: leftOut }
}
