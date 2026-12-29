import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { clearWhenModes, readWhenModes, rememberWhenMode, whenModeFor } from './whenMemory'

const KEY = 'aurboda.add.whenModes'

const stored = new Map<string, string>()

beforeEach(() => {
  stored.clear()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    removeItem: (key: string) => void stored.delete(key),
    setItem: (key: string, value: string) => void stored.set(key, value),
  })
})
afterEach(() => vi.unstubAllGlobals())

describe('the remembered When choices', () => {
  it('are kept per activity type, the last one used', () => {
    rememberWhenMode('coffee', 'earlier')
    rememberWhenMode('meditation', 'now')
    rememberWhenMode('coffee', 'moment')
    expect([...readWhenModes()]).toEqual([
      ['coffee', 'moment'],
      ['meditation', 'now'],
    ])
  })

  it('are empty when nothing or something else is stored', () => {
    expect(readWhenModes().size).toBe(0)
    for (const content of ['{', 'null', '3', '"now"', '["later"]']) {
      localStorage.setItem(KEY, content)
      expect(readWhenModes().size).toBe(0)
    }
  })

  it('leave out a mode that does not exist', () => {
    localStorage.setItem(KEY, '{"coffee":"moment","run":"later","walk":7}')
    expect([...readWhenModes()]).toEqual([['coffee', 'moment']])
  })

  it('are forgotten when cleared', () => {
    rememberWhenMode('coffee', 'moment')
    clearWhenModes()
    expect(readWhenModes().size).toBe(0)
    expect(stored.size).toBe(0)
  })

  it('are empty when the browser gives no storage', () => {
    const refuse = () => {
      throw new Error('Storage is off')
    }
    vi.stubGlobal('localStorage', { getItem: refuse, removeItem: refuse, setItem: refuse })
    expect(() => rememberWhenMode('coffee', 'moment')).not.toThrow()
    expect(clearWhenModes).not.toThrow()
    expect(readWhenModes().size).toBe(0)
  })
})

describe('whenModeFor', () => {
  it('is the mode last used for the type, else Starting now', () => {
    const modes = new Map([['coffee', 'moment']] as const)
    expect(whenModeFor('coffee', modes)).toBe('moment')
    expect(whenModeFor('run', modes)).toBe('now')
    expect(whenModeFor('constructor', readWhenModes())).toBe('now')
  })
})
