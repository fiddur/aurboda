import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as LeaveSession from './leave-session'

import { isEmbedded } from '../embed'
import { mayLeave, setLeaveGuard } from '../leaveGuard'
import { auth, type AuthState, dropPageSession, logout, storedAuth } from './auth'
import { keptAnswers } from './kept'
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
vi.mock('./kept', () => ({ keptAnswers: { forget: vi.fn() } }))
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
const bob = { token: 'bobs', user: 'bob' }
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
  vi.mocked(keptAnswers.forget).mockResolvedValue()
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
      vi.mocked(storedAuth).mockReturnValue(bob)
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
    expect(logout).toHaveBeenCalledExactlyOnceWith(true)
    expect(keptAnswers.forget).toHaveBeenCalledOnce()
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
    ['another one', bob],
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
    expect(keptAnswers.forget).toHaveBeenCalledOnce()
    expect(location.reload).not.toHaveBeenCalled()
    expect(location.assign).not.toHaveBeenCalled()
  })
})

describe('signOut', () => {
  it('goes to the login page, which does not lead the next account back to where the first one was', async () => {
    await signOut()
    expect(logout).toHaveBeenCalledExactlyOnceWith(false)
    expect(location.assign).toHaveBeenCalledExactlyOnceWith('/login')
    expect(location.reload).not.toHaveBeenCalled()
  })

  it('says that the session ended by itself for a page that sees to the way back', async () => {
    await page.signOut('/login?next=%2Fsettings%2Foidc-link', true)
    expect(logout).toHaveBeenCalledExactlyOnceWith(true)
    expect(location.assign).toHaveBeenCalledExactlyOnceWith('/login?next=%2Fsettings%2Foidc-link')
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

  it('deletes what was kept for when the server cannot be reached, once signed out, and waits for it too', async () => {
    vi.useFakeTimers()
    let deleted: () => void = () => undefined
    vi.mocked(keptAnswers.forget).mockImplementationOnce(() => {
      expect(auth.value).toEqual({})
      return new Promise<void>((resolve) => (deleted = resolve))
    })
    const first = signOut()
    expect(keptAnswers.forget).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(PUSH_WAIT_MS - 1)
    expect(location.assign).not.toHaveBeenCalled()
    deleted()
    await first
    expect(location.assign).toHaveBeenCalledOnce()

    auth.value = alice
    vi.mocked(keptAnswers.forget).mockReturnValueOnce(new Promise<void>(() => undefined))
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

describe('followOtherTabs', () => {
  const ENDED: AuthState = { session_ended: true }
  const HERE = '%3Ftab%3Da%26b%3Dc'
  const tab = { addEventListener: vi.fn(), visibilityState: 'visible' }
  const tell = (target: { addEventListener: typeof addEventListener }, type: string, event = {}) =>
    target.addEventListener.mock.calls.filter(([on]) => on === type).forEach(([, heard]) => heard(event))
  const otherTabStores = (held: AuthState, key: string | null = 'auth') => {
    vi.mocked(storedAuth).mockReturnValue(held)
    tell(window as never, 'storage', { key })
  }
  const loads = () => [
    ...location.assign.mock.calls.map(([to]) => to),
    ...location.reload.mock.calls.map(() => 'again'),
  ]

  beforeEach(() => {
    tab.visibilityState = 'visible'
    vi.stubGlobal('document', tab)
    vi.mocked(dropPageSession).mockImplementation(() => void (auth.value = {}))
    page.followOtherTabs()
  })
  afterEach(() => void vi.mocked(dropPageSession).mockReset())

  it.each<[string, string, AuthState, string]>([
    ['/settings', 'nobody', {}, '/login'],
    ['/settings', 'an ended session', ENDED, `/login?signed_out=1&next=%2Fsettings${HERE}`],
    ['/settings', 'another account', bob, 'again'],
    ['/confirm/oidc', 'nobody', {}, '/login'],
    ['/confirm/oidc', 'an ended session', ENDED, `/login?signed_out=1&next=%2Fconfirm%2Foidc${HERE}`],
    ['/confirm/oidc', 'another account', bob, 'again'],
    ['/', 'nobody', {}, 'again'],
    ['/', 'an ended session', ENDED, `/login?signed_out=1&next=%2F${HERE}`],
    ['/', 'another account', bob, 'again'],
    ['/blog', 'nobody', {}, 'again'],
    ['/blog', 'an ended session', ENDED, 'again'],
    ['/blog', 'another account', bob, 'again'],
    ['/u/carol/week', 'nobody', {}, 'again'],
    ['/u/alice/week', 'nobody', {}, '/login'],
    ['/u/alice/week', 'an ended session', ENDED, `/login?signed_out=1&next=%2Fu%2Falice%2Fweek${HERE}`],
    ['/u/alice/week', 'another account', bob, 'again'],
    ['/oauth/authorize', 'nobody', {}, 'again'],
    ['/oauth/authorize', 'an ended session', ENDED, `/login?signed_out=1&next=%2Foauth%2Fauthorize${HERE}`],
    ['/oauth/authorize', 'another account', bob, 'again'],
  ])('%s gives way when the browser holds %s', (pathname, _case, held, loaded) => {
    location.pathname = pathname
    otherTabStores(held)
    expect(loads()).toEqual([loaded])
    expect(dropPageSession).toHaveBeenCalledOnce()
    expect(setLeaveGuard).toHaveBeenCalledExactlyOnceWith(undefined)
    expect(mayLeave).not.toHaveBeenCalled()
    expect(storage.getItem(kept)).toBeNull()
    expect(storage.getItem('other')).toBe('stays')
    expect(logout).not.toHaveBeenCalled()
    expect(forgetBrowserPush).not.toHaveBeenCalled()
    expect(keptAnswers.forget).not.toHaveBeenCalled()
  })

  it('acts for nobody by the time the page is left', () => {
    location.assign.mockImplementationOnce(() => expect(auth.value).toEqual({}))
    otherTabStores({})
    expect(location.assign).toHaveBeenCalledOnce()
  })

  it.each<[string, AuthState]>([
    ['a renewed token', { ...alice, token: 'renewed', token_renewed_at: 5 }],
    ['a confirmed session', { ...alice, confirmed_for: 'prompt', token: 'confirmed' }],
    ['another admin flag', { ...alice, is_admin: true }],
    ['the same session', { ...alice }],
  ])('changes nothing for %s of the same account, on any page', (_case, held) => {
    for (const pathname of ['/settings', '/', '/blog', '/oauth/authorize', '/recover', '/login']) {
      location.pathname = pathname
      otherTabStores(held)
      tell(tab, 'visibilitychange')
    }
    expect(auth.value).toBe(alice)
    expect(loads()).toEqual([])
    expect(dropPageSession).not.toHaveBeenCalled()
    expect(setLeaveGuard).not.toHaveBeenCalled()
    expect(storage.getItem(kept)).toBe('{}')
  })

  it.each(['/recover-request', '/recover', '/verify-email', '/login/oidc', '/signup/oidc'])(
    'takes any change over in place on %s, which may not load again',
    (pathname) => {
      location.pathname = pathname
      for (const held of [bob, {}, alice, ENDED, bob]) {
        otherTabStores(held)
        expect(auth.value).toBe(held)
      }
      expect(loads()).toEqual([])
      expect(dropPageSession).not.toHaveBeenCalled()
      expect(logout).not.toHaveBeenCalled()
    },
  )

  it('loads the login page of a signed-out tab again, as whoever signed in', () => {
    auth.value = {}
    location.pathname = '/login'
    otherTabStores(ENDED)
    expect(loads()).toEqual([])
    otherTabStores(alice)
    expect(loads()).toEqual(['again'])
    expect(dropPageSession).toHaveBeenCalledOnce()
  })

  it.each(['/', '/blog', '/signup', '/settings'])('leaves a signed-out tab at %s as it is', (pathname) => {
    auth.value = {}
    location.pathname = pathname
    otherTabStores(alice)
    expect(auth.value).toEqual({})
    expect(loads()).toEqual([])
  })

  it('does nothing more in a tab that is on its way out, whatever is stored next', () => {
    location.pathname = '/oauth/authorize'
    otherTabStores({})
    location.pathname = '/login'
    otherTabStores(bob)
    tell(tab, 'visibilitychange')
    location.pathname = '/recover'
    otherTabStores(bob)
    expect(loads()).toEqual(['again'])
    expect(auth.value).toEqual({})
  })

  it('hears of nothing else that is stored, but of everything being cleared', () => {
    otherTabStores({}, 'aurboda.add.whenModes.alice')
    expect(loads()).toEqual([])
    otherTabStores({}, null)
    expect(loads()).toEqual(['/login'])
  })

  const startsWith = (held: AuthState) => {
    vi.mocked(storedAuth).mockReturnValue(held)
    tab.addEventListener.mockClear()
    page.followOtherTabs()
  }
  const show = (visibilityState: 'hidden' | 'visible') => {
    tab.visibilityState = visibilityState
    tell(tab, 'visibilitychange')
  }

  it('looks again when the tab is shown, in case it heard of nothing', () => {
    show('hidden')
    show('visible')
    show('hidden')
    vi.mocked(storedAuth).mockReturnValue({})
    expect(loads()).toEqual([])
    show('visible')
    expect(loads()).toEqual(['/login'])
  })

  it('looks when a tab opened in the background is shown for the first time', () => {
    vi.mocked(storedAuth).mockReturnValue({})
    show('visible')
    expect(loads()).toEqual(['/login'])
  })

  it('looks when a tab is shown that signed in itself and was hidden since', () => {
    startsWith({})
    vi.mocked(storedAuth).mockReturnValue(alice)
    show('hidden')
    vi.mocked(storedAuth).mockReturnValue({})
    show('visible')
    expect(loads()).toEqual(['/login'])
  })

  it('does not act while the tab is hidden, but for what it hears', () => {
    vi.mocked(storedAuth).mockReturnValue({})
    show('hidden')
    expect(loads()).toEqual([])
    otherTabStores({})
    expect(loads()).toEqual(['/login'])
  })

  it('keeps a session the browser could not store when the tab is shown again', () => {
    startsWith({})
    show('hidden')
    show('visible')
    expect(auth.value).toBe(alice)
    expect(loads()).toEqual([])
  })

  it('listens to nothing in the app, which has a session of its own', () => {
    addEventListener.mockClear()
    tab.addEventListener.mockClear()
    vi.mocked(isEmbedded).mockReturnValue(true)
    page.followOtherTabs()
    expect(addEventListener).not.toHaveBeenCalled()
    expect(tab.addEventListener).not.toHaveBeenCalled()
  })
})

describe('reloadStaleRestoredPages', () => {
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
