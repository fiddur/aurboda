import type {
  ReactionInput,
  ReactionMetricBase,
  ReactionRunSummary,
  ReactionTestRun,
  SpanInput,
  SpanRunSummary,
  SpanTestRun,
} from '@aurboda/api-spec'

import { whenLine } from '../CheckIns/check-in-view'

export const defaultReactionInput = (coarsePointer: boolean): ReactionInput =>
  coarsePointer ? 'touch' : 'keyboard'

export const reactionInputLabel = (input: ReactionInput): string =>
  input === 'keyboard' ? 'Keyboard' : 'Touch'

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

export const medianLabel = (median: number | null): string =>
  median === null ? '—' : `${Math.round(median)} ms`

export const lapsesLabel = (lapses: number): string => count(lapses, 'lapse', 'lapses')

export const falseStartsLabel = (falseStarts: number): string =>
  count(falseStarts, 'false start', 'false starts')

export const deviceLabel = (device: ReactionRunSummary['device']): string =>
  device.refresh_hz === null ? device.browser : `${device.browser} · ${device.refresh_hz} Hz`

export interface ReactionRunRow {
  when: string
  input: string
  median: string
  lapses: string
  false_starts: string
  device: string
}

export const reactionRunRow = (run: ReactionTestRun, now: Date): ReactionRunRow => ({
  device: deviceLabel(run.summary.device),
  false_starts: falseStartsLabel(run.summary.false_starts),
  input: reactionInputLabel(run.input),
  lapses: lapsesLabel(run.summary.lapses),
  median: medianLabel(run.summary.median_ms),
  when: whenLine(new Date(run.started_at), now),
})

/** "Median 287 ms · 1 lapse · 0 false starts", or "No responses · …" when there were none. */
export const reactionResultLine = (
  summary: Pick<ReactionRunSummary, 'false_starts' | 'lapses' | 'median_ms'>,
): string =>
  [
    summary.median_ms === null ? 'No responses' : `Median ${medianLabel(summary.median_ms)}`,
    lapsesLabel(summary.lapses),
    falseStartsLabel(summary.false_starts),
  ].join(' · ')

export const reactionMeasureLabel = (base: ReactionMetricBase): string =>
  ({
    reaction_time_false_starts: 'False starts',
    reaction_time_lapses: 'Lapses',
    reaction_time_median_ms: 'Median (ms)',
  })[base]

export const spanInputLabel = (input: SpanInput): string => (input === 'mouse' ? 'Mouse' : 'Touch')

export const spanLabel = (span: number): string => `Span ${span}`

export const triesLabel = (correct: number, tries: number): string => `${correct} of ${tries} tries right`

export interface SpanRunRow {
  when: string
  input: string
  span: string
  tries: string
  device: string
}

export const spanRunRow = (run: SpanTestRun, now: Date): SpanRunRow => ({
  device: deviceLabel(run.summary.device),
  input: spanInputLabel(run.input),
  span: spanLabel(run.summary.span),
  tries: triesLabel(run.summary.correct_tries, run.summary.tries),
  when: whenLine(new Date(run.started_at), now),
})

/** "Span 6 · 9 of 12 tries right" */
export const spanResultLine = (summary: Pick<SpanRunSummary, 'correct_tries' | 'span' | 'tries'>): string =>
  `${spanLabel(summary.span)} · ${triesLabel(summary.correct_tries, summary.tries)}`

export const chartPoints = (series: readonly [Date, number][]): { date: string; value: number }[] =>
  series.map(([date, value]) => ({ date: date.toISOString(), value }))

export const newRunId = (): string => crypto.randomUUID()
