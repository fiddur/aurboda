import { SPAN_V1, type SpanInput, spanNextLength, type SpanTrial } from '@aurboda/api-spec'

export type SpanPhase = 'pause' | 'present' | 'respond' | 'done'

/**
 * The state of a span-v1 run. Times are `performance.now()` readings. Every transition returns the
 * same object when nothing changes, so a caller can tell a no-op by identity.
 */
export interface SpanEngine {
  phase: SpanPhase
  run_start: number
  length: number
  sequence: number[]
  response: number[]
  phase_start: number
  present_start: number | null
  respond_start: number | null
  trials: SpanTrial[]
}

const round1 = (value: number): number => Math.round(value * 10) / 10

/** `length` distinct blocks in random order. */
export const randomSequence = (length: number, random: () => number = Math.random): number[] => {
  const blocks = Array.from({ length: SPAN_V1.blocks }, (_, i) => i)
  for (let i = 0; i < length; i++) {
    const j = i + Math.floor(random() * (blocks.length - i))
    ;[blocks[i], blocks[j]] = [blocks[j]!, blocks[i]!]
  }
  return blocks.slice(0, length)
}

export const startSpan = (now: number, random: () => number = Math.random): SpanEngine => ({
  length: SPAN_V1.min_length,
  phase: 'pause',
  phase_start: now,
  present_start: null,
  respond_start: null,
  response: [],
  run_start: now,
  sequence: randomSequence(SPAN_V1.min_length, random),
  trials: [],
})

export const onPresentStart = (engine: SpanEngine, frameTime: number): SpanEngine =>
  engine.phase === 'pause'
    ? { ...engine, phase: 'present', phase_start: frameTime, present_start: frameTime }
    : engine

const BLOCK_MS = SPAN_V1.on_ms + SPAN_V1.gap_ms

/** The block lit at `now`, null between blocks or outside the presentation, 'over' once it has ended. */
export const litBlock = (engine: SpanEngine, now: number): number | null | 'over' => {
  if (engine.phase !== 'present' || engine.present_start === null) return null
  const elapsed = Math.max(0, now - engine.present_start)
  const index = Math.floor(elapsed / BLOCK_MS)
  if (index >= engine.length) return 'over'
  return elapsed % BLOCK_MS < SPAN_V1.on_ms ? engine.sequence[index]! : null
}

export const onPresentationOver = (engine: SpanEngine, now: number): SpanEngine =>
  engine.phase === 'present'
    ? { ...engine, phase: 'respond', phase_start: now, respond_start: now, response: [] }
    : engine

export const onTap = (
  engine: SpanEngine,
  block: number,
  at: number,
  random: () => number = Math.random,
): SpanEngine => {
  if (engine.phase !== 'respond' || engine.respond_start === null || engine.present_start === null) {
    return engine
  }
  const response = [...engine.response, block]
  if (response.length < engine.length) return { ...engine, response }
  const trials = [
    ...engine.trials,
    {
      at_ms: round1(engine.present_start - engine.run_start),
      length: engine.length,
      response,
      response_ms: round1(Math.max(0, at - engine.respond_start)),
      sequence: engine.sequence,
    },
  ]
  const next = spanNextLength(trials)
  if (next === null) return { ...engine, phase: 'done', phase_start: at, response, trials }
  return {
    ...engine,
    length: next,
    phase: 'pause',
    phase_start: at,
    present_start: null,
    respond_start: null,
    response: [],
    sequence: randomSequence(next, random),
    trials,
  }
}

export const spanInputOf = (pointerType: string): SpanInput => (pointerType === 'mouse' ? 'mouse' : 'touch')
