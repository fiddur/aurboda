import type { ReactionInput, ReactionRunSummary, TestRun } from '@aurboda/api-spec'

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

export const reactionRunRow = (run: TestRun, now: Date): ReactionRunRow => ({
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

export const newRunId = (): string => crypto.randomUUID()
