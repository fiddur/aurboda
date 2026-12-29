import { describe, expect, it, vi } from 'vitest'

import { accountStorageFor, forgetAccountStorage } from './account-storage'

vi.mock('./auth', () => ({ auth: { value: {} } }))

const memory = (initial: Record<string, string> = {}): Storage => {
  const map = new Map(Object.entries(initial))
  return {
    clear: () => map.clear(),
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
    removeItem: (key) => void map.delete(key),
    setItem: (key, value) => void map.set(key, value),
  }
}
const contents = (storage: Storage) =>
  Object.fromEntries(
    Array.from({ length: storage.length }, (_, i) => storage.key(i)!).map((key) => [
      key,
      storage.getItem(key),
    ]),
  )

describe('accountStorageFor', () => {
  it('keeps one account from what another left in the same browser', () => {
    const storage = memory()
    accountStorageFor(storage, 'alice')?.setItem('draft', 'hers')
    expect(accountStorageFor(storage, 'alice')?.getItem('draft')).toBe('hers')
    expect(accountStorageFor(storage, 'bob')?.getItem('draft')).toBeNull()
    accountStorageFor(storage, 'bob')?.removeItem('draft')
    expect(contents(storage)).toEqual({ 'draft.alice': 'hers' })
  })

  it('keeps nothing without an account or without storage', () => {
    expect(accountStorageFor(memory(), undefined)).toBeUndefined()
    expect(accountStorageFor(undefined, 'alice')).toBeUndefined()
  })
})

describe('forgetAccountStorage', () => {
  it('removes what one account kept, and nothing else', () => {
    const storage = memory({
      'aurboda.journal.draft.new.alice': 'text',
      'aurboda.journal.draft.new.malice': 'other text',
      'aurboda_strength_live.alice': 'sets',
      'aurboda_strength_live.bob': 'sets',
      'sidebar-collapsed': '1',
    })
    forgetAccountStorage('alice', storage)
    expect(Object.keys(contents(storage)).sort()).toEqual([
      'aurboda.journal.draft.new.malice',
      'aurboda_strength_live.bob',
      'sidebar-collapsed',
    ])
  })
})
