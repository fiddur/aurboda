import { defaultStrengthWeightSteps, strengthWeightStepsByUnit } from '@aurboda/api-spec'
import { addMinutes, differenceInMinutes, format, subHours } from 'date-fns'

import type { SetPrefill, SetRow } from './sessionModel'

import { unitToKg, type WeightUnit, weightInUnit } from '../../utils/weightUnit'

export const weightSteps = (unit: WeightUnit): readonly number[] => strengthWeightStepsByUnit[unit]
export const defaultWeightStep = (unit: WeightUnit): number => defaultStrengthWeightSteps[unit]
export const DEFAULT_WEIGHT_STEP = defaultWeightStep('kg')

export const SET_TYPES = [
  { label: 'Normal', value: 'normal' },
  { label: 'Warmup', value: 'warmup' },
  { label: 'Drop set', value: 'drop_set' },
  { label: 'Failure', value: 'failure' },
]

export const parseNumber = (text: string): number | undefined => {
  const trimmed = text.trim().replace(',', '.')
  if (trimmed === '') return undefined
  const n = Number(trimmed)
  return Number.isFinite(n) ? n : undefined
}

const roundTo = (n: number, step: number): number => {
  const decimals = (String(step).split('.')[1] ?? '').length
  return Number((Math.round(n / step) * step).toFixed(decimals))
}

export const stepValue = (text: string, delta: number): string => {
  const next = (parseNumber(text) ?? 0) + delta
  return String(Math.max(0, roundTo(next, Math.abs(delta))))
}

export interface SetFields {
  weight: string
  reps: string
  time: string
  set_type: string
  rpe: string
  rir: string
  distance: string
  note: string
}

const text = (v: unknown): string => (typeof v === 'number' || typeof v === 'string' ? String(v) : '')

const weightText = (v: unknown, unit: WeightUnit): string =>
  typeof v === 'number' && Number.isFinite(v) ? String(weightInUnit(v, unit)) : text(v)

/** The form's text for a set, its weight in the unit. */
export const fieldsFromSet = (set: SetRow | SetPrefill, unit: WeightUnit = 'kg'): SetFields => {
  const row = set as SetRow
  return {
    distance: text(row.distance),
    note: text(row.note),
    reps: text(row.reps),
    rir: text(row.rir),
    rpe: text(row.rpe),
    set_type: text(row.set_type),
    time: text(row.time),
    weight: weightText(row.weight, unit),
  }
}

const NUMERIC_FIELDS = ['weight', 'reps', 'time', 'rpe', 'rir', 'distance'] as const

const weightKg = (fields: SetFields, unit: WeightUnit, initial: SetRow | SetPrefill | undefined) => {
  const shown = (initial as SetRow | undefined)?.weight
  const unchanged = typeof shown === 'number' && fields.weight === weightText(shown, unit)
  if (unchanged) return shown
  const typed = parseNumber(fields.weight)
  return typed === undefined ? undefined : unitToKg(typed, unit)
}

/**
 * Every field is present so an edit can clear one; undefined means "not set". The weight is typed in the unit and
 * stored in kg; a weight left as the form showed it keeps its stored kg exactly, so it cannot drift into a record.
 */
export const setFromFields = (
  fields: SetFields,
  unit: WeightUnit = 'kg',
  initial?: SetRow | SetPrefill,
): SetRow => ({
  ...Object.fromEntries(NUMERIC_FIELDS.map((f) => [f, parseNumber(fields[f])])),
  note: fields.note.trim() === '' ? undefined : fields.note.trim(),
  set_type: fields.set_type === '' ? undefined : fields.set_type,
  weight: weightKg(fields, unit, initial),
})

export const hasMeasure = (fields: SetFields): boolean =>
  ['weight', 'reps', 'time', 'distance'].some((f) => parseNumber(fields[f as keyof SetFields]) !== undefined)

export interface SessionTimes {
  date: string
  time: string
  minutes: string
}

export const defaultTimes = (now: Date): SessionTimes => {
  const start = subHours(now, 1)
  return { date: format(start, 'yyyy-MM-dd'), minutes: '60', time: format(start, 'HH:mm') }
}

export const timesFromActivity = (start: Date, end: Date | undefined): SessionTimes => ({
  date: format(start, 'yyyy-MM-dd'),
  minutes: end ? String(Math.max(0, differenceInMinutes(end, start))) : '60',
  time: format(start, 'HH:mm'),
})

export const sessionInterval = (
  times: SessionTimes,
): { start_time: string; end_time: string } | undefined => {
  const start = new Date(`${times.date}T${times.time}`)
  const minutes = parseNumber(times.minutes)
  if (Number.isNaN(start.getTime()) || minutes === undefined || minutes < 0) return undefined
  return { end_time: addMinutes(start, minutes).toISOString(), start_time: start.toISOString() }
}
