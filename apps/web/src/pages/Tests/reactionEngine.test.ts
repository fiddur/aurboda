import { describe, expect, test } from 'vitest'

import {
  MAX_SHOWN_WAIT_MS,
  onFeedbackOver,
  onMissCheck,
  onPress,
  onStimulus,
  onTimeUp,
  randomWaitMs,
  type ReactionEngine,
  startReaction,
  stimulusDue,
} from './reactionEngine'

const START = 10_000

/** Waits, shows the stimulus at the planned time, and responds after `reaction` ms. */
const respond = (engine: ReactionEngine, reaction: number): ReactionEngine => {
  const onset = engine.wait_start + engine.wait_ms_planned
  expect(stimulusDue(engine, onset)).toBe('show')
  return onPress(onStimulus(engine, onset), onset + reaction)
}

describe('a reaction run', () => {
  test('records responses, a false start and a miss, with times from the run start', () => {
    let engine = startReaction(START, 2000)
    engine = respond(engine, 312.34)
    expect(engine.phase).toBe('feedback')
    expect(engine.feedback).toEqual({ kind: 'response', reaction_ms: 312.3 })

    engine = onFeedbackOver(engine, START + 3312.34 + 1000, 1500)
    expect(engine.phase).toBe('waiting')
    engine = onPress(engine, engine.wait_start + 700)
    expect(engine.feedback).toEqual({ kind: 'false_start', reaction_ms: null })

    engine = onFeedbackOver(engine, engine.wait_start + 1700, 3000)
    const onset = engine.wait_start + 3000
    engine = onMissCheck(onStimulus(engine, onset), onset + 2000)
    expect(engine.feedback).toEqual({ kind: 'miss', reaction_ms: null })

    expect(engine.trials).toEqual([
      { at_ms: 2000, kind: 'response', reaction_ms: 312.3, wait_ms: 2000 },
      { at_ms: 5012.3, kind: 'false_start', reaction_ms: null, wait_ms: 700 },
      { at_ms: 9012.3, kind: 'miss', reaction_ms: null, wait_ms: 3000 },
    ])
  })

  test('a press during the wait is a false start, and the next wait is planned afresh', () => {
    let engine = onPress(startReaction(START, 3000), START + 1200)
    expect(engine.phase).toBe('feedback')
    expect(engine.trials).toEqual([{ at_ms: 1200, kind: 'false_start', reaction_ms: null, wait_ms: 1200 }])
    engine = onFeedbackOver(engine, START + 2200, 1800)
    expect(engine).toMatchObject({
      onset: null,
      phase: 'waiting',
      wait_ms_planned: 1800,
      wait_start: START + 2200,
    })
  })

  test('a press stamped before the onset is a false start', () => {
    const engine = onPress(onStimulus(startReaction(START, 2000), START + 2005), START + 2003)
    expect(engine.trials[0]).toMatchObject({ kind: 'false_start', wait_ms: 2003 })
  })

  test('a press within 100 ms of the onset is a false start, one at 100 ms a response (#2386)', () => {
    const anticipated = respond(startReaction(START, 2000), 99.9)
    expect(anticipated.feedback).toEqual({ kind: 'false_start', reaction_ms: null })
    expect(anticipated.trials[0]).toMatchObject({ at_ms: 2099.9, kind: 'false_start', wait_ms: 2099.9 })
    expect(respond(startReaction(START, 2000), 100).trials[0]).toMatchObject({
      kind: 'response',
      reaction_ms: 100,
    })
  })

  test('a press from before the wait began is ignored', () => {
    const engine = startReaction(START, 2000)
    expect(onPress(engine, START - 5)).toBe(engine)
  })

  test('a reaction slower than 2 s is a miss', () => {
    const engine = respond(startReaction(START, 2000), 2000.5)
    expect(engine.trials[0]).toMatchObject({ kind: 'miss', reaction_ms: null })
  })

  test('exactly 2 s is still a response', () => {
    expect(respond(startReaction(START, 2000), 2000).trials[0]).toMatchObject({ kind: 'response' })
  })

  test('the miss check waits for the whole response window', () => {
    const engine = onStimulus(startReaction(START, 2000), START + 2000)
    expect(onMissCheck(engine, START + 3999)).toBe(engine)
    expect(onMissCheck(engine, START + 4000).trials[0]).toMatchObject({ at_ms: 2000, kind: 'miss' })
  })

  test('presses during feedback are ignored', () => {
    const engine = respond(startReaction(START, 2000), 300)
    expect(onPress(engine, START + 2500)).toBe(engine)
  })

  test('the stimulus waits for the planned time', () => {
    const engine = startReaction(START, 2000)
    expect(stimulusDue(engine, START + 1999)).toBe('wait')
    expect(stimulusDue(engine, START + 2000)).toBe('show')
  })

  test('no stimulus is shown once 3 minutes have passed', () => {
    const engine = { ...startReaction(START, 2000), wait_start: START + 179_000 }
    expect(stimulusDue(engine, START + 180_000)).toBe('done')
  })

  test('a stimulus showing at 3 minutes keeps its window and its feedback', () => {
    let engine = onStimulus({ ...startReaction(START, 2000), wait_start: START + 177_000 }, START + 179_500)
    expect(onTimeUp(engine)).toBe(engine)
    engine = onPress(engine, START + 180_300)
    expect(engine.trials[0]).toMatchObject({ at_ms: 179_500, kind: 'response', reaction_ms: 800 })
    expect(onFeedbackOver(engine, START + 181_300, 2000).phase).toBe('done')
  })

  test('time up during a wait or feedback ends the run', () => {
    const waiting = startReaction(START, 2000)
    expect(onTimeUp(waiting).phase).toBe('done')
    expect(onTimeUp(respond(waiting, 300)).phase).toBe('done')
  })

  test('a done run ignores everything', () => {
    const done = onTimeUp(startReaction(START, 2000))
    expect(onPress(done, START + 500)).toBe(done)
    expect(onStimulus(done, START + 500)).toBe(done)
    expect(onFeedbackOver(done, START + 500, 2000)).toBe(done)
    expect(stimulusDue(done, START + 500)).toBe('wait')
  })
})

