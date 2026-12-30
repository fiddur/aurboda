import axios, { AxiosError, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as AccountEmail from './api/account-email'
import type * as Sessions from './api/sessions'
import type * as Auth from './auth'
import type * as LeaveSession from './leave-session'

import { createConfirmRetry } from './confirm'
import { createSessionRenewal } from './session-renewal'

vi.mock('axios', async (importOriginal) => {
  const actual = await importOriginal<{ default: typeof axios }>()
  return { ...actual, default: { ...actual.default, delete: vi.fn(), get: vi.fn(), post: vi.fn() } }
})
vi.mock('../config', () => ({ API_URL: 'http://api.test' }))
vi.mock('../embed', () => ({
  initialAuth: (_embedded: boolean, _native: null, saved: string | null) => JSON.parse(saved ?? '{}'),
  isEmbedded: () => false,
  readNativeAuth: () => null,
}))
vi.mock('./push-signout', () => ({ forgetBrowserPush: async () => undefined }))

type Page = typeof AccountEmail & typeof Auth & typeof LeaveSession & typeof Sessions
interface Tab {
  heard: ((event: { key: string }) => void)[]
  loads: string[]
  location: { assign: (to: string) => void; pathname: string; reload: () => void; search: string }
  page: Page
}

// One browser: every tab has the modules of its page to itself, and hears what another one stores.
const stored = new Map<string, string>()
const writers: Tab[] = []
let tabs: Tab[] = []
let acting: Tab

const inTab = async (tab: Tab, act: (page: Page) => unknown): Promise<void> => {
  acting = tab
  await act(tab.page)
}

const tellOthers = (key: string) => {
  const writer = acting
  for (const tab of tabs) {
    if (tab === writer) continue
    acting = tab
    tab.heard.forEach((hear) => hear({ key }))
  }
  acting = writer
}

const openTab = async (pathname: string): Promise<Tab> => {
  const loads: string[] = []
  const location = {
    assign: (to: string) => void loads.push(to),
    pathname,
    reload: () => void loads.push('again'),
    search: '',
  }
  const tab: Tab = { heard: [], loads, location, page: {} as Page }
  acting = tab
  vi.resetModules()
  const parts = await Promise.all([
    import('./auth'),
    import('./leave-session'),
    import('./api/sessions'),
    import('./api/account-email'),
  ])
  tab.page = Object.assign({}, ...parts) as Page
  tab.page.followOtherTabs()
  tabs.push(tab)
  return tab
}

const alice = { is_admin: false, token: 'a1', token_renewed_at: 0, user: 'alice' }
const bob = { is_admin: false, token: 'b1', user: 'bob' }
const inBrowser = () => stored.get('auth') ?? ''

beforeEach(() => {
  vi.stubGlobal('window', {
    addEventListener: (type: string, listener: Tab['heard'][number]) => {
      if (type === 'storage') acting.heard.push(listener)
    },
    get location() {
      return acting.location
    },
  })
  vi.stubGlobal('document', { addEventListener: () => undefined })
  vi.stubGlobal('sessionStorage', { key: () => null, length: 0 })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stored.get(key) ?? null,
    key: () => null,
    length: 0,
    setItem: (key: string, value: string) => {
      writers.push(acting)
      if (stored.get(key) === value) return
      stored.set(key, value)
      tellOthers(key)
    },
  })
  tabs = []
  writers.length = 0
  stored.set('auth', JSON.stringify(alice))
  for (const request of [axios.delete, axios.post]) {
    vi.mocked(request)
      .mockReset()
      .mockResolvedValue({ data: { token: 'a2' } })
  }
})
afterEach(() => vi.unstubAllGlobals())

const renew = ({ auth, renewSessionToken, storedAuth }: Page) =>
  createSessionRenewal({
    current: () => auth.value,
    embedded: () => false,
    now: Date.now,
    request: renewSessionToken,
    store: (state) => void (auth.value = state),
    stored: storedAuth,
  })()

const confirm = ({ auth, storedAuth }: Page) => {
  const refused = {
    data: { code: 'confirm_required' },
    status: 403,
  } as AxiosResponse
  const config = {
    confirm_user: 'alice',
    headers: new axios.AxiosHeaders({ Authorization: 'Bearer a1' }),
  } as InternalAxiosRequestConfig
  return createConfirmRetry({
    ask: async () => ({ ...alice, confirmed_for: 'prompt', token: 'a2' }),
    current: () => auth.value,
    embedded: () => false,
    handBackToApp: () => undefined,
    resend: async () => refused,
    store: (state) => void (auth.value = state),
    stored: storedAuth,
  })(new AxiosError('Refused', 'ERR_BAD_REQUEST', config, null, refused))
}

