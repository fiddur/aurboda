import {
  aurbodaOnlyMetrics,
  isComputedMetric,
  isSyncedDayCount,
  isValidMetric,
  type MeasurementOwner,
  measurementOwnerOf,
  metricDerivedFrom,
  type UpdateMeasurementBody,
} from '@aurboda/api-spec'

import { formatDateTimeLocal } from './format-utils'

export interface MetricEntity {
  time: string
  metric: string
  source: string | undefined
}

/** Parse a metric entity ID (format: "iso_time|metric_name|source" or "iso_time|metric_name"). */
export const parseMetricEntityId = (entityId: string): MetricEntity | null => {
  const parts = entityId.split('|')
  if (parts.length < 2 || parts.length > 3) return null
  const [time, metric, source] = parts
  if (!time || !metric) return null
  if (isNaN(new Date(time).getTime())) return null
  return { metric, source, time }
}

/** The point the entity names among those around its time, never another one in its place. */
export const pointOfEntity = <T extends { source: string; time: Date }>(
  points: readonly T[],
  { source, time }: MetricEntity,
): T | null =>
  points.find(
    (point) =>
      point.time.getTime() === new Date(time).getTime() && (source === undefined || point.source === source),
  ) ?? null

export type MetricEditing = 'editable' | 'only_deletable' | 'calculated' | MeasurementOwner

export const metricEditing = (metric: string, source: string): MetricEditing =>
  isComputedMetric(metric) || metricDerivedFrom(metric)
    ? 'calculated'
    : (measurementOwnerOf(source) ?? (isSyncedDayCount(metric, source) ? 'only_deletable' : 'editable'))

/** Aurboda calculates it from the heart rate and replaces what is stored, but it can be given by hand as well. */
export const isRecalculated = (metric: string): boolean =>
  isValidMetric(metric) && aurbodaOnlyMetrics.includes(metric)

export interface MetricDraft {
  /** yyyy-MM-ddTHH:mm, as a datetime-local input has it. */
  time: string
  value: string
}

interface Point {
  time: Date
  value: number
}

export const metricDraftOf = ({ time, value }: Point): MetricDraft => ({
  time: formatDateTimeLocal(time),
  value: String(value),
})

export type DraftChanges = { changes: UpdateMeasurementBody | null } | { problem: string }

/**
 * What the draft changes, null for nothing. An untouched time is left out rather than sent in the minutes the
 * input holds, so the seconds of the measurement survive.
 */
export const draftChanges = (point: Point, draft: MetricDraft): DraftChanges => {
  const original = metricDraftOf(point)
  const value = draft.value.trim() === '' ? NaN : Number(draft.value)
  if (!Number.isFinite(value)) return { problem: 'Give a number as the value' }
  const time = new Date(draft.time)
  if (Number.isNaN(time.getTime())) return { problem: 'Give a date and a time' }
  const changes: UpdateMeasurementBody = {
    ...(draft.time === original.time ? {} : { new_time: time.toISOString() }),
    ...(value === point.value ? {} : { new_value: value }),
  }
  return { changes: Object.keys(changes).length > 0 ? changes : null }
}