describe('randomWaitMs', () => {
  test('is between 1 and 4 seconds', () => {
    expect(randomWaitMs(() => 0)).toBe(1000)
    expect(randomWaitMs(() => 1)).toBe(4000)
    expect(randomWaitMs(() => 0.5)).toBe(2500)
  })
})

describe('a stimulus frame that comes too late', () => {
  test('starts a new wait at that frame and records no trial', () => {
    const engine = startReaction(START, 4000)
    const late = START + MAX_SHOWN_WAIT_MS + 0.1
    const next = onStimulus(engine, late, 1500)
    expect(next).toMatchObject({
      onset: null,
      phase: 'waiting',
      trials: [],
      wait_ms_planned: 1500,
      wait_start: late,
    })
    expect(stimulusDue(next, late + 1499)).toBe('wait')
    expect(stimulusDue(next, late + 1500)).toBe('show')
  })

  test('a frame at exactly the limit still shows the stimulus', () => {
    const engine = startReaction(START, 4000)
    const next = onStimulus(engine, START + MAX_SHOWN_WAIT_MS, 1500)
    expect(next.phase).toBe('stimulus')
    expect(onPress(next, START + MAX_SHOWN_WAIT_MS + 300).trials).toEqual([
      { at_ms: 4500, kind: 'response', reaction_ms: 300, wait_ms: 4500 },
    ])
  })

  test('a press in a wait stalled past the limit starts a new wait and records nothing', () => {
    const engine = startReaction(START, 4000)
    const at = START + MAX_SHOWN_WAIT_MS + 0.1
    const next = onPress(engine, at, 2000)
    expect(next).toMatchObject({
      onset: null,
      phase: 'waiting',
      trials: [],
      wait_ms_planned: 2000,
      wait_start: at,
    })
    expect(onPress(next, at + 500).trials).toEqual([
      { at_ms: 5000.1, kind: 'false_start', reaction_ms: null, wait_ms: 500 },
    ])
  })

  test('a press in the wait at exactly the limit is still a false start', () => {
    const engine = startReaction(START, 4000)
    expect(onPress(engine, START + MAX_SHOWN_WAIT_MS, 2000).trials).toEqual([
      { at_ms: 4500, kind: 'false_start', reaction_ms: null, wait_ms: 4500 },
    ])
  })

  test('the limit is the longest wait the server accepts', () => {
    expect(MAX_SHOWN_WAIT_MS).toBe(4500)
  })
})
