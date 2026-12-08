import type { RawRecord } from '../../db/types.ts'
import type { GarminDataType, GarminProcessDeps } from './process.ts'

/** Parse a Garmin calendar date (YYYY-MM-DD) to a Date at noon UTC (avoids timezone issues). */
export const dateAt = (calendarDate: string, hour = 12): Date => {
  const [y, m, d] = calendarDate.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, hour, 0, 0))
}

export const makeRaw = (
  recordType: string,
  externalId: string,
  recordedAt: Date,
  data: unknown,
): RawRecord => ({
  data: data as Record<string, unknown>,
  external_id: externalId,
  record_type: recordType,
  recorded_at: recordedAt,
  source: 'garmin',
})

export const isBlankAnswer = (value: unknown): boolean =>
  value == null || (typeof value === 'string' && value.trim() === '')

const isBlank = (value: unknown): boolean =>
  isBlankAnswer(value) || (Array.isArray(value) && value.length === 0)

/** No data for the day: nothing, a blank answer, an empty list, or an object of nulls and empty lists. */
export const isEmptyPayload = (data: unknown): boolean =>
  isBlank(data) || (typeof data === 'object' && !Array.isArray(data) && Object.values(data!).every(isBlank))

/** JSONB takes an object; node-postgres would send a bare array as a Postgres array literal. */
export const rawData = (data: unknown): object =>
  Array.isArray(data) ? { entries: data } : data !== null && typeof data === 'object' ? data : { value: data }

const payloadKeys = (data: unknown): string[] =>
  data !== null && typeof data === 'object' ? Object.keys(Array.isArray(data) ? (data[0] ?? {}) : data) : []

export const warnUnplaced = (
  user: string,
  dataType: GarminDataType,
  data: unknown,
  date: string | undefined,
  deps: GarminProcessDeps,
) =>
  deps.auditWarn(user, 'sync', `⚠️ Garmin ${dataType} payload not recognised`, {
    data_type: dataType,
    date,
    is_array: Array.isArray(data),
    keys: payloadKeys(data),
  })

/** Keeps a payload the processor cannot read under the requested date, so its real shape can be looked up. */
export const recordUnplaced = async (
  user: string,
  dataType: GarminDataType,
  recordType: string,
  idPrefix: string,
  data: unknown,
  requestedDate: string | undefined,
  deps: GarminProcessDeps,
): Promise<number> => {
  if (isEmptyPayload(data)) return 0
  if (requestedDate) {
    await deps.insertRawRecord(
      user,
      makeRaw(recordType, `${idPrefix}-${requestedDate}`, dateAt(requestedDate), rawData(data)),
    )
  }
  warnUnplaced(user, dataType, data, requestedDate, deps)
  return 0
}
