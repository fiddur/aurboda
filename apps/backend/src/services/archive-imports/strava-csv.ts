import { parseDelimited, stripBom } from '@aurboda/api-spec'

import { toStravaId } from '../../integrations/strava/ids.ts'
import { parseIsoTime } from '../activity-files/iso-time.ts'

/** One row of a Strava archive's `activities.csv`, in SI units. */
export interface StravaArchiveRow {
  activity_id: string
  name?: string
  type?: string
  /** `Activity Date` as written, kept to explain a date that cannot be read. */
  activity_date?: string
  start_time?: string
  elapsed_time?: number
  moving_time?: number
  distance?: number
  elevation_gain?: number
  average_heart_rate?: number
  max_heart_rate?: number
  average_cadence?: number
  average_watts?: number
  average_speed?: number
  max_speed?: number
  calories?: number
  relative_effort?: number
  commute?: boolean
  /** The item key of its activity file, e.g. `activities/123.fit.gz`. */
  file?: string
}

export interface StravaActivitiesCsv {
  rows: StravaArchiveRow[]
  warnings: string[]
}

/**
 * The key an activity file is known by: `activities/<file>`, lower-cased, wherever the archive put the folder.
 * The numbers in the file names are not activity ids; `activities.csv` joins them by its Filename column.
 */
export const stravaItemKey = (path: string): string => {
  const segments = path.split('/').filter((segment) => segment !== '')
  const key = segments.at(-2)?.toLowerCase() === 'activities' ? segments.slice(-2) : segments
  return key.join('/').toLowerCase()
}

export const stravaRowKey = (row: StravaArchiveRow): string => row.file ?? `row:${row.activity_id}`

const SPORT_ALIASES: Record<string, string> = {
  Canoe: 'Canoeing',
  HIIT: 'HighIntensityIntervalTraining',
  Kayak: 'Kayaking',
}

/** The API's `sport_type` for the display name the archive writes (`Virtual Ride` → `VirtualRide`). */
export const stravaSportType = (display: string): string => {
  const compact = display.replaceAll(/[^A-Za-z0-9]/g, '')
  return SPORT_ALIASES[compact] ?? (compact || 'Workout')
}

const parseNumber = (raw: string | undefined): number | undefined => {
  const value = raw?.trim()
  if (!value) return undefined
  const normalized = value.includes(',') && !value.includes('.') ? value.replace(',', '.') : value
  const parsed = Number(normalized)
  return Number.isFinite(parsed) ? parsed : undefined
}

const parseBoolean = (raw: string | undefined): boolean | undefined => {
  const value = raw?.trim().toLowerCase()
  if (!value) return undefined
  if (value === 'true') return true
  if (value === 'false') return false
  const number = parseNumber(value)
  return number === undefined ? undefined : number !== 0
}

const kilometresToMeters = (km: number | undefined): number | undefined =>
  km === undefined ? undefined : Math.round(km * 1_000_000) / 1000

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

const EN_US_DATE = /^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2}):(\d{2})\s*([AP]M)$/i

const parseEnUsDate = (raw: string): Date | undefined => {
  const match = EN_US_DATE.exec(raw)
  if (!match) return undefined
  const [, monthName, day, year, hour, minute, second, meridiem] = match
  const month = MONTHS.indexOf(monthName.toLowerCase())
  const hour12 = Number(hour)
  if (month < 0 || hour12 < 1 || hour12 > 12) return undefined
  const hour24 = (hour12 % 12) + (meridiem.toUpperCase() === 'PM' ? 12 : 0)
  const date = new Date(Date.UTC(Number(year), month, Number(day), hour24, Number(minute), Number(second)))
  return date.getUTCMonth() === month && date.getUTCDate() === Number(day) ? date : undefined
}

/** `Mar 4, 2019, 7:12:34 AM` (with or without the second comma) or ISO 8601, all read as UTC. */
export const parseStravaDate = (raw: string): Date | undefined => {
  const value = raw.trim()
  return parseEnUsDate(value) ?? parseIsoTime(value)
}

