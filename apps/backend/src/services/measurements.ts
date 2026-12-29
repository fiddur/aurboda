import {
  getMetricUnit,
  isSyncedDayCount,
  type MeasurementsPage,
  type MeasurementsQuery,
  MEASUREMENTS_DEFAULT_LIMIT,
  measurementOwnerOf,
  metricDerivedFrom,
  type UpdateMeasurementBody,
} from '@aurboda/api-spec'

import {
  deleteTimeSeriesPoint,
  getMeasurementsPage,
  getMetricEnds,
  getMetricSources,
  insertMeasurement,
  insertTimeSeries,
  lockMeasurement,
  type MeasurementCursor,
  reanchorNotes,
  sourceFilterFor,
  withUserTransaction,
} from '../db/index.ts'
import { getCustomMetrics } from './custom-metrics.ts'
import { measurementId, toMeasurement } from './metric-list.ts'
import { computedMetricWriteError, validateCustomMetricRange } from './metric-resolution.ts'
import { enqueueMetricOutboundSync, releaseDeletedMeasurement } from './mutations.ts'

export type MeasurementErrorCode = 'invalid' | 'not_found' | 'conflict'

export type MeasurementResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; error_code: MeasurementErrorCode }

const refuse = (error: string, error_code: MeasurementErrorCode = 'invalid') =>
  ({ error, error_code, ok: false }) as const

export const INVALID_MEASUREMENT_CURSOR = 'Invalid cursor: pass the next_cursor of the previous page'
export const MEASUREMENT_NOT_FOUND = 'Measurement not found'
export const MEASUREMENT_TIME_TAKEN = 'There is already a value of yours at that time.'

/** The source of the values the user gives by hand. */
const OWN_SOURCE = 'aurboda' as const

/** At most 17 digits of microseconds: more could be a time PostgreSQL does not have. */
const CURSOR_RE = /^(-?\d{1,17})\|(.+)$/s

export const encodeMeasurementCursor = ({ source, time_us }: MeasurementCursor): string =>
  Buffer.from(`${time_us}|${source}`, 'utf8').toString('base64url')

export const decodeMeasurementCursor = (raw: string): MeasurementCursor | null => {
  if (!/^[A-Za-z0-9_-]+$/.test(raw)) return null
  const match = CURSOR_RE.exec(Buffer.from(raw, 'base64url').toString('utf8'))
  if (!match || match[2]!.includes('\0')) return null
  return { source: match[2]!, time_us: match[1]! }
}

const derivedMetricError = (metric: string): string | undefined => {
  const from = metricDerivedFrom(metric)
  return from
    ? `"${metric}" is worked out from "${from}" when it is read, so it has no measurements of its own.`
    : undefined
}

const unitOf = async (user: string, metric: string, sources: string[] | null): Promise<string> =>
  getMetricUnit(metric, await getCustomMetrics(user)) ??
  (await getMetricEnds(user, [{ metric, sources }])).get(metric)?.unit ??
  ''

/** A page of the metric's measurements from the sources it is read from, newest first. */
export const listMeasurements = async (
  user: string,
  metric: string,
  { cursor, limit = MEASUREMENTS_DEFAULT_LIMIT, source, until }: MeasurementsQuery,
): Promise<MeasurementResult<MeasurementsPage>> => {
  const derivedError = derivedMetricError(metric)
  if (derivedError) return refuse(derivedError)
  const after = cursor === undefined ? undefined : decodeMeasurementCursor(cursor)
  if (after === null) return refuse(INVALID_MEASUREMENT_CURSOR)

  const readFrom = await sourceFilterFor(user, metric)
  const isRead = (candidate: string): boolean => readFrom === null || readFrom.includes(candidate)
  const [rows, sources, unit] = await Promise.all([
    getMeasurementsPage(user, metric, {
      cursor: after,
      limit: limit + 1,
      sources: source === undefined ? readFrom : [source].filter(isRead),
      until: until === undefined ? undefined : new Date(until),
    }),
    getMetricSources(user, metric),
    unitOf(user, metric, readFrom),
  ])
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    ok: true,
    value: {
      measurements: page.map((row) => toMeasurement(metric, row)),
      metric,
      next_cursor: rows.length > limit && last ? encodeMeasurementCursor(last) : null,
      sources: sources.filter(isRead),
      unit,
    },
  }
}

export interface UpdatedMeasurement {
  id: string
  metric: string
  source: string
  time: string
  unit: string
  value: number
}

const updateRefusal = (
  metric: string,
  source: string,
  readFrom: string[] | null,
  { new_time, new_value }: UpdateMeasurementBody,
): string | undefined => {
  const ownError = computedMetricWriteError(metric) ?? derivedMetricError(metric)
  if (ownError) return ownError
  const owner = measurementOwnerOf(source)
  if (owner) return `This value belongs to ${owner.label}: change it there.`
  if (new_time === undefined && new_value === undefined) return 'Give new_time, new_value or both'
  if (readFrom && !readFrom.includes(OWN_SOURCE)) {
    return `"${metric}" is read from ${readFrom.join(', ')} only, so a value of yours would not be shown.`
  }
  if (readFrom && !readFrom.includes(source)) return `"${metric}" is not read from ${source}.`
  if (isSyncedDayCount(metric, source)) {
    return `"${metric}" is counted per day, so a synced value cannot be changed. It can be deleted.`
  }
  return undefined
}

/**
 * Changes one measurement in one transaction. The edited value becomes the user's own: a synced one is
 * soft-deleted, so a later sync of the same point does not bring it back, and its notes move to the new one.
 */
export const updateMeasurement = async (
  user: string,
  metric: string,
  { source, time }: { source: string; time: Date },
  changes: UpdateMeasurementBody,
): Promise<MeasurementResult<UpdatedMeasurement>> => {
  const refusal = updateRefusal(metric, source, await sourceFilterFor(user, metric), changes)
  if (refusal) return refuse(refusal)
  const customMetrics = await getCustomMetrics(user)
  const newTime = changes.new_time === undefined ? time : new Date(changes.new_time)
  const oldId = measurementId(metric, time, source)
  const newId = measurementId(metric, newTime, OWN_SOURCE)
  const moved = newId !== oldId

  const result = await withUserTransaction(
    user,
    async (tx): Promise<MeasurementResult<{ unit: string; value: number }>> => {
      const stored = await lockMeasurement(tx, metric, time, source)
      if (!stored) return refuse(MEASUREMENT_NOT_FOUND, 'not_found')
      const value = changes.new_value ?? stored.value
      const rangeError =
        changes.new_value === undefined ? null : validateCustomMetricRange(customMetrics, metric, value)
      if (rangeError) return refuse(rangeError)
      const own = { metric, source: OWN_SOURCE, time: newTime, unit: stored.unit, value }
      if (moved) {
        if (!(await insertMeasurement(tx, own))) return refuse(MEASUREMENT_TIME_TAKEN, 'conflict')
        await deleteTimeSeriesPoint(tx, metric, time, source)
        await reanchorNotes(tx, 'metric', [oldId], newId)
      } else {
        await insertTimeSeries(tx, [own])
      }
      return { ok: true, value: { unit: stored.unit, value } }
    },
  )
  if (!result.ok) return result

  const point = { metric, time: newTime.toISOString(), ...result.value }
  if (moved) await releaseDeletedMeasurement(user, { metric, source, time })
  await enqueueMetricOutboundSync(user, point)
  return { ok: true, value: { ...point, id: newId, source: OWN_SOURCE } }
}
