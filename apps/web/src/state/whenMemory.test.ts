import { beforeEach, describe, expect, it } from 'vitest'

import type { AccountStorage } from './account-storage'

import { readWhenModes, rememberWhenMode, whenModeFor } from './whenMemory'

const KEY = 'aurboda.add.whenModes'

const stored = new Map<string, string>()

const storage: AccountStorage = {
  getItem: (key) => stored.get(key) ?? null,
  removeItem: (key) => void stored.delete(key),
  setItem: (key, value) => void stored.set(key, value),
}

beforeEach(() => stored.clear())

describe('the remembered When choices', () => {
  it('are kept per activity type, the last one used', () => {
    rememberWhenMode('coffee', 'earlier', storage)
    rememberWhenMode('meditation', 'now', storage)
    rememberWhenMode('coffee', 'moment', storage)
    expect([...readWhenModes(storage)]).toEqual([
      ['coffee', 'moment'],
      ['meditation', 'now'],
    ])
  })

  it('are empty when nothing or something else is stored', () => {
    expect(readWhenModes(storage).size).toBe(0)
    for (const content of ['{', 'null', '3', '"now"', '["later"]']) {
      storage.setItem(KEY, content)
      expect(readWhenModes(storage).size).toBe(0)
    }
  })

  it('leave out a mode that does not exist', () => {
    storage.setItem(KEY, '{"coffee":"moment","run":"later","walk":7}')
    expect([...readWhenModes(storage)]).toEqual([['coffee', 'moment']])
  })

  it('are empty when the browser gives no storage', () => {
    const refuse = () => {
      throw new Error('Storage is off')
    }
    for (const none of [undefined, { getItem: refuse, removeItem: refuse, setItem: refuse }]) {
      expect(() => rememberWhenMode('coffee', 'moment', none)).not.toThrow()
      expect(readWhenModes(none).size).toBe(0)
    }
  })
})

describe('whenModeFor', () => {
  it('is the mode last used for the type, else Starting now', () => {
    const modes = new Map([['coffee', 'moment']] as const)
    expect(whenModeFor('coffee', modes)).toBe('moment')
    expect(whenModeFor('run', modes)).toBe('now')
    expect(whenModeFor('constructor', readWhenModes(storage))).toBe('now')
  })
})
