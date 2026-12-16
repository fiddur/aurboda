import { describe, expect, it, vi } from 'vitest'

import { type KeepAwakeEnv, keepScreenAwake } from './keepAwake'

const fakeDoc = (visibilityState = 'visible') => {
  const listeners = new Set<() => void>()
  return {
    addEventListener: (_type: 'visibilitychange', fn: () => void) => listeners.add(fn),
    fire: () => listeners.forEach((fn) => fn()),
    listeners,
    removeEventListener: (_type: 'visibilitychange', fn: () => void) => listeners.delete(fn),
    visibilityState,
  }
}

const fakeWakeLock = () => {
  const release = vi.fn(async () => undefined)
  const request = vi.fn(async (_type: 'screen') => ({ release }))
  return { release, request }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('keepScreenAwake', () => {
  it('prefers the app bridge and clears it on cleanup', () => {
    const set = vi.fn()
    const wakeLock = fakeWakeLock()
    const doc = fakeDoc()
    const stop = keepScreenAwake({ bridge: { set }, doc, wakeLock })

    expect(set.mock.calls).toEqual([[true]])
    expect(wakeLock.request).not.toHaveBeenCalled()
    expect(doc.listeners.size).toBe(0)

    stop()
    expect(set.mock.calls).toEqual([[true], [false]])
  })

  it('falls back to the wake lock, asks again when the page is shown, and releases it', async () => {
    const wakeLock = fakeWakeLock()
    const doc = fakeDoc()
    const stop = keepScreenAwake({ doc, wakeLock })
    await flush()
    expect(wakeLock.request).toHaveBeenCalledWith('screen')

    doc.fire()
    await flush()
    expect(wakeLock.request).toHaveBeenCalledTimes(2)

    stop()
    await flush()
    expect(doc.listeners.size).toBe(0)
    expect(wakeLock.release).toHaveBeenCalled()
  })

  it('asks for no wake lock while the page is hidden', async () => {
    const wakeLock = fakeWakeLock()
    const stop = keepScreenAwake({ doc: fakeDoc('hidden'), wakeLock })
    await flush()
    expect(wakeLock.request).not.toHaveBeenCalled()
    stop()
  })

  it('releases a wake lock granted after cleanup', async () => {
    const wakeLock = fakeWakeLock()
    const stop = keepScreenAwake({ doc: fakeDoc(), wakeLock })
    stop()
    await flush()
    expect(wakeLock.release).toHaveBeenCalledTimes(1)
  })

  it('does nothing without a bridge or a wake lock', () => {
    const doc = fakeDoc()
    const env: KeepAwakeEnv = { doc }
    const stop = keepScreenAwake(env)
    expect(doc.listeners.size).toBe(0)
    expect(() => stop()).not.toThrow()
  })
})