interface Columns {
  first: (name: string) => number | undefined
  last: (name: string) => number | undefined
  count: (name: string) => number
}

const columnsOf = (header: string[]): Columns => {
  const positions = new Map<string, number[]>()
  header.forEach((name, index) => {
    const key = name.trim()
    positions.set(key, [...(positions.get(key) ?? []), index])
  })
  return {
    count: (name) => positions.get(name)?.length ?? 0,
    first: (name) => positions.get(name)?.[0],
    last: (name) => positions.get(name)?.at(-1),
  }
}

const isBlank = (record: string[]): boolean => record.every((cell) => cell.trim() === '')

const definedOnly = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T

/**
 * Reads `activities.csv`. The recent layout repeats some column names: the first block is in display units,
 * the later occurrence in SI units, so the last one is read, and the first when the last is empty (its
 * Distance in kilometres). Throws when there is no `Activity ID` column.
 */
export const parseStravaActivitiesCsv = (text: string): StravaActivitiesCsv => {
  const [header = [], ...records] = parseDelimited(stripBom(text), ',')
  const columns = columnsOf(header)
  const idColumn = columns.first('Activity ID')
  if (idColumn === undefined) throw new Error('activities.csv has no Activity ID column')

  const warnings: string[] = []
  const distanceInKm = columns.count('Distance') === 1
  if (distanceInKm) warnings.push('activities.csv has one Distance column; read as kilometres')
  const fileColumn = columns.first('Filename')
  if (fileColumn === undefined) {
    warnings.push('activities.csv has no Filename column; every activity is imported from the list alone')
  }

  const cell = (record: string[], index: number | undefined): string | undefined =>
    index === undefined ? undefined : record[index]?.trim() || undefined
  const lastNumber = (record: string[], name: string) => parseNumber(cell(record, columns.last(name)))
  const firstNumber = (record: string[], name: string) => parseNumber(cell(record, columns.first(name)))
  const lastOrFirstNumber = (record: string[], name: string) =>
    lastNumber(record, name) ?? firstNumber(record, name)
  const meters = (record: string[]): number | undefined => {
    if (distanceInKm) return kilometresToMeters(lastNumber(record, 'Distance'))
    return lastNumber(record, 'Distance') ?? kilometresToMeters(firstNumber(record, 'Distance'))
  }

  const rows: StravaArchiveRow[] = []
  let dropped = 0
  for (const record of records) {
    if (isBlank(record)) continue
    const activityId = toStravaId(cell(record, idColumn))
    if (activityId === null) {
      dropped++
      continue
    }
    const date = cell(record, columns.first('Activity Date'))
    const file = cell(record, fileColumn)
    rows.push(
      definedOnly({
        activity_date: date,
        activity_id: activityId,
        average_cadence: lastNumber(record, 'Average Cadence'),
        average_heart_rate: lastNumber(record, 'Average Heart Rate'),
        average_speed: lastNumber(record, 'Average Speed'),
        average_watts: lastNumber(record, 'Average Watts'),
        calories: lastNumber(record, 'Calories'),
        commute:
          parseBoolean(cell(record, columns.last('Commute'))) ??
          parseBoolean(cell(record, columns.first('Commute'))),
        distance: meters(record),
        elapsed_time: lastOrFirstNumber(record, 'Elapsed Time'),
        elevation_gain: lastNumber(record, 'Elevation Gain'),
        file: file ? stravaItemKey(file) : undefined,
        max_heart_rate: lastOrFirstNumber(record, 'Max Heart Rate'),
        max_speed: lastNumber(record, 'Max Speed'),
        moving_time: lastNumber(record, 'Moving Time'),
        name: cell(record, columns.first('Activity Name')),
        relative_effort: lastOrFirstNumber(record, 'Relative Effort'),
        start_time: date ? parseStravaDate(date)?.toISOString() : undefined,
        type: cell(record, columns.first('Activity Type')),
      }),
    )
  }
  if (dropped > 0) {
    warnings.push(`${dropped} row(s) of activities.csv have no valid Activity ID and were left out`)
  }
  return { rows, warnings }
}