describe('the other tabs of a browser', () => {
  it.each<[string, string | undefined]>([
    ['a session', JSON.stringify(alice)],
    ['nobody', '{}'],
    ['an ended session', '{"session_ended":true}'],
    ['nothing yet', undefined],
  ])('store nothing by being opened when the browser holds %s', async (_case, held) => {
    if (held === undefined) stored.delete('auth')
    else stored.set('auth', held)
    for (const pathname of ['/settings', '/login', '/recover']) await openTab(pathname)
    expect(writers).toEqual([])
    expect(stored.get('auth')).toBe(held)
  })

  it.each<[string, (page: Page) => Promise<unknown> | null]>([
    ['the daily renewal', renew],
    ['a confirmation', confirm],
    ['a password change', (page) => page.changeMyPassword({ current_password: 'a', new_password: 'b' })],
    ['a password removal', (page) => page.removeMyPassword({ current_password: 'a' })],
    ['signing out everywhere', (page) => page.signOutEverywhere()],
  ])('stay as they are after %s, which goes on with the same account', async (_case, act) => {
    const [first, ...others] = [
      await openTab('/settings'),
      await openTab('/journal'),
      await openTab('/recover'),
      await openTab('/blog'),
    ]
    const before = others.map(({ page }) => page.auth.value)
    await inTab(first, act)
    expect(JSON.parse(inBrowser())).toMatchObject({ token: 'a2', user: 'alice' })
    expect(writers).toEqual([first])
    others.forEach(({ loads, page }, index) => {
      expect(page.auth.value).toBe(before[index])
      expect(loads).toEqual([])
    })
  })

  it('sign out with the one that does, and leave what is stored to it', async () => {
    const [first, other] = [await openTab('/settings'), await openTab('/journal')]
    await inTab(first, (page) => page.signOut())
    expect(inBrowser()).toBe('{}')
    expect(other.page.auth.value).toEqual({})
    expect([first.loads, other.loads]).toEqual([['/login'], ['/login']])
    expect(writers).toEqual([first])
  })

  it('come back to their own pages when a session ended by itself, and the next sign-in takes its place whole', async () => {
    const [first, other] = [await openTab('/settings'), await openTab('/journal')]
    await inTab(first, (page) => page.leaveEndedSession())
    expect(inBrowser()).toBe('{"session_ended":true}')
    expect(first.loads).toEqual(['/login?signed_out=1&next=%2Fsettings'])
    expect(other.loads).toEqual(['/login?signed_out=1&next=%2Fjournal'])

    const login = await openTab('/login')
    expect(login.page.auth.value.token).toBeUndefined()
    expect(login.page.auth.value.user).toBeUndefined()
    vi.mocked(axios.post).mockResolvedValueOnce({ data: { is_admin: false, token: 'b1' } })
    await inTab(login, (page) => page.login('bob', 'b'))
    expect(JSON.parse(inBrowser())).toEqual(bob)
  })

  it('go on from the login page as whoever signed in, also with a sign-in of their own under way', async () => {
    stored.set('auth', '{}')
    const [first, other] = [await openTab('/login'), await openTab('/login')]
    let answer: (response: object) => void = () => undefined
    vi.mocked(axios.post).mockReturnValueOnce(new Promise((resolve) => (answer = resolve)))
    const underWay = inTab(other, (page) => page.login('alice', 'a'))
    vi.mocked(axios.post).mockResolvedValueOnce({ data: { is_admin: false, token: 'b1' } })
    await inTab(first, (page) => page.login('bob', 'b'))
    expect(other.loads).toEqual(['again'])
    answer({ data: { token: 'a1' } })
    await inTab(other, () => underWay)
    expect(JSON.parse(inBrowser())).toEqual(bob)
    expect(writers).toEqual([first])
    expect(first.loads).toEqual([])
  })

  it('go on in place on a page that opens once, whose own sign-in then counts for all', async () => {
    const [first, link] = [await openTab('/settings'), await openTab('/recover')]
    await inTab(first, (page) => page.signOut())
    expect(link.page.auth.value).toEqual({})
    expect(writers).toEqual([first])

    const settings = await openTab('/login')
    await inTab(link, (page) => void (page.auth.value = bob))
    expect(JSON.parse(inBrowser())).toEqual(bob)
    expect(link.loads).toEqual([])
    expect(settings.loads).toEqual(['again'])
  })
})
