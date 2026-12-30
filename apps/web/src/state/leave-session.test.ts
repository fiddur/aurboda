import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isEmbedded } from '../embed'
import { auth, logout, storedAuth } from './auth'
import { leaveEndedSession } from './leave-session'
import { periodDataKey } from './periodDataCache'

vi.mock('../embed', () => ({ isEmbedded: vi.fn() }))
vi.mock('./auth', () => ({ auth: { value: {} }, logout: vi.fn(), storedAuth: vi.fn() }))

const location = { assign: vi.fn(), pathname: '', reload: vi.fn(), search: '?tab=a&b=c' }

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
const alice = { token: 'ended', user: 'alice' }
let storage = memoryStorage([])

beforeEach(() => {
  storage = memoryStorage([
    [kept, '{}'],
    ['other', 'stays'],
  ])
  vi.stubGlobal('window', { location })
  vi.stubGlobal('sessionStorage', storage)
  location.pathname = '/settings'
  auth.value = alice
  vi.mocked(isEmbedded).mockReturnValue(false)
  vi.mocked(storedAuth).mockReturnValue(alice)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

describe('leaveEndedSession', () => {
  it.each(['/settings', '/blog'])(
    'loads %s again with the other session the browser holds, without what the tab kept',
    (pathname) => {
      location.pathname = pathname
      vi.mocked(storedAuth).mockReturnValue({ token: 'bobs', user: 'bob' })
      leaveEndedSession()
      expect(location.reload).toHaveBeenCalledOnce()
      expect(location.assign).not.toHaveBeenCalled()
      expect(logout).not.toHaveBeenCalled()
      expect(storage.getItem(kept)).toBeNull()
      expect(storage.getItem('other')).toBe('stays')
    },
  )

  it('knows the ended session when the tab has taken over a newer one since', () => {
    const newer = { token: 'newer', user: 'alice' }
    auth.value = newer
    vi.mocked(storedAuth).mockReturnValue(newer)
    leaveEndedSession('ended')
    expect(location.reload).toHaveBeenCalledOnce()
    expect(logout).not.toHaveBeenCalled()
  })

  it.each([
    ['the ended session', alice],
    ['no session', {}],
  ])('signs out and goes to the login page when the browser holds %s', (_case, saved) => {
    vi.mocked(storedAuth).mockReturnValue(saved)
    leaveEndedSession()
    expect(logout).toHaveBeenCalledOnce()
    expect(location.assign).toHaveBeenCalledWith('/login?signed_out=1&next=%2Fsettings%3Ftab%3Da%26b%3Dc')
    expect(location.reload).not.toHaveBeenCalled()
  })

  it.each(['/blog', '/u/carol/week'])('signs out and loads %s again, which needs no session', (pathname) => {
    location.pathname = pathname
    leaveEndedSession()
    expect(logout).toHaveBeenCalledOnce()
    expect(location.reload).toHaveBeenCalledOnce()
    expect(location.assign).not.toHaveBeenCalled()
  })

  it("goes to the login page from the account's own dashboard, which others may not see", () => {
    vi.mocked(logout).mockImplementationOnce(() => {
      auth.value = {}
    })
    location.pathname = '/u/alice/week'
    leaveEndedSession()
    expect(location.assign).toHaveBeenCalledWith(
      '/login?signed_out=1&next=%2Fu%2Falice%2Fweek%3Ftab%3Da%26b%3Dc',
    )
    expect(location.reload).not.toHaveBeenCalled()
  })

  it.each([
    ['the ended session', alice],
    ['another one', { token: 'bobs', user: 'bob' }],
  ])('leaves the page of an emailed link alone when the browser holds %s', (_case, saved) => {
    vi.mocked(storedAuth).mockReturnValue(saved)
    location.pathname = '/verify-email'
    leaveEndedSession()
    expect(logout).not.toHaveBeenCalled()
    expect(location.reload).not.toHaveBeenCalled()
    expect(location.assign).not.toHaveBeenCalled()
  })

  it('only signs out a page in the app, which would get the same session again', () => {
    vi.mocked(isEmbedded).mockReturnValue(true)
    location.pathname = '/blog'
    leaveEndedSession()
    expect(logout).toHaveBeenCalledOnce()
    expect(location.reload).not.toHaveBeenCalled()
    expect(location.assign).not.toHaveBeenCalled()
  })
})
