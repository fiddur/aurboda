import { describe, expect, test } from 'vitest'

import { createSessionsValidFrom } from './sessions-valid-from.ts'

const at = (ms: number) => new Date(Date.UTC(2026, 11, 15) + ms)

describe('createSessionsValidFrom', () => {
  test('knows nothing until loaded, then the stored times', async () => {
    const cache = createSessionsValidFrom({
      list: async () => [{ sessions_valid_from: at(0), username: 'ada' }],
    })
    expect(cache.get('ada')).toBeNull()
    await cache.refresh()
    expect(cache.get('ada')).toEqual(at(0))
    expect(cache.get('bob')).toBeNull()
  })

  test('load throws when the stored times cannot be read, so startup fails rather than letting old tokens in', async () => {
    const cache = createSessionsValidFrom({
      list: async () => {
        throw new Error('db down')
      },
    })
    await expect(cache.load()).rejects.toThrow('db down')
  })

  test('load reads the stored times', async () => {
    const cache = createSessionsValidFrom({
      list: async () => [{ sessions_valid_from: at(0), username: 'ada' }],
    })
    await cache.load()
    expect(cache.get('ada')).toEqual(at(0))
  })

  test('a set time is visible at once', () => {
    const cache = createSessionsValidFrom({ list: async () => [] })
    cache.set('ada', at(5))
    expect(cache.get('ada')).toEqual(at(5))
  })

  test('a later local time survives a reload, and a later stored time wins', async () => {
    let stored = at(0)
    const cache = createSessionsValidFrom({
      list: async () => [{ sessions_valid_from: stored, username: 'ada' }],
    })
    cache.set('ada', at(10))
    await cache.refresh()
    expect(cache.get('ada')).toEqual(at(10))
    stored = at(20)
    await cache.refresh()
    expect(cache.get('ada')).toEqual(at(20))
  })

  test('an earlier set never lowers the time', () => {
    const cache = createSessionsValidFrom({ list: async () => [] })
    cache.set('ada', at(10))
    cache.set('ada', at(5))
    expect(cache.get('ada')).toEqual(at(10))
  })

  test('keeps the current map when a reload fails', async () => {
    let fail = false
    const cache = createSessionsValidFrom({
      list: async () => {
        if (fail) throw new Error('db down')
        return [{ sessions_valid_from: at(0), username: 'ada' }]
      },
    })
    await cache.refresh()
    fail = true
    const error = console.error
    console.error = () => {}
    try {
      await cache.refresh()
    } finally {
      console.error = error
    }
    expect(cache.get('ada')).toEqual(at(0))
  })

  test('reloads on the interval until stopped', async () => {
    let tick: (() => void) | undefined
    let cancelled: unknown
    let loads = 0
    const cache = createSessionsValidFrom({
      clearInterval: (handle) => {
        cancelled = handle
      },
      list: async () => {
        loads += 1
        return [{ sessions_valid_from: at(1), username: 'ada' }]
      },
      setInterval: (fn) => {
        tick = fn
        return { id: 1 } as { unref?: () => void }
      },
    })
    const stop = cache.startRefreshing(1000)
    tick?.()
    await Promise.resolve()
    await Promise.resolve()
    expect(loads).toBe(1)
    expect(cache.get('ada')).toEqual(at(1))
    stop()
    expect(cancelled).toEqual({ id: 1 })
  })
})
