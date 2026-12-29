import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { auth, logout, storedAuth } from './auth'
import { leaveEndedSession } from './leave-session'
import { periodDataKey } from './periodDataCache'

vi.mock('./auth', () => ({ auth: { value: {} }, logout: vi.fn(), storedAuth: vi.fn() }))

const location = { assign: vi.fn(), pathname: '/settings', reload: vi.fn(), search: '?tab=a&b=c' }

const memoryStorage = (entries: [string, string][]) => {
  const map = new Map(entries)
  return {
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    get length() {
      return map.size
    },
    removeItem: (key: string) => void map.delete(key),
  }
}

const kept = periodDataKey({
  boardId: 'home',
  granularity: 'week',
  period: null,
  version: '1',
  viewer: 'alice',
})
let storage = memoryStorage([])

beforeEach(() => {
  storage = memoryStorage([
    [kept, '{}'],
    ['other', 'stays'],
  ])
  vi.stubGlobal('window', { location })
  vi.stubGlobal('sessionStorage', storage)
  auth.value = { token: 'ended', user: 'alice' }
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('leaveEndedSession', () => {
  it('loads the page again as the other account the browser holds, without what the tab kept', () => {
    vi.mocked(storedAuth).mockReturnValue({ token: 'bobs', user: 'bob' })
    leaveEndedSession()
    expect(location.reload).toHaveBeenCalledOnce()
    expect(location.assign).not.toHaveBeenCalled()
    expect(logout).not.toHaveBeenCalled()
    expect(storage.getItem(kept)).toBeNull()
    expect(storage.getItem('other')).toBe('stays')
  })

  it.each([
    ['the ended session', { token: 'ended', user: 'alice' }],
    ['no session', {}],
    ['another account without a token', { user: 'bob' }],
  ])('signs out and goes to the login page when the browser holds %s', (_case, saved) => {
    vi.mocked(storedAuth).mockReturnValue(saved)
    leaveEndedSession()
    expect(logout).toHaveBeenCalledOnce()
    expect(location.assign).toHaveBeenCalledWith('/login?signed_out=1&next=%2Fsettings%3Ftab%3Da%26b%3Dc')
    expect(location.reload).not.toHaveBeenCalled()
  })
})
