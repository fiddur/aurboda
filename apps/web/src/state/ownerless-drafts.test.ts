// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

// Node's own localStorage, which is off, hides the one of jsdom.
vi.hoisted(() => {
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
})
vi.mock('./auth', () => ({ auth: { value: {} } }))

import { LIVE_DRAFT_KEY, LOG_DRAFT_KEY, readLiveDraft, readLogDraft } from '../pages/Strength/draftStorage'
import { accountStorageFor } from './account-storage'
import { claimOwnerlessDrafts, OWNERLESS_KEYS } from './ownerless-drafts'
import { readWhenModes } from './whenMemory'

const WHEN_KEY = 'aurboda.add.whenModes'

const setsOf = (count: number, reps = 5) => Array.from({ length: count }, () => ({ exercise: 'Squat', reps }))
const block = (id: string, sets: number, reps?: number) => ({
  exercise: 'Squat',
  id,
  planned: [],
  sets: setsOf(sets, reps),
})
const kept = (draft: object) => JSON.stringify({ draft, version: 1 })
const live = (sets: number, extra: object = {}) =>
  kept({
    blocks: [block('b1', sets)],
    rev: sets,
    saved_rev: 0,
    start_time: '2026-12-29T17:00:00.000Z',
    ...(sets > 0 ? { last_set_at: `2026-12-29T17:0${sets}:00.000Z` } : {}),
    ...extra,
  })
const form = (exercises: number, reps?: number) =>
  kept({
    blocks: Array.from({ length: exercises }, (_, i) => block(`b${i}`, 1, reps)),
    date: '2026-12-28',
    minutes: '45',
    time: '17:00',
  })

const aliceHas = (key: string) => localStorage.getItem(`${key}.alice`)

beforeEach(() => localStorage.clear())

describe('claimOwnerlessDrafts', () => {
  it('hands what older versions kept to the first account that is seen, and the next one nothing', () => {
    localStorage.setItem(LIVE_DRAFT_KEY, live(2))
    localStorage.setItem(LOG_DRAFT_KEY, form(1))
    localStorage.setItem(WHEN_KEY, '{"coffee":"moment"}')
    localStorage.setItem('other', 'x')
    claimOwnerlessDrafts('alice')
    claimOwnerlessDrafts('bob')

    const alice = accountStorageFor(localStorage, 'alice')
    expect(readLiveDraft(alice)?.blocks[0].sets).toHaveLength(2)
    expect(readLogDraft(alice)?.blocks).toHaveLength(1)
    expect([...readWhenModes(alice)]).toEqual([['coffee', 'moment']])
    expect(Object.keys(localStorage).sort()).toEqual([
      `${WHEN_KEY}.alice`,
      `${LIVE_DRAFT_KEY}.alice`,
      `${LOG_DRAFT_KEY}.alice`,
      'other',
    ])
  })

  it.each([
    ['a session with sets logged since', LIVE_DRAFT_KEY, live(2), live(4)],
    ['a session with a set changed since', LIVE_DRAFT_KEY, live(2), live(2, { rev: 3 })],
    ['a later session', LIVE_DRAFT_KEY, live(4), live(1, { start_time: '2026-12-30T17:00:00.000Z' })],
    ['a form with more in it', LOG_DRAFT_KEY, form(1), form(3)],
    ['a form with an entry changed since', LOG_DRAFT_KEY, form(1), form(1, 8)],
    ['a form, when the own one is empty', LOG_DRAFT_KEY, form(0), form(1)],
    ['a session, when the own one cannot be read', LIVE_DRAFT_KEY, '{', live(1)],
    ['the When choices', WHEN_KEY, '{"coffee":"now"}', '{"coffee":"moment"}'],
  ])(
    'takes what a tab of the older version wrote after the first time: %s',
    (_case, key, claimed, writtenSince) => {
      localStorage.setItem(key, claimed)
      claimOwnerlessDrafts('alice')
      localStorage.setItem(key, writtenSince)
      claimOwnerlessDrafts('alice')
      expect(aliceHas(key)).toBe(writtenSince)
      expect(localStorage.getItem(key)).toBeNull()
    },
  )

  it.each([
    ['more sets of the same session', LIVE_DRAFT_KEY, live(4), live(2)],
    ['the same sets with a later change', LIVE_DRAFT_KEY, live(2, { rev: 5 }), live(2)],
    ['a later session', LIVE_DRAFT_KEY, live(1, { start_time: '2026-12-30T17:00:00.000Z' }), live(4)],
    [
      'any set, before a session without one',
      LIVE_DRAFT_KEY,
      live(1),
      live(0, { start_time: '2027-01-01T00:00:00.000Z' }),
    ],
    ['a form with more in it', LOG_DRAFT_KEY, form(3), form(2)],
    ['a session, when the other cannot be read', LIVE_DRAFT_KEY, live(1), 'null'],
  ])("leaves the account's own copy when it has come further: %s", (_case, key, own, found) => {
    localStorage.setItem(`${key}.alice`, own)
    localStorage.setItem(key, found)
    claimOwnerlessDrafts('alice')
    expect(aliceHas(key)).toBe(own)
    expect(localStorage.getItem(key)).toBeNull()
  })

  it('knows the keys the older versions used', () => {
    expect(Object.keys(OWNERLESS_KEYS)).toEqual([LIVE_DRAFT_KEY, LOG_DRAFT_KEY, WHEN_KEY])
  })

  it('loses nothing when storage is full, and does not throw', () => {
    localStorage.setItem(LIVE_DRAFT_KEY, live(1))
    const full: Pick<Storage, 'getItem' | 'removeItem' | 'setItem'> = {
      getItem: (key) => localStorage.getItem(key),
      removeItem: vi.fn(),
      setItem: () => {
        throw new Error('quota')
      },
    }
    expect(() => claimOwnerlessDrafts('alice', full as Storage)).not.toThrow()
    expect(full.removeItem).not.toHaveBeenCalled()
  })
})
