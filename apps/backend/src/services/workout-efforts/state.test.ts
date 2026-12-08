import { describe, expect, test } from 'vitest'

import {
  CHUNK_MS,
  decodeState,
  effortRulesKey,
  forwardStart,
  nextFillChunk,
  parseState,
  recheckDue,
  serializeState,
  settleChunk,
  withDirtyMark,
  withFillComplete,
  withFilled,
  withStart,
  type WorkoutEffortsState,
} from './state.ts'

const at = (iso: string) => new Date(iso)
const zones = { 1: 100, 2: 120, 3: 140, 4: 160, 5: 180 }
const rules = effortRulesKey(zones)
const now = at('2026-12-01T12:00:00Z')

const state = (fields: Partial<WorkoutEffortsState> = {}): WorkoutEffortsState => ({
  dirty_rev: 0,
  rules,
  ...fields,
})

describe('parseState', () => {
  test('reads a stored state of the same rules back', () => {
    const stored = state({ complete: true, computed_from: '2026-01-01T00:00:00.000Z', dirty_rev: 3 })
    expect(parseState(serializeState(stored), rules)).toEqual(stored)
  })

  test('other rules start over, keeping the dirty rev', () => {
    const stored = state({
      complete: true,
      computed_from: '2026-01-01T00:00:00.000Z',
      dirty_rev: 3,
      watermark: 'x',
    })
    expect(parseState(serializeState(stored), effortRulesKey({ ...zones, 4: 165 }))).toEqual({
      dirty_rev: 3,
      rules: effortRulesKey({ ...zones, 4: 165 }),
    })
  })

  test('no state or one that does not parse starts over', () => {
    expect(parseState(null, rules)).toEqual(state())
    expect(parseState('{', rules)).toEqual(state())
    expect(parseState('{"rules":1,"dirty_rev":0}', rules)).toEqual(state())
    expect(decodeState('[]')).toBeUndefined()
  })
})

describe('withDirtyMark', () => {
  test('moves the watermark back and counts the rev', () => {
    const marked = withDirtyMark(
      state({ computed_from: '2026-01-01T00:00:00.000Z', dirty_rev: 2 }),
      at('2026-06-01T10:00:00Z'),
    )
    expect(marked).toMatchObject({ dirty_rev: 3, watermark: '2026-06-01T10:00:00.000Z' })
    expect(withDirtyMark(marked, at('2026-07-01T10:00:00Z')).watermark).toBe('2026-06-01T10:00:00.000Z')
    expect(withDirtyMark(marked, at('2026-05-01T10:00:00Z')).watermark).toBe('2026-05-01T10:00:00.000Z')
  })

  test('a mark before the computed range reopens the fill', () => {
    const complete = state({ complete: true, computed_from: '2026-01-01T00:00:00.000Z' })
    expect(withDirtyMark(complete, at('2026-06-01T00:00:00Z')).complete).toBe(true)
    expect(withDirtyMark(complete, at('2025-06-01T00:00:00Z')).complete).toBeUndefined()
  })

  test('a mark in the hour of the earliest workout keeps the fill complete and recomputes that workout', () => {
    const complete = state({
      complete: true,
      computed_from: '2026-01-01T10:37:00.000Z',
      rechecked_at: now.toISOString(),
    })
    const marked = withDirtyMark(complete, at('2026-01-01T10:00:00Z'))
    expect(marked).toMatchObject({ complete: true, watermark: '2026-01-01T10:00:00.000Z' })
    const start = forwardStart(marked, now)
    expect(start).toEqual(at('2026-01-01T10:00:00Z'))
    expect(start! <= at('2026-01-01T10:37:00Z')).toBe(true)
  })

  test('a mark an hour or more before the computed range still reopens the fill', () => {
    const complete = state({ complete: true, computed_from: '2026-01-01T10:37:00.000Z' })
    expect(withDirtyMark(complete, at('2026-01-01T09:59:59Z')).complete).toBeUndefined()
    expect(withDirtyMark(complete, at('2026-01-01T09:00:00Z')).complete).toBeUndefined()
  })

  test('marks a missing state', () => {
    expect(withDirtyMark(undefined, at('2026-06-01T00:00:00Z'))).toEqual({
      dirty_rev: 1,
      rules: '',
      watermark: '2026-06-01T00:00:00.000Z',
    })
  })
})

describe('withStart', () => {
  test('starts the computed range at now', () => {
    expect(withStart(state({ dirty_rev: 4, watermark: '2026-01-01T00:00:00.000Z' }), now)).toEqual(
      state({ computed_from: now.toISOString(), dirty_rev: 4, rechecked_at: now.toISOString() }),
    )
    const started = state({ computed_from: '2026-01-01T00:00:00.000Z' })
    expect(withStart(started, now)).toBe(started)
  })
})

