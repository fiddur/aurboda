// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { is_admin: false, token: 'token', user: 'maja' } },
  ensureStatusLoaded: vi.fn(),
  fetchUserSettings: vi.fn(),
  signOutFromMenu: vi.fn(),
  signupMode: { value: 'closed' },
  updateUserSettings: vi.fn(),
}))
vi.mock('../state/api', () => mocks)
vi.mock('../state/auth', () => mocks)
vi.mock('../state/leave-session', () => ({ signOutFromMenu: mocks.signOutFromMenu }))
vi.mock('./NotificationBell', () => ({ NotificationBellDropdown: () => null }))

import { Sidebar } from './Sidebar'

const SIX = ['/strength', '/meals', '/feed', '/goals', '/chart', '/data']

let stored: { hidden_pages: string[]; pinned_pages: string[] }
let stash: Record<string, string>
let go: (url: string) => void
let root: HTMLElement
let client: QueryClient

const Page = () => {
  go = useLocation().route
  return null
}

const savedPatches = () => mocks.updateUserSettings.mock.calls.map(([patch]) => patch)
const settle = async () => {
  for (let round = 0; round < 3; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}

const open = async (url: string) => {
  window.history.replaceState(null, '', url)
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(() =>
    render(h(QueryClientProvider, { client }, h(LocationProvider, {}, h(Sidebar, {}), h(Page, {}))), root),
  )
  await settle()
}

const group = () => root.querySelector('[role="group"][aria-label="Pinned pages"]')
const pinnedHrefs = () => [...(group()?.querySelectorAll('a') ?? [])].map((a) => a.getAttribute('href'))
const button = (name: string, within: ParentNode | null = root) =>
  within?.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
const sectionButton = (label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('.sidebar-section-btn')].find((b) =>
    b.textContent?.includes(label),
  )
const click = async (el: HTMLElement | null | undefined) => {
  await act(() => el?.click())
  await settle()
}

beforeEach(() => {
  stash = {}
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => stash[key] ?? null,
    setItem: (key: string, value: string) => void (stash[key] = value),
  })
  stored = { hidden_pages: [], pinned_pages: [] }
  mocks.auth.value.is_admin = false
  mocks.fetchUserSettings.mockReset().mockImplementation(async () => stored)
  mocks.updateUserSettings
    .mockReset()
    .mockImplementation(async (patch: Partial<typeof stored>) => (stored = { ...stored, ...patch }))
  root = document.createElement('div')
  document.body.append(root)
})

// Which sections are open outlives the component, so each test closes its own.
afterEach(async () => {
  for (const el of root.querySelectorAll<HTMLElement>('.sidebar-section-btn[aria-expanded="true"]')) {
    await click(el)
  }
  await act(() => render(null, root))
  root.remove()
  vi.unstubAllGlobals()
})

it('signs out from Log out', async () => {
  await open('/')
  await click([...root.querySelectorAll('a')].find((a) => a.textContent?.includes('Log out')))
  expect(mocks.signOutFromMenu).toHaveBeenCalledOnce()
})

