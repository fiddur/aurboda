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

interface Timed {
  source?: string
  time: Date
  value: number
}

/** The first index of a time-sorted list whose time is after `t`, or the list's length. */
const firstAfter = (list: readonly Timed[], t: number): number => {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if ((list[mid] as Timed).time.getTime() > t) hi = mid
    else lo = mid + 1
  }
  return lo
}

const resultOf = (s: Timed): Result => ({ at: s.time, value: s.value })

/** Whether `a` beats `b` when picking a best: better by `better`, or equal and later. */
const beats = (a: Timed, b: Timed, better: Better): boolean =>
  a.value === b.value
    ? a.time.getTime() > b.time.getTime()
    : better === 'higher'
      ? a.value > b.value
      : a.value < b.value

/** The best of `list[from..to)` passing `keep`: better by `better`, the later one on a tie. */
const bestIn = (
  list: readonly Timed[],
  from: number,
  to: number,
  better: Better,
  keep: (s: Timed) => boolean,
): Result | undefined => {
  let best: Timed | undefined
  for (let i = from; i < to; i++) {
    const s = list[i] as Timed
    if (keep(s) && (best === undefined || beats(s, best, better))) best = s
  }
  return best && resultOf(best)
}

/** What a source reads, in time order. */
const listOf = (source: ScorecardSource, inputs: ScorecardInputs): readonly Timed[] =>
  source.type === 'metric'
    ? (inputs.metrics.get(source.metric) ?? [])
    : (inputs.records.get(recordKey(exerciseRef(source), source.measure)) ?? [])

/** Whether a sample is from one of the data sources the row names. */
const allowedBy = (source: ScorecardSource): ((s: Timed) => boolean) => {
  const allowed = source.type === 'metric' && source.sources ? new Set(source.sources) : undefined
  return (s) => !allowed || (s.source !== undefined && allowed.has(s.source))
}

/** Every result a source counts, in time order. */
export const sourceResults = (source: ScorecardSource, inputs: ScorecardInputs): Result[] =>
  listOf(source, inputs).filter(allowedBy(source)).map(resultOf)

/** Whether a source is read as its latest result or as its best, and then which way is best (a record is always highest). */
export const pickOf = (source: ScorecardSource, better: Better): 'latest' | Better =>
  source.type === 'record' ? 'higher' : source.pick === 'best' ? better : 'latest'

const found = (r: Result, windowMonths: number): SourceValue => ({
  at: r.at,
  expires_at: addMonths(r.at, windowMonths),
  value: r.value,
})

/**
 * The value of a source at `at` over a window of `windowMonths`: the latest or best metric sample, or the best record
 * (always highest), in the window. With nothing in the window, the result from before it is `expired`. The inputs are
 * time-sorted, so the window is found by binary search and no list is built per call.
 */
export const sourceValue = (
  source: ScorecardSource,
  better: Better,
  windowMonths: number,
  inputs: ScorecardInputs,
  at: Date,
): SourceValue => {
  const start = windowStart(at, windowMonths).getTime()
  const list = listOf(source, inputs)
  const from = firstAfter(list, start)
  const to = firstAfter(list, at.getTime())
  const keep = allowedBy(source)
  const direction = pickOf(source, better)

  if (direction === 'latest') {
    for (let i = to - 1; i >= 0; i--) {
      const s = list[i] as Timed
      if (!keep(s)) continue
      return s.time.getTime() > start ? found(resultOf(s), windowMonths) : { expired: resultOf(s) }
    }
    return {}
  }

  const inside = bestIn(list, from, to, direction, keep)
  if (inside) return found(inside, windowMonths)
  const expired = bestIn(list, 0, from, direction, keep)
  return expired ? { expired } : {}
}
