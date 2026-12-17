import { REACTION_V1, type ReactionTrial } from '@aurboda/api-spec'

export type ReactionPhase = 'waiting' | 'stimulus' | 'feedback' | 'done'

export interface ReactionFeedback {
  kind: ReactionTrial['kind']
  reaction_ms: number | null
}

/**
 * The state of a reaction-v1 run. Times are `performance.now()` readings. Every transition returns
 * the same object when nothing changes, so a caller can tell a no-op by identity.
 */
export interface ReactionEngine {
  phase: ReactionPhase
  run_start: number
  wait_start: number
  wait_ms_planned: number
  onset: number | null
  trials: ReactionTrial[]
  feedback: ReactionFeedback | null
}

const round1 = (value: number): number => Math.round(value * 10) / 10

export const randomWaitMs = (random: () => number = Math.random): number =>
  REACTION_V1.min_wait_ms + Math.round(random() * (REACTION_V1.max_wait_ms - REACTION_V1.min_wait_ms))

export const startReaction = (now: number, waitMs: number): ReactionEngine => ({
  feedback: null,
  onset: null,
  phase: 'waiting',
  run_start: now,
  trials: [],
  wait_ms_planned: waitMs,
  wait_start: now,
})

const timeIsUp = (engine: ReactionEngine, now: number): boolean =>
  now - engine.run_start >= REACTION_V1.duration_ms

/** What a frame after the wait should do: show the stimulus, keep waiting, or end the run because time is up. */
export const stimulusDue = (engine: ReactionEngine, now: number): 'show' | 'wait' | 'done' => {
  if (engine.phase !== 'waiting') return 'wait'
  if (timeIsUp(engine, now)) return 'done'
  return now - engine.wait_start >= engine.wait_ms_planned ? 'show' : 'wait'
}

/**
 * The longest wait the server accepts. A stalled main thread can bring the stimulus frame later
 * than that, and a run holding such a trial could never be saved, so that wait starts over.
 */
export const MAX_SHOWN_WAIT_MS = REACTION_V1.max_wait_ms + REACTION_V1.wait_slack_ms

/** Shows the stimulus, or, when its frame came too late, starts a new wait of `nextWaitMs` at `onset`. */
export const onStimulus = (
  engine: ReactionEngine,
  onset: number,
  nextWaitMs: number = randomWaitMs(),
): ReactionEngine => {
  if (engine.phase !== 'waiting') return engine
  if (onset - engine.wait_start > MAX_SHOWN_WAIT_MS) {
    return { ...engine, wait_ms_planned: nextWaitMs, wait_start: onset }
  }
  return { ...engine, onset, phase: 'stimulus' }
}

const withTrial = (engine: ReactionEngine, trial: ReactionTrial): ReactionEngine => ({
  ...engine,
  feedback: { kind: trial.kind, reaction_ms: trial.reaction_ms },
  phase: 'feedback',
  trials: [...engine.trials, trial],
})

const stimulusTrial = (
  engine: ReactionEngine,
  onset: number,
  kind: 'response' | 'miss',
  reaction: number | null,
): ReactionTrial => ({
  at_ms: round1(onset - engine.run_start),
  kind,
  reaction_ms: reaction === null ? null : round1(reaction),
  wait_ms: round1(onset - engine.wait_start),
})

/**
 * A press at `at`. One from before the current wait began (queued during feedback) is ignored. One
 * during a wait stalled past `MAX_SHOWN_WAIT_MS` starts a new wait of `nextWaitMs` and records nothing.
 * One before the stimulus or within `anticipation_ms` of it is a false start.
 */
export const onPress = (
  engine: ReactionEngine,
  at: number,
  nextWaitMs: number = randomWaitMs(),
): ReactionEngine => {
  if (engine.phase !== 'waiting' && engine.phase !== 'stimulus') return engine
  if (at < engine.wait_start) return engine
  if (engine.phase === 'waiting' && at - engine.wait_start > MAX_SHOWN_WAIT_MS) {
    return { ...engine, wait_ms_planned: nextWaitMs, wait_start: at }
  }
  const onset = engine.onset
  if (engine.phase === 'waiting' || onset === null || at - onset < REACTION_V1.anticipation_ms) {
    return withTrial(engine, {
      at_ms: round1(at - engine.run_start),
      kind: 'false_start',
      reaction_ms: null,
      wait_ms: round1(at - engine.wait_start),
    })
  }
  const reaction = at - onset
  return reaction <= REACTION_V1.response_window_ms
    ? withTrial(engine, stimulusTrial(engine, onset, 'response', reaction))
    : withTrial(engine, stimulusTrial(engine, onset, 'miss', null))
}

export const onMissCheck = (engine: ReactionEngine, now: number): ReactionEngine => {
  if (engine.phase !== 'stimulus' || engine.onset === null) return engine
  if (now - engine.onset < REACTION_V1.response_window_ms) return engine
  return withTrial(engine, stimulusTrial(engine, engine.onset, 'miss', null))
}

export const onFeedbackOver = (engine: ReactionEngine, now: number, nextWaitMs: number): ReactionEngine => {
  if (engine.phase !== 'feedback') return engine
  if (timeIsUp(engine, now)) return { ...engine, phase: 'done' }
  return {
    ...engine,
    feedback: null,
    onset: null,
    phase: 'waiting',
    wait_ms_planned: nextWaitMs,
    wait_start: now,
  }
}

/** A stimulus already showing keeps its response window; a wait or feedback ends the run. */
export const onTimeUp = (engine: ReactionEngine): ReactionEngine =>
  engine.phase === 'waiting' || engine.phase === 'feedback' ? { ...engine, phase: 'done' } : engine
