import type { ScorecardRecordMeasure, ScorecardRow, ScorecardSource } from '@aurboda/api-spec'

import { normalizeItemValue } from '../activity-measures.ts'

export interface MetricSample {
  source: string
  time: Date
  value: number
}

export interface RecordCandidate {
  time: Date
  value: number
}

/** Time-sorted metric samples by metric name, and time-sorted record candidates by `recordKey`. */
export interface ScorecardInputs {
  metrics: Map<string, MetricSample[]>
  records: Map<string, RecordCandidate[]>
}

export interface Result {
  at: Date
  value: number
}

export interface SourceValue {
  at?: Date
  expired?: Result
  expires_at?: Date
  value?: number
}

export type Better = ScorecardRow['better']

type RecordSource = Extract<ScorecardSource, { type: 'record' }>

/** Which exercise a record source reads: a catalogue key, or a normalised logged name. */
export const exerciseRef = (source: RecordSource): string =>
  source.exercise_key !== undefined
    ? `key:${source.exercise_key}`
    : `name:${normalizeItemValue(source.exercise_name) ?? ''}`

export const recordKey = (exercise: string, measure: ScorecardRecordMeasure): string =>
  `${exercise}\u0000${measure}`

const daysInMonth = (year: number, month: number): number =>
  new Date(Date.UTC(year, month + 1, 0)).getUTCDate()

/** `date` moved by whole calendar months (UTC), the day clamped to the end of a shorter month. */
export const addMonths = (date: Date, months: number): Date => {
  const total = date.getUTCFullYear() * 12 + date.getUTCMonth() + months
  const year = Math.floor(total / 12)
  const month = total - year * 12
  const result = new Date(date.getTime())
  result.setUTCFullYear(year, month, Math.min(date.getUTCDate(), daysInMonth(year, month)))
  return result
}

/** The start of a row's window ending at `at`; the window is (start, at]. */
export const windowStart = (at: Date, months: number): Date => addMonths(at, -months)

/** Whether `a` beats `b` when picking a best: better by `better`, or equal and later. */
const beats = (a: Result, b: Result, better: Better): boolean =>
  a.value === b.value
    ? a.at.getTime() > b.at.getTime()
    : better === 'higher'
      ? a.value > b.value
      : a.value < b.value

const bestOf = (results: Result[], better: Better): Result | undefined => {
  let best: Result | undefined
  for (const r of results) if (best === undefined || beats(r, best, better)) best = r
  return best
}

const latestOf = (results: Result[]): Result | undefined => {
  let latest: Result | undefined
  for (const r of results) if (latest === undefined || r.at.getTime() >= latest.at.getTime()) latest = r
  return latest
}

const resultsOf = (source: ScorecardSource, inputs: ScorecardInputs, at: Date): Result[] => {
  if (source.type === 'metric') {
    const allowed = source.sources ? new Set(source.sources) : undefined
    return (inputs.metrics.get(source.metric) ?? []).flatMap((s) =>
      s.time.getTime() <= at.getTime() && (!allowed || allowed.has(s.source))
        ? [{ at: s.time, value: s.value }]
        : [],
    )
  }
  return (inputs.records.get(recordKey(exerciseRef(source), source.measure)) ?? []).flatMap((c) =>
    c.time.getTime() <= at.getTime() ? [{ at: c.time, value: c.value }] : [],
  )
}

/**
 * The value of a source at `at` over a window of `windowMonths`: the latest or best metric sample, or the best record
 * (always highest), in the window. With nothing in the window, the result from before it is `expired`.
 */
export const sourceValue = (
  source: ScorecardSource,
  better: Better,
  windowMonths: number,
  inputs: ScorecardInputs,
  at: Date,
): SourceValue => {
  const start = windowStart(at, windowMonths).getTime()
  const results = resultsOf(source, inputs, at)
  const inside = results.filter((r) => r.at.getTime() > start)
  const before = results.filter((r) => r.at.getTime() <= start)
  const pick = (list: Result[]): Result | undefined =>
    source.type === 'record'
      ? bestOf(list, 'higher')
      : source.pick === 'best'
        ? bestOf(list, better)
        : latestOf(list)
  const found = pick(inside)
  if (found) return { at: found.at, expires_at: addMonths(found.at, windowMonths), value: found.value }
  const expired = pick(before)
  return expired ? { expired } : {}
}
