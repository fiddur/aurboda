import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { isEmbedded } from '../embed'
import { setLeaveGuard } from '../leaveGuard'
import { auth, logout, storedAuth } from './auth'
import { leaveEndedSession, PUSH_WAIT_MS, signOut } from './leave-session'
import { periodDataKey } from './periodDataCache'

vi.mock('../embed', () => ({ isEmbedded: vi.fn() }))
vi.mock('../leaveGuard', () => ({ setLeaveGuard: vi.fn() }))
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
    vi.mocked(logout).mockImplementationOnce(async () => {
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

describe('signOut', () => {
  const addEventListener = vi.fn()

  beforeEach(() => vi.stubGlobal('window', { addEventListener, location }))

  it('goes to the login page, which does not lead the next account back to where the first one was', async () => {
    await signOut()
    expect(logout).toHaveBeenCalledOnce()
    expect(location.assign).toHaveBeenCalledExactlyOnceWith('/login')
    expect(location.reload).not.toHaveBeenCalled()
  })

  it.each(['/', '/blog', '/u/carol/week'])('loads %s again, which visitors can see', async (pathname) => {
    location.pathname = pathname
    await signOut()
    expect(location.reload).toHaveBeenCalledOnce()
    expect(location.assign).not.toHaveBeenCalled()
  })

  it.each(['/verify-email', '/u/alice/week'])('leaves %s for the login page', async (pathname) => {
    vi.mocked(logout).mockImplementationOnce(async () => {
      auth.value = {}
    })
    location.pathname = pathname
    await signOut()
    expect(location.assign).toHaveBeenCalledExactlyOnceWith('/login')
    expect(location.reload).not.toHaveBeenCalled()
  })

  it('goes where it is told to', async () => {
    location.pathname = '/blog'
    await signOut('/login?next=%2Fblog')
    expect(location.assign).toHaveBeenCalledExactlyOnceWith('/login?next=%2Fblog')
  })

  it('signs out at once, but leaves only when push is off for this browser, or after a few seconds', async () => {
    vi.useFakeTimers()
    let pushIsOff: () => void = () => undefined
    vi.mocked(logout).mockReturnValueOnce(new Promise<void>((resolve) => (pushIsOff = resolve)))
    const first = signOut()
    expect(logout).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(PUSH_WAIT_MS - 1)
    expect(location.assign).not.toHaveBeenCalled()
    pushIsOff()
    await first
    expect(location.assign).toHaveBeenCalledOnce()

    vi.mocked(logout).mockReturnValueOnce(new Promise<void>(() => undefined))
    const second = signOut()
    await vi.advanceTimersByTimeAsync(PUSH_WAIT_MS)
    await second
    expect(location.assign).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('drops the question a page asks before it is left: the session is gone already', async () => {
    await signOut()
    expect(setLeaveGuard).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('loads the page again when the Back button brings it up as it was', async () => {
    await signOut()
    const [type, shown] = addEventListener.mock.calls[0]
    expect(type).toBe('pageshow')
    shown()
    expect(location.reload).toHaveBeenCalledOnce()
  })

  it('only signs out a page in the app, which would get the same session again', async () => {
    vi.mocked(isEmbedded).mockReturnValue(true)
    await signOut('/')
    expect(logout).toHaveBeenCalledOnce()
    expect(location.assign).not.toHaveBeenCalled()
    expect(location.reload).not.toHaveBeenCalled()
  })
})
