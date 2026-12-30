import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as LeaveSession from './leave-session'

import { isEmbedded } from '../embed'
import { mayLeave, setLeaveGuard } from '../leaveGuard'
import { auth, dropPageSession, logout, storedAuth } from './auth'
import { periodDataKey } from './periodDataCache'
import { forgetBrowserPush } from './push-signout'

vi.mock('../embed', () => ({ isEmbedded: vi.fn() }))
vi.mock('../leaveGuard', () => ({ mayLeave: vi.fn(), setLeaveGuard: vi.fn() }))
vi.mock('./auth', () => ({
  auth: { value: {} },
  dropPageSession: vi.fn(),
  logout: vi.fn(),
  storedAuth: vi.fn(),
}))
vi.mock('./push-signout', () => ({ forgetBrowserPush: vi.fn() }))

const PUSH_WAIT_MS = 3000
const addEventListener = vi.fn()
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
let page: typeof LeaveSession
const leaveEndedSession = (ended?: string) => page.leaveEndedSession(ended)
const signOut = (to?: string) => page.signOut(to)

beforeEach(async () => {
  storage = memoryStorage([
    [kept, '{}'],
    ['other', 'stays'],
  ])
  vi.stubGlobal('window', { addEventListener, location })
  vi.stubGlobal('sessionStorage', storage)
  location.pathname = '/settings'
  auth.value = alice
  vi.mocked(isEmbedded).mockReturnValue(false)
  vi.mocked(storedAuth).mockReturnValue(alice)
  vi.mocked(logout).mockImplementation(() => {
    auth.value = {}
  })
  vi.mocked(forgetBrowserPush).mockResolvedValue()
  vi.resetModules()
  page = await import('./leave-session')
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

  it('leaves a page only the account can see for the login page', async () => {
    location.pathname = '/u/alice/week'
    await signOut()
    expect(location.assign).toHaveBeenCalledExactlyOnceWith('/login')
    expect(location.reload).not.toHaveBeenCalled()
  })

  it.each(['/recover', '/signup/oidc'])(
    'only signs out on %s, whose link the person may be about to use',
    async (pathname) => {
      location.pathname = pathname
      await signOut()
      expect(logout).toHaveBeenCalledOnce()
      expect(forgetBrowserPush).toHaveBeenCalledExactlyOnceWith('ended')
      expect(location.assign).not.toHaveBeenCalled()
      expect(location.reload).not.toHaveBeenCalled()
    },
  )

  it.each(['/blog', '/recover'])('goes from %s where it is told to', async (pathname) => {
    location.pathname = pathname
    await signOut('/login?next=%2Fblog')
    expect(location.assign).toHaveBeenCalledExactlyOnceWith('/login?next=%2Fblog')
  })

  it('signs out at once, but leaves only when push is off for this browser, or after a few seconds', async () => {
    vi.useFakeTimers()
    let pushIsOff: () => void = () => undefined
    vi.mocked(forgetBrowserPush).mockReturnValueOnce(new Promise<void>((resolve) => (pushIsOff = resolve)))
    const first = signOut()
    expect(logout).toHaveBeenCalledOnce()
    expect(forgetBrowserPush).toHaveBeenCalledExactlyOnceWith('ended')
    await vi.advanceTimersByTimeAsync(PUSH_WAIT_MS - 1)
    expect(location.assign).not.toHaveBeenCalled()
    pushIsOff()
    await first
    expect(location.assign).toHaveBeenCalledOnce()

    auth.value = alice
    vi.mocked(forgetBrowserPush).mockReturnValueOnce(new Promise<void>(() => undefined))
    const second = signOut()
    await vi.advanceTimersByTimeAsync(PUSH_WAIT_MS)
    await second
    expect(location.assign).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })

  it('leaves also when push could not be taken off', async () => {
    vi.mocked(forgetBrowserPush).mockRejectedValueOnce(new Error('push service'))
    await signOut()
    expect(location.assign).toHaveBeenCalledOnce()
  })

  it('drops the question a page asks before it is left: the session is gone already', async () => {
    await signOut()
    expect(setLeaveGuard).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('only signs out a page in the app, which would get the same session again', async () => {
    vi.mocked(isEmbedded).mockReturnValue(true)
    await signOut('/')
    expect(logout).toHaveBeenCalledOnce()
    expect(location.assign).not.toHaveBeenCalled()
    expect(location.reload).not.toHaveBeenCalled()
  })
})

describe('signOutFromMenu', () => {
  const event = { preventDefault: vi.fn() } as unknown as Event

  it('asks before it signs out when the page has something unsaved', async () => {
    vi.mocked(mayLeave).mockReturnValueOnce(false)
    page.signOutFromMenu(event)
    expect(event.preventDefault).toHaveBeenCalledOnce()
    expect(logout).not.toHaveBeenCalled()

    vi.mocked(mayLeave).mockReturnValueOnce(true)
    page.signOutFromMenu(event)
    expect(logout).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(location.assign).toHaveBeenCalledOnce())
  })
})

describe('reloadStaleRestoredPages', () => {
  const bob = { token: 'bobs', user: 'bob' }
  const comesBack = (persisted: boolean) => {
    const [type, shown] = addEventListener.mock.calls[0]
    expect(type).toBe('pageshow')
    shown({ persisted })
  }

  it.each([
    ['another account', bob],
    ['no account', {}],
  ])('acts for nobody when the browser holds %s by now, and loads the page again', (_case, held) => {
    page.reloadStaleRestoredPages()
    vi.mocked(storedAuth).mockReturnValue(held)
    comesBack(true)
    expect(dropPageSession).toHaveBeenCalledOnce()
    expect(logout).not.toHaveBeenCalled()
    expect(auth.value).toBe(alice)
    expect(location.reload).toHaveBeenCalledOnce()
    expect(setLeaveGuard).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('loads it again too when it comes back before that was done', () => {
    page.reloadStaleRestoredPages()
    vi.mocked(storedAuth).mockReturnValue({})
    vi.mocked(dropPageSession).mockImplementationOnce(() => void (auth.value = {}))
    comesBack(true)
    comesBack(true)
    expect(location.reload).toHaveBeenCalledTimes(2)
  })

  it('leaves a page alone that is new, or whose account is still signed in', () => {
    page.reloadStaleRestoredPages()
    vi.mocked(storedAuth).mockReturnValue({ token: 'renewed', user: 'alice' })
    comesBack(true)
    vi.mocked(storedAuth).mockReturnValue(bob)
    comesBack(false)
    expect(dropPageSession).not.toHaveBeenCalled()
    expect(location.reload).not.toHaveBeenCalled()
  })

  it.each([
    ['logging out', () => page.signOut()],
    ['an ended session', () => page.leaveEndedSession()],
  ])('loads a page again that was left by %s, whoever is signed in', async (_case, leave) => {
    page.reloadStaleRestoredPages()
    await leave()
    expect(location.assign).toHaveBeenCalledOnce()
    vi.mocked(storedAuth).mockReturnValue({})
    comesBack(true)
    expect(location.reload).toHaveBeenCalledOnce()
  })

  it('does nothing in the app, which keeps the session itself', () => {
    vi.mocked(isEmbedded).mockReturnValue(true)
    page.reloadStaleRestoredPages()
    expect(addEventListener).not.toHaveBeenCalled()
  })
})
