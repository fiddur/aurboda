import type { Activity } from '../db/types.ts'

import { dayKey, dayStartInTz, shiftDayKey } from './day-keys.ts'

export type HealthConnectEventType = 'menstruation' | 'sexual_activity'

export const healthConnectEventTypes: Record<string, HealthConnectEventType> = {
  MenstruationFlowRecord: 'menstruation',
  MenstruationPeriodRecord: 'menstruation',
  SexualActivityRecord: 'sexual_activity',
}

export const MINDFULNESS_SESSION_TYPE_BREATHING = 2

export const mindfulnessActivityType = (data: Record<string, unknown>): 'guided_breathing' | 'meditation' =>
  data.mindfulnessSessionType === MINDFULNESS_SESSION_TYPE_BREATHING ? 'guided_breathing' : 'meditation'

const FLOW_LABELS: Record<number, string> = { 1: 'light', 2: 'medium', 3: 'heavy' }

const PROTECTION_USED: Record<number, boolean> = { 1: true, 2: false }

const instant = (value: unknown): Date | undefined => {
  if (typeof value !== 'string') return undefined
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? undefined : date
}

const recordId = (data: Record<string, unknown>): string | undefined => {
  const metadata = data.metadata as Record<string, unknown> | undefined
  const id = metadata?.id
  return typeof id === 'string' && id !== '' ? id : undefined
}

/** `[local midnight of the first day, local midnight after the last day)` in `tz`. */
const localDays = (firstDay: string, lastDay: string, tz: string): { end: Date; start: Date } => ({
  end: dayStartInTz(shiftDayKey(lastDay, 1), tz),
  start: dayStartInTz(firstDay, tz),
})

const flowSpan = (data: Record<string, unknown>, tz: string) => {
  const time = instant(data.time)
  if (!time) return undefined
  const day = dayKey(time, tz)
  const label = typeof data.flow === 'number' ? FLOW_LABELS[data.flow] : undefined
  return { ...localDays(day, day, tz), data: label ? { flow: label } : {} }
}

/** An end at local midnight is exclusive; an end not after the start covers the start's day. */
const periodSpan = (data: Record<string, unknown>, tz: string) => {
  const start = instant(data.startTime)
  if (!start) return undefined
  const end = instant(data.endTime)
  const firstDay = dayKey(start, tz)
  const lastDay = end && end > start ? dayKey(new Date(end.getTime() - 1), tz) : firstDay
  return { ...localDays(firstDay, lastDay, tz), data: {} }
}

const sexualActivityPoint = (data: Record<string, unknown>) => {
  const time = instant(data.time)
  if (!time) return undefined
  const protection =
    typeof data.protectionUsed === 'number' ? PROTECTION_USED[data.protectionUsed] : undefined
  return {
    data: protection === undefined ? {} : { protection_used: protection },
    end: undefined,
    start: time,
  }
}

const spanOf = (recordType: string, data: Record<string, unknown>, tz: string) => {
  switch (recordType) {
    case 'MenstruationFlowRecord':
      return flowSpan(data, tz)
    case 'MenstruationPeriodRecord':
      return periodSpan(data, tz)
    case 'SexualActivityRecord':
      return sexualActivityPoint(data)
    default:
      return undefined
  }
}

/**
 * The activity a Health Connect menstruation or sexual-activity record becomes. Menstruation covers whole
 * local days in `tz`, so it lines up with Garmin's period and with the record of the next day. Undefined
 * for a record type not mapped here or a record without a valid time.
 */
export const healthConnectEventActivity = (
  recordType: string,
  data: Record<string, unknown>,
  tz: string,
): Activity | undefined => {
  const activityType = healthConnectEventTypes[recordType]
  if (!activityType) return undefined
  const span = spanOf(recordType, data, tz)
  if (!span) return undefined
  const externalId = recordId(data)
  return {
    activity_type: activityType,
    data: span.data,
    ...(span.end ? { end_time: span.end } : {}),
    ...(externalId ? { external_id: externalId } : {}),
    source: 'health_connect',
    start_time: span.start,
  }
}
