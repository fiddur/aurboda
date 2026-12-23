import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { keyedDebouncer } from './keyed-debouncer.ts'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('keyedDebouncer', () => {
  it('runs a key once after its burst settles, with the latest value by default', () => {
    const run = vi.fn()
    const debouncer = keyedDebouncer<number>({ maxWaitMs: 60_000, ms: 5000, run })
    debouncer.schedule('a', 1)
    vi.advanceTimersByTime(4000)
    debouncer.schedule('a', 2)
    debouncer.schedule('b', 3)
    vi.advanceTimersByTime(4999)
    expect(run).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenCalledWith('a', 2)
    expect(run).toHaveBeenCalledWith('b', 3)
    expect(run).toHaveBeenCalledTimes(2)
  })

  it('merges the values of a burst', () => {
    const run = vi.fn()
    const debouncer = keyedDebouncer<number[]>({
      maxWaitMs: 60_000,
      merge: (a, b) => [...a, ...b],
      ms: 5000,
      run,
    })
    debouncer.schedule('a', [1])
    debouncer.schedule('a', [2])
    vi.advanceTimersByTime(5000)
    expect(run).toHaveBeenCalledWith('a', [1, 2])
  })

  it('runs by the max wait however long the burst lasts', () => {
    const run = vi.fn()
    const debouncer = keyedDebouncer<number>({ maxWaitMs: 10_000, ms: 5000, run })
    for (let i = 0; i < 5; i++) {
      debouncer.schedule('a', i)
      vi.advanceTimersByTime(3000)
    }
    expect(run).toHaveBeenCalledTimes(1)
    expect(run).toHaveBeenCalledWith('a', 3)
  })

  it('keeps the minimum interval between two runs of a key', () => {
    const run = vi.fn()
    const debouncer = keyedDebouncer<number>({ maxWaitMs: 60_000, minIntervalMs: 60_000, ms: 5000, run })
    debouncer.schedule('a', 1)
    vi.advanceTimersByTime(5000)
    debouncer.schedule('a', 2)
    vi.advanceTimersByTime(59_999)
    expect(run).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1)
    expect(run).toHaveBeenLastCalledWith('a', 2)
  })

  it('clear drops every pending run', () => {
    const run = vi.fn()
    const debouncer = keyedDebouncer<number>({ maxWaitMs: 60_000, ms: 5000, run })
    debouncer.schedule('a', 1)
    debouncer.clear()
    vi.advanceTimersByTime(60_000)
    expect(run).not.toHaveBeenCalled()
  })
})
