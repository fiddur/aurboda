import { describe, expect, it, vi } from 'vitest'

import { LIVE_DRAFT_KEY, LOG_DRAFT_KEY } from '../pages/Strength/draftStorage'
import {
  accountStorageFor,
  claimOwnerlessDrafts,
  forgetAccountStorage,
  OWNERLESS_KEYS,
} from './account-storage'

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

describe('claimOwnerlessDrafts', () => {
  it('knows the keys the strength pages used', () => {
    expect(OWNERLESS_KEYS).toEqual([LIVE_DRAFT_KEY, LOG_DRAFT_KEY])
  })

  it('moves both drafts to the first account that is seen, and gives the next one nothing', () => {
    const storage = memory({ [LIVE_DRAFT_KEY]: 'sets', [LOG_DRAFT_KEY]: 'form', other: 'x' })
    claimOwnerlessDrafts('alice', storage)
    claimOwnerlessDrafts('bob', storage)
    expect(contents(storage)).toEqual({
      [`${LIVE_DRAFT_KEY}.alice`]: 'sets',
      [`${LOG_DRAFT_KEY}.alice`]: 'form',
      other: 'x',
    })
  })

  it("leaves the account's own draft as it is", () => {
    const storage = memory({ [LIVE_DRAFT_KEY]: 'older', [`${LIVE_DRAFT_KEY}.alice`]: 'own' })
    claimOwnerlessDrafts('alice', storage)
    expect(contents(storage)).toEqual({ [`${LIVE_DRAFT_KEY}.alice`]: 'own' })
  })

  it('loses nothing when storage is full, and does not throw', () => {
    const storage = memory({ [LIVE_DRAFT_KEY]: 'sets' })
    storage.setItem = () => {
      throw new Error('quota')
    }
    expect(() => claimOwnerlessDrafts('alice', storage)).not.toThrow()
    expect(contents(storage)).toEqual({ [LIVE_DRAFT_KEY]: 'sets' })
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