describe('the pinned block of the sidebar', () => {
  it('stands under Home and Add, in the order the pages were pinned, with their icons', async () => {
    stored.pinned_pages = ['/strength', '/admin', '/goals', '/meals', '/no-such-page']
    stored.hidden_pages = ['/goals']
    await open('/')
    expect(pinnedHrefs()).toEqual(['/strength', '/meals'])
    expect(group()?.previousElementSibling?.getAttribute('href')).toBe('/add')
    expect(group()?.querySelector('a')?.textContent).toBe('💪Strength')
    expect(root.querySelectorAll('.sidebar-sub-links a[href="/meals"]')).toHaveLength(1)
    expect(root.querySelector('.sidebar-sub-links a[href="/goals"]')).toBeNull()
    expect(root.querySelector('a button')).toBeNull()
  })

  it('is not there without pins', async () => {
    await open('/')
    expect(group()).toBeNull()
  })

  it('gets a page from the star in its section, saving only the pins', async () => {
    stored.pinned_pages = ['/strength']
    await open('/')
    await click(button('Pin Meals to the top of the menu'))
    expect(savedPatches()).toEqual([{ pinned_pages: ['/strength', '/meals'] }])
    expect(pinnedHrefs()).toEqual(['/strength', '/meals'])
    expect(button('Unpin Meals')).not.toBeNull()
    expect(button('Pin Feed to the top of the menu')).not.toBeNull()
  })

  it('loses a page from its star there', async () => {
    stored.pinned_pages = ['/strength', '/meals']
    await open('/')
    await click(button('Unpin Strength', group()))
    expect(savedPatches()).toEqual([{ pinned_pages: ['/meals'] }])
    expect(pinnedHrefs()).toEqual(['/meals'])
  })

  it('goes back to the stored pins when a save fails', async () => {
    stored.pinned_pages = ['/strength']
    mocks.updateUserSettings.mockRejectedValue(new Error('offline'))
    await open('/')
    await click(button('Pin Meals to the top of the menu'))
    expect(pinnedHrefs()).toEqual(['/strength'])
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Could not save your pinned pages.')
    mocks.updateUserSettings.mockResolvedValue({})
    await click(button('Pin Meals to the top of the menu'))
    expect(root.querySelector('[role="alert"]')).toBeNull()
  })

  it('keeps a new pin when a read from before it answers late', async () => {
    stored.pinned_pages = ['/strength']
    await open('/')
    let answer = (_settings: typeof stored) => {}
    mocks.fetchUserSettings.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)))
    await act(() => void client.invalidateQueries({ queryKey: ['userSettings'] }))
    await click(button('Pin Meals to the top of the menu'))
    answer({ hidden_pages: [], pinned_pages: ['/strength'] })
    await settle()
    expect(pinnedHrefs()).toEqual(['/strength', '/meals'])
    expect(mocks.fetchUserSettings).toHaveBeenCalledTimes(3)
  })

  it('reads the pins again only after the last of two saves, when the first one failed', async () => {
    await open('/')
    let fail = (_error: Error) => {}
    mocks.updateUserSettings.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)))
    await click(button('Pin Meals to the top of the menu'))
    await click(button('Pin Feed to the top of the menu'))
    expect(pinnedHrefs()).toEqual(['/meals', '/feed'])
    fail(new Error('offline'))
    await settle()
    expect(stored.pinned_pages).toEqual(['/meals', '/feed'])
    expect(pinnedHrefs()).toEqual(['/meals', '/feed'])
    expect(mocks.fetchUserSettings).toHaveBeenCalledTimes(2)
  })

  it('takes no seventh page', async () => {
    stored.pinned_pages = SIX
    await open('/')
    const star = button('Pin Places to the top of the menu')
    expect(star?.disabled).toBe(true)
    expect(star?.title).toBe('6 pages are pinned. Unpin one first.')
    expect(button('Unpin Meals')?.disabled).toBe(false)
  })

  it('cannot be changed before the stored pins are known', async () => {
    mocks.fetchUserSettings.mockRejectedValue(new Error('offline'))
    await open('/')
    expect(button('Pin Meals to the top of the menu')?.disabled).toBe(true)
  })

  it('is icon links with a title and no stars in the collapsed rail', async () => {
    stash['sidebar-collapsed'] = '1'
    stored.pinned_pages = ['/strength', '/meals']
    await open('/meals')
    expect(pinnedHrefs()).toEqual(['/strength', '/meals'])
    expect([...(group()?.querySelectorAll('a') ?? [])].map((a) => a.title)).toEqual(['Strength', 'Meals'])
    expect(root.querySelector('.pin-button')).toBeNull()
    expect(root.querySelector('.sidebar-section-btn.active')).toBeNull()
  })
})

