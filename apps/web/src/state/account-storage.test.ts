import { describe, expect, it, vi } from 'vitest'

import { LIVE_DRAFT_KEY, LOG_DRAFT_KEY } from '../pages/Strength/draftStorage'
import {
  accountStorageFor,
  claimUnnamedKeys,
  forgetAccountStorage,
  UNNAMED_KEYS,
  UNNAMED_OWNER_KEY,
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

describe('the keys that older versions used without an account', () => {
  it('are the ones of the strength drafts and the When choices', () => {
    expect(UNNAMED_KEYS).toEqual([LIVE_DRAFT_KEY, LOG_DRAFT_KEY, 'aurboda.add.whenModes'])
  })

  it.each(UNNAMED_KEYS)('%s stays that of the first account that is seen, and no other gets it', (key) => {
    const storage = memory({ [key]: 'from before' })
    claimUnnamedKeys('alice', storage)
    claimUnnamedKeys('bob', storage)
    const [alice, bob] = ['alice', 'bob'].map((user) => accountStorageFor(storage, user))
    expect(alice?.getItem(key)).toBe('from before')
    expect(bob?.getItem(key)).toBeNull()

    bob?.setItem(key, 'of bob')
    bob?.removeItem(key)
    bob?.setItem(key, 'of bob again')
    expect(alice?.getItem(key)).toBe('from before')
    expect(bob?.getItem(key)).toBe('of bob again')
  })

  it('are the same for a tab that still runs an older version, whichever of the two writes or clears', () => {
    const storage = memory()
    claimUnnamedKeys('alice', storage)
    const alice = accountStorageFor(storage, 'alice')
    storage.setItem(LIVE_DRAFT_KEY, 'started in the older tab')
    expect(alice?.getItem(LIVE_DRAFT_KEY)).toBe('started in the older tab')
    alice?.setItem(LIVE_DRAFT_KEY, 'went on here')
    expect(storage.getItem(LIVE_DRAFT_KEY)).toBe('went on here')
    storage.removeItem(LIVE_DRAFT_KEY)
    expect(alice?.getItem(LIVE_DRAFT_KEY)).toBeNull()
  })

  it('are the only ones that account has without its name', () => {
    const storage = memory()
    claimUnnamedKeys('alice', storage)
    accountStorageFor(storage, 'alice')?.setItem('another key', 'of alice')
    expect(contents(storage)).toEqual({ 'another key.alice': 'of alice', [UNNAMED_OWNER_KEY]: 'alice' })
  })

  it('wait for the next page load when storage is full', () => {
    const storage = memory()
    storage.setItem = () => {
      throw new Error('quota')
    }
    expect(() => claimUnnamedKeys('alice', storage)).not.toThrow()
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

  it('includes the keys without an account only for the account that has them', () => {
    const storage = memory({ [LIVE_DRAFT_KEY]: 'sets', [`${LIVE_DRAFT_KEY}.bob`]: 'sets of bob' })
    claimUnnamedKeys('alice', storage)
    forgetAccountStorage('bob', storage)
    expect(contents(storage)).toEqual({ [LIVE_DRAFT_KEY]: 'sets', [UNNAMED_OWNER_KEY]: 'alice' })
  })

  it('leaves the account that is seen next the drafts it already has', () => {
    const storage = memory({ [LIVE_DRAFT_KEY]: 'sets', [`${LIVE_DRAFT_KEY}.bob`]: 'sets of bob' })
    claimUnnamedKeys('alice', storage)
    forgetAccountStorage('alice', storage)
    claimUnnamedKeys('bob', storage)
    expect(storage.getItem(LIVE_DRAFT_KEY)).toBeNull()
    expect(accountStorageFor(storage, 'bob')?.getItem(LIVE_DRAFT_KEY)).toBe('sets of bob')
  })
})
