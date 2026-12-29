// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'

import { answeredPrompt, confirmTab } from './confirmNotes'

const NOTES = { answeredPrompt, ...confirmTab }

const memoryStorage = () => {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    items,
    removeItem: (key: string) => void items.delete(key),
    setItem: (key: string, value: string) => void items.set(key, value),
  }
}
const tab = memoryStorage()
const browser = memoryStorage()

beforeEach(() => {
  vi.stubGlobal('sessionStorage', tab)
  vi.stubGlobal('localStorage', browser)
})
afterEach(() => {
  vi.unstubAllGlobals()
  tab.items.clear()
  browser.items.clear()
})

test('each keeps a value of its own until it is taken away', () => {
  for (const [name, note] of Object.entries(NOTES)) {
    expect(note.get()).toBeNull()
    note.set(name)
  }
  for (const [name, note] of Object.entries(NOTES)) expect(note.get()).toBe(name)
  for (const note of Object.values(NOTES)) note.set(null)
  expect([tab.items.size, browser.items.size]).toEqual([0, 0])
})

test('only the prompt that was answered is told to the other tabs', () => {
  confirmTab.here.set('1')
  confirmTab.prompt.set('a')
  expect(browser.items.size).toBe(0)
  answeredPrompt.set('a')
  expect(browser.items.size).toBe(1)
})

test.each(Object.keys(NOTES) as (keyof typeof NOTES)[])('%s is nothing where storage is blocked', (name) => {
  const blocked = {
    get: () => {
      throw new DOMException('The operation is insecure.', 'SecurityError')
    },
  }
  vi.stubGlobal('window', Object.defineProperties({}, { localStorage: blocked, sessionStorage: blocked }))
  expect(() => NOTES[name].set('a')).not.toThrow()
  expect(NOTES[name].get()).toBeNull()
})