describe('the section of a pinned page', () => {
  it('stays closed and unmarked when the page opens; any other page opens its section', async () => {
    stored.pinned_pages = ['/meals']
    await open('/meals')
    expect(sectionButton('Log')?.getAttribute('aria-expanded')).toBe('false')
    expect(sectionButton('Log')?.className).toBe('sidebar-section-btn')
    expect(group()?.querySelector('a')?.className).toBe('sidebar-link active')

    await act(() => go('/strength'))
    await settle()
    expect(sectionButton('Training')?.getAttribute('aria-expanded')).toBe('true')
    await act(() => go('/meals/m1'))
    await settle()
    expect(sectionButton('Log')?.getAttribute('aria-expanded')).toBe('false')
  })

  it('has both links marked while it is open', async () => {
    stored.pinned_pages = ['/meals']
    await open('/meals')
    await click(sectionButton('Log'))
    const active = [...root.querySelectorAll('.sidebar-link.active')].map((a) => a.getAttribute('href'))
    expect(active).toEqual(['/meals', '/meals'])
  })

  it('stays as it is when the current page is unpinned', async () => {
    stored.pinned_pages = ['/meals']
    await open('/meals')
    await click(button('Unpin Meals', group()))
    expect(sectionButton('Log')?.getAttribute('aria-expanded')).toBe('false')
    expect(sectionButton('Log')?.className).toBe('sidebar-section-btn active')
  })

  it('opens when the settings cannot be read', async () => {
    mocks.fetchUserSettings.mockRejectedValue(new Error('offline'))
    await open('/meals')
    expect(sectionButton('Log')?.getAttribute('aria-expanded')).toBe('true')
  })
})

describe('a section left with one page', () => {
  const flat = () => root.querySelector<HTMLAnchorElement>('.sidebar-nav > .sidebar-row a')

  beforeEach(() => {
    stored.hidden_pages = ['/feed', '/challenges']
  })

  it("is that page's link in its place, with a star", async () => {
    await open('/dashboards')
    expect(sectionButton('Sharing')).toBeUndefined()
    expect(flat()?.getAttribute('href')).toBe('/dashboards')
    expect(flat()?.textContent).toBe('🖼️Dashboards')
    expect(flat()?.className).toBe('sidebar-link active')
    expect(flat()?.parentElement?.nextElementSibling).toBe(sectionButton('Setup'))
    await click(button('Pin Dashboards to the top of the menu'))
    expect(pinnedHrefs()).toEqual(['/dashboards'])
    expect(root.querySelectorAll('a[href="/dashboards"]')).toHaveLength(1)
  })

  it('is an icon link without a panel in the collapsed rail', async () => {
    stash['sidebar-collapsed'] = '1'
    await open('/')
    const link = root.querySelector<HTMLAnchorElement>('.sidebar-nav > a[href="/dashboards"]')
    expect(link?.title).toBe('Dashboards')
    expect(sectionButton('Sharing')).toBeUndefined()
    await click(sectionButton('Setup'))
    expect(root.querySelector('.sidebar-flyout-title')?.textContent).toBe('Setup')
  })
})

describe('the customize link', () => {
  const link = () => root.querySelector<HTMLAnchorElement>('a[href="/settings#menu"]')

  it('stands last in the menu, never marked, and says how many pages are hidden', async () => {
    await open('/settings')
    expect(link()?.textContent).toBe('🎛️Customize menu')
    expect(link()?.className).toBe('sidebar-link quiet')
    expect(link()?.nextElementSibling).toBeNull()
    expect(link()?.closest('.sidebar-nav')).not.toBeNull()
  })

  it('counts the hidden pages, the app-only one included, and has the text as title in the rail', async () => {
    stash['sidebar-collapsed'] = '1'
    stored.hidden_pages = ['/meals', '/audit-log', '/no-such-page']
    await open('/')
    expect(link()?.title).toBe('Customize menu (2 hidden)')
  })
})