describe('recheckDue and forwardStart', () => {
  const computed = { computed_from: '2026-01-01T00:00:00.000Z' }

  test('the recheck is due when it never ran or ran over an hour ago', () => {
    expect(recheckDue(state(), now)).toBe(true)
    expect(recheckDue(state({ rechecked_at: '2026-12-01T11:30:00.000Z' }), now)).toBe(false)
    expect(recheckDue(state({ rechecked_at: '2026-12-01T10:59:00.000Z' }), now)).toBe(true)
  })

  test('nothing due gives no start', () => {
    expect(forwardStart(state({ ...computed, rechecked_at: now.toISOString() }), now)).toBeUndefined()
    expect(
      forwardStart(state({ rechecked_at: now.toISOString(), watermark: '2026-06-01T00:00:00.000Z' }), now),
    ).toBeUndefined()
  })

  test('starts at the watermark or 48 hours back, whichever is earlier', () => {
    const recent = state({
      ...computed,
      rechecked_at: now.toISOString(),
      watermark: '2026-12-01T09:00:00.000Z',
    })
    expect(forwardStart(recent, now)).toEqual(at('2026-12-01T09:00:00Z'))
    expect(forwardStart({ ...recent, rechecked_at: undefined }, now)).toEqual(at('2026-11-29T12:00:00Z'))
    expect(forwardStart({ ...recent, watermark: '2026-06-01T00:00:00.000Z' }, now)).toEqual(
      at('2026-06-01T00:00:00Z'),
    )
  })

  test('never before the computed range, and never at or after now', () => {
    const early = state({
      ...computed,
      rechecked_at: now.toISOString(),
      watermark: '2025-06-01T00:00:00.000Z',
    })
    expect(forwardStart(early, now)).toEqual(at('2026-01-01T00:00:00Z'))
    expect(forwardStart({ ...early, watermark: '2026-12-02T00:00:00.000Z' }, now)).toBeUndefined()
  })
})

describe('settleChunk', () => {
  const chunkEnd = at('2026-07-01T00:00:00Z')
  const running = state({
    computed_from: '2026-01-01T00:00:00.000Z',
    dirty_rev: 5,
    watermark: '2026-06-01T00:00:00.000Z',
  })

  test('without a mark meanwhile, the watermark moves to the chunk end', () => {
    expect(settleChunk(running, 5, chunkEnd, now)).toEqual({
      next: chunkEnd,
      state: { ...running, watermark: chunkEnd.toISOString() },
    })
  })

  test('at now, the watermark is cleared', () => {
    expect(settleChunk(running, 5, now, now)).toEqual({
      next: undefined,
      state: { ...running, watermark: undefined },
    })
  })

  test('a mark meanwhile inside the chunk is kept and the pass goes back to it', () => {
    const marked = { ...running, dirty_rev: 6, watermark: '2026-06-15T00:00:00.000Z' }
    expect(settleChunk(marked, 5, chunkEnd, now)).toEqual({ next: at('2026-06-15T00:00:00Z'), state: marked })
    expect(settleChunk(marked, 5, now, now)).toEqual({ next: at('2026-06-15T00:00:00Z'), state: marked })
  })

  test('a mark meanwhile before the computed range goes back to the range start', () => {
    const marked = { ...running, dirty_rev: 6, watermark: '2025-01-01T00:00:00.000Z' }
    expect(settleChunk(marked, 5, chunkEnd, now).next).toEqual(at('2026-01-01T00:00:00Z'))
  })

  test('a mark meanwhile after the chunk is not passed', () => {
    const marked = { ...running, dirty_rev: 6, watermark: '2026-08-01T00:00:00.000Z' }
    expect(settleChunk(marked, 5, chunkEnd, now)).toEqual({
      next: chunkEnd,
      state: { ...marked, watermark: chunkEnd.toISOString() },
    })
  })
})

describe('the backward fill', () => {
  const computedFrom = '2026-06-01T00:00:00.000Z'
  const filling = state({ computed_from: computedFrom, dirty_rev: 2 })

  test('chunks of 28 days stop at the earliest workout', () => {
    expect(nextFillChunk(filling, at('2020-01-01T00:00:00Z'))).toEqual({
      end: at(computedFrom),
      start: new Date(at(computedFrom).getTime() - CHUNK_MS),
    })
    expect(nextFillChunk(filling, at('2026-05-20T08:00:00Z'))).toEqual({
      end: at(computedFrom),
      start: at('2026-05-20T08:00:00Z'),
    })
  })

  test('nothing is left when the range reaches the earliest workout, there is none, or it is complete', () => {
    expect(nextFillChunk(filling, at(computedFrom))).toBeUndefined()
    expect(nextFillChunk(filling, undefined)).toBeUndefined()
    expect(nextFillChunk({ ...filling, complete: true }, at('2020-01-01T00:00:00Z'))).toBeUndefined()
  })

  test('a written chunk lowers the range, and completes it at the earliest workout', () => {
    const earliest = at('2026-05-20T08:00:00Z')
    const middle = { end: at(computedFrom), start: at('2026-05-25T00:00:00Z') }
    expect(withFilled(filling, middle, earliest, 2)).toEqual({
      ...filling,
      computed_from: '2026-05-25T00:00:00.000Z',
    })
    const last = { end: at(computedFrom), start: earliest }
    expect(withFilled(filling, last, earliest, 2)).toEqual({
      ...filling,
      complete: true,
      computed_from: earliest.toISOString(),
    })
  })

  test('a range moved by another run is left alone', () => {
    const moved = { ...filling, computed_from: '2026-05-01T00:00:00.000Z' }
    expect(
      withFilled(moved, { end: at(computedFrom), start: at('2026-05-04T00:00:00Z') }, undefined, 2),
    ).toBe(moved)
    expect(withFillComplete(moved, computedFrom, 2)).toBe(moved)
  })

  test('a mark before the range meanwhile keeps it open', () => {
    const earliest = at('2026-05-20T08:00:00Z')
    const marked = { ...filling, dirty_rev: 3, watermark: '2026-01-01T00:00:00.000Z' }
    expect(
      withFilled(marked, { end: at(computedFrom), start: earliest }, earliest, 2).complete,
    ).toBeUndefined()
    expect(withFillComplete(marked, computedFrom, 2)).toBe(marked)
    expect(withFillComplete(filling, computedFrom, 2)).toEqual({ ...filling, complete: true })
  })
})
