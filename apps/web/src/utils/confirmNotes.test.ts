// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { confirmTab } from './confirmNotes'

const items = new Map<string, string>()

beforeEach(() => {
  vi.stubGlobal('sessionStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    removeItem: (key: string) => void items.delete(key),
    setItem: (key: string, value: string) => void items.set(key, value),
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  items.clear()
})

test('each keeps a value of its own until it is taken away', () => {
  for (const [name, note] of Object.entries(confirmTab)) {
    expect(note.get()).toBeNull()
    note.set(name)
  }
  for (const [name, note] of Object.entries(confirmTab)) expect(note.get()).toBe(name)
  for (const note of Object.values(confirmTab)) note.set(null)
  expect(items.size).toBe(0)
})

test.each(['here', 'prompt'] as const)('%s is nothing where storage is blocked', (name) => {
  const blocked = {
    get: () => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    },
  }
  vi.stubGlobal('window', Object.defineProperties({}, { sessionStorage: blocked }))
  expect(() => confirmTab[name].set('a')).not.toThrow()
  expect(confirmTab[name].get()).toBeNull()
})
