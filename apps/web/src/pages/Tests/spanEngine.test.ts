import { describe, expect, test } from 'vitest'

import {
  litBlock,
  onPresentationOver,
  onPresentStart,
  onTap,
  randomSequence,
  type SpanEngine,
  spanInputOf,
  startSpan,
} from './spanEngine'

const START = 10_000

/** A small deterministic generator, so a seed gives the same sequences every time. */
const seeded = (seed: number) => {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648
    return state / 2_147_483_648
  }
}

/** Presents the current sequence from `at` and answers it, right or wrong. */
const answer = (engine: SpanEngine, at: number, right: boolean): SpanEngine => {
  let next = onPresentationOver(onPresentStart(engine, at), at + engine.length * 1000)
  const taps = right ? next.sequence : [...next.sequence].reverse()
  taps.forEach((block, i) => {
    next = onTap(next, block, at + engine.length * 1000 + 500 * (i + 1), seeded(at))
  })
  return next
}

describe('randomSequence', () => {
  test('gives distinct blocks within the board', () => {
    for (let seed = 1; seed < 50; seed++) {
      const sequence = randomSequence(6, seeded(seed))
      expect(sequence).toHaveLength(6)
      expect(new Set(sequence).size).toBe(6)
      expect(sequence.every((block) => Number.isInteger(block) && block >= 0 && block <= 8)).toBe(true)
    }
  })

  test('is the same for the same seed', () => {
    expect(randomSequence(5, seeded(7))).toEqual(randomSequence(5, seeded(7)))
  })

  test('length 9 is a permutation of the board', () => {
    expect([...randomSequence(9, seeded(3))].sort()).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
  })
})

describe('litBlock', () => {
  const presenting = (): SpanEngine => onPresentStart(startSpan(START, seeded(1)), START + 1500)

  test('lights each block for 700 ms with a 300 ms gap, then is over', () => {
    const engine = presenting()
    const at = (ms: number) => litBlock(engine, START + 1500 + ms)
    expect(at(0)).toBe(engine.sequence[0])
    expect(at(699)).toBe(engine.sequence[0])
    expect(at(700)).toBeNull()
    expect(at(999)).toBeNull()
    expect(at(1000)).toBe(engine.sequence[1])
    expect(at(engine.length * 1000)).toBe('over')
  })

  test('is null outside the presentation', () => {
    expect(litBlock(startSpan(START), START + 2000)).toBeNull()
  })
})

describe('taps', () => {
  test('are ignored during the pause and the presentation', () => {
    const paused = startSpan(START, seeded(1))
    expect(onTap(paused, 0, START + 100)).toBe(paused)
    const presenting = onPresentStart(paused, START + 1500)
    expect(onTap(presenting, 0, START + 1600)).toBe(presenting)
  })

  test('complete a try at the sequence length, with times rounded', () => {
    let engine = onPresentStart(startSpan(START, seeded(1)), START + 1500.04)
    engine = onPresentationOver(engine, START + 3500.02)
    const [first, second] = engine.sequence
    engine = onTap(engine, first!, START + 4000)
    expect(engine.phase).toBe('respond')
    expect(engine.response).toEqual([first])
    engine = onTap(engine, second!, START + 4321.27)
    expect(engine.trials).toEqual([
      { at_ms: 1500, length: 2, response: [first, second], response_ms: 821.3, sequence: [first, second] },
    ])
    expect(engine).toMatchObject({ length: 2, phase: 'pause', phase_start: START + 4321.27, response: [] })
  })

  test('a tap stamped before the response phase began counts as no time at all', () => {
    let engine = onPresentStart(startSpan(START, seeded(1)), START + 1500)
    engine = onPresentationOver(engine, START + 3500)
    for (const block of engine.sequence) engine = onTap(engine, block, START + 3499)
    expect(engine.trials[0]?.response_ms).toBe(0)
  })
})

describe('the ladder', () => {
  test('a right try at a length gives the second try at that length, then the next length', () => {
    let engine = answer(startSpan(START, seeded(1)), START, true)
    expect(engine).toMatchObject({ length: 2, phase: 'pause' })
    engine = answer(engine, START + 10_000, true)
    expect(engine).toMatchObject({ length: 3, phase: 'pause' })
    expect(engine.sequence).toHaveLength(3)
  })

  test('one right of two goes on to the next length', () => {
    let engine = answer(startSpan(START, seeded(1)), START, false)
    engine = answer(engine, START + 10_000, true)
    expect(engine.length).toBe(3)
  })

  test('two misses at a length end the run', () => {
    let engine = answer(startSpan(START, seeded(1)), START, false)
    engine = answer(engine, START + 10_000, false)
    expect(engine.phase).toBe('done')
    expect(engine.trials.map((trial) => trial.length)).toEqual([2, 2])
  })

  test('the run ends after the two tries at length 9', () => {
    let engine = startSpan(START, seeded(1))
    for (let i = 0; i < 16; i++) engine = answer(engine, START + i * 20_000, true)
    expect(engine.phase).toBe('done')
    expect(engine.trials.map((trial) => trial.length)).toEqual([
      2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9,
    ])
  })
})

test('spanInputOf reads a mouse as mouse and touch or pen as touch', () => {
  expect(spanInputOf('mouse')).toBe('mouse')
  expect(spanInputOf('touch')).toBe('touch')
  expect(spanInputOf('pen')).toBe('touch')
})
