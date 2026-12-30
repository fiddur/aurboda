// @vitest-environment jsdom
import { h, render } from 'preact'
import { lazy, LocationProvider, Route, Router, useLocation, useRoute } from 'preact-iso'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const menu = vi.hoisted(() => ({
  hidden: [] as string[],
  loaded: true,
  loading: false,
  pinned: [] as string[],
}))

vi.mock('../state/auth', () => ({
  auth: { value: { token: 'token', user: 'maja' } },
  ensureStatusLoaded: vi.fn(),
  signupMode: { value: 'closed' },
}))
vi.mock('../state/leave-session', () => ({ signOutFromMenu: vi.fn() }))
vi.mock('./NotificationBell', () => ({ NotificationBellLink: () => h('i', { class: 'bell' }) }))
vi.mock('./useMenuSettings', () => ({ useMenuSettings: () => menu }))

import { resetInAppHistory, useInAppHistory } from '../utils/inAppHistory'
import { usePageTitle } from '../utils/pageTitle'
import { Header } from './Header'

const Meals = () => h('a', { href: '/meals/m1' }, 'Lunch')

let renameMeal: (title: string | undefined) => void
const Meal = () => {
  const [title, setTitle] = useState<string | undefined>()
  renameMeal = setTitle
  usePageTitle(title)
  return h('a', { href: '/people/p1' }, 'Person')
}

const Person = () => {
  const { id } = useRoute().params
  usePageTitle(id === 'p1' ? 'Freja' : undefined)
  return h('p', {}, id)
}

const SharedPage = () => {
  usePageTitle('Step race', '/challenges')
  return h('p', {}, 'race')
}

let openSlow: () => void
const Slow = lazy(
  () =>
    new Promise<() => preact.JSX.Element>((resolve) => {
      openSlow = () => resolve(() => h('p', {}, 'slow'))
    }),
)

let go: (url: string, replace?: boolean) => void
const App = () => {
  go = useLocation().route
  useInAppHistory()
  return [
    h(Header, {}),
    h(Router, null, [
      h(Route, { component: Meals, path: '/meals' }),
      h(Route, { component: Meal, path: '/meals/:id' }),
      h(Route, { component: Person, path: '/people/:id' }),
      h(Route, { component: Slow, path: '/routes/:id' }),
      h(Route, { component: SharedPage, path: '/u/:username/:slug' }),
      h(Route, { component: () => null, default: true }),
    ]),
  ]
}

let root: HTMLElement

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))

const open = async (url: string) => {
  window.history.pushState(null, '', url)
  await act(() => render(h(LocationProvider, {}, h(App, {})), root))
  await flush()
}

const goTo = async (url: string, replace?: boolean) => {
  await act(() => go(url, replace))
  await flush()
}

const back = () => root.querySelector<HTMLAnchorElement>('a.nav-mobile-back')
const title = () => root.querySelector('.nav-mobile-title')?.textContent
const here = () => window.location.pathname + window.location.search

const popped = () => new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }))

/** Presses Back; resolves once the page has changed, by the link or by the browser's history. */
const pressBack = async (init: MouseEventInit = {}): Promise<{ byHistory: boolean }> => {
  const steps = vi.spyOn(window.history, 'back')
  const arrived = popped()
  await act(() => {
    back()?.dispatchEvent(
      new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, ...init }),
    )
  })
  const byHistory = steps.mock.calls.length > 0
  steps.mockRestore()
  if (byHistory) await act(() => arrived.then(() => {}))
  await flush()
  return { byHistory }
}

beforeEach(() => {
  window.scrollTo = vi.fn()
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  resetInAppHistory()
  menu.hidden = []
  menu.pinned = []
})

describe('the back control', () => {
  it('stands before the menu button on a sub-page and takes the place of the logo', async () => {
    await open('/meals/m1')
    const bar = [...root.querySelectorAll('.nav-mobile > *')].map((el) => el.className)
    expect(bar).toEqual(['nav-mobile-back', 'hamburger-btn', 'nav-mobile-title', 'spacer', 'bell'])
    expect(back()?.getAttribute('aria-label')).toBe('Back')
    expect(back()?.getAttribute('href')).toBe('/meals')
  })

  it('is not there on a menu page', async () => {
    await open('/meals?date=2026-11-01')
    expect(back()).toBeNull()
    expect(root.querySelector('.hamburger-btn')).not.toBeNull()
    expect(root.querySelector('.nav-mobile-brand')).not.toBeNull()
    expect(title()).toBe('Meals')
  })

  it('goes to the parent on a direct load', async () => {
    await open('/people/p1')
    expect(await pressBack()).toEqual({ byHistory: false })
    expect(here()).toBe('/people')
  })

  it('goes back after navigating in the app, and to the parent again on the first page', async () => {
    await open('/meals/m1?date=2026-11-01')
    await goTo('/people/p1')
    expect(await pressBack()).toEqual({ byHistory: true })
    expect(here()).toBe('/meals/m1?date=2026-11-01')
    expect(await pressBack()).toEqual({ byHistory: false })
    expect(here()).toBe('/meals')
  })

  it('climbs to the menu page from a page two levels down, opened directly', async () => {
    await open('/meals/m1/add')
    expect(await pressBack()).toEqual({ byHistory: false })
    expect(here()).toBe('/meals/m1')
    expect(window.scrollTo).toHaveBeenLastCalledWith(0, 0)
    expect(await pressBack()).toEqual({ byHistory: false })
    expect(here()).toBe('/meals')
    expect(back()).toBeNull()
  })

  it('climbs past the login page too', async () => {
    await open('/login?next=/meals/m1/add')
    await goTo('/meals/m1/add')
    await pressBack()
    await pressBack()
    expect(here()).toBe('/meals')
  })

  it('goes to the parent the page names, over the one its address gives', async () => {
    await open('/u/maja/step-race')
    expect(title()).toBe('Step race')
    expect(back()?.getAttribute('href')).toBe('/challenges')
  })

  it('does not count a replaced page', async () => {
    await open('/meals/m1')
    await goTo('/people/p1', true)
    expect(await pressBack()).toEqual({ byHistory: false })
    expect(here()).toBe('/people')
  })

  it('does not go back to the login page', async () => {
    await open('/login')
    await goTo('/people/p1')
    expect(await pressBack()).toEqual({ byHistory: false })
    expect(here()).toBe('/people')
  })

  it('leaves a click with a modifier key to the browser', async () => {
    await open('/meals/m1')
    await goTo('/people/p1')
    const stay = (e: Event) => e.preventDefault()
    window.addEventListener('click', stay)
    expect(await pressBack({ ctrlKey: true })).toEqual({ byHistory: false })
    window.removeEventListener('click', stay)
    expect(here()).toBe('/people/p1')
  })

  it("leaves a page's own history state alone", async () => {
    await open('/meals/m1')
    window.history.replaceState({ fromMeal: 'm1' }, '')
    await goTo('/people/p1')
    await pressBack()
    expect(window.history.state).toEqual({ fromMeal: 'm1' })
  })
})

describe('the pinned pages in the phone menu', () => {
  const group = () => root.querySelector('.nav-drawer [role="group"]')

  it('stand under Home and Add in the order they were pinned, with icons and no stars', async () => {
    menu.hidden = ['/goals']
    menu.pinned = ['/strength', '/goals', '/meals']
    await open('/meals')
    expect(group()?.getAttribute('aria-label')).toBe('Pinned pages')
    expect(group()?.previousElementSibling?.getAttribute('href')).toBe('/add')
    const links = [...(group()?.children ?? [])]
    expect(links.map((a) => a.getAttribute('href'))).toEqual(['/strength', '/meals'])
    expect(links.map((a) => a.textContent)).toEqual(['💪Strength', '🍽️Meals'])
    expect(links.map((a) => a.className)).toEqual(['', 'active'])
    expect(root.querySelector('.pin-button')).toBeNull()
    expect(root.querySelector('.drawer-section-toggle.active')).toBeNull()
  })

  it('are no empty block without pins', async () => {
    await open('/meals')
    expect(group()).toBeNull()
  })
})

describe('the sections in the phone menu', () => {
  const customize = () => root.querySelector('.nav-drawer a[href="/settings#menu"]')

  it('are followed by the customize link', async () => {
    await open('/meals')
    expect(customize()?.textContent).toBe('🎛️Customize menu')
    expect(customize()?.previousElementSibling?.id).toBe('drawer-section-setup')
  })

  it('are a direct link where one page is left', async () => {
    menu.hidden = ['/feed', '/challenges']
    await open('/dashboards')
    const link = root.querySelector('.nav-drawer > a[href="/dashboards"]')
    expect(link?.textContent).toBe('🖼️Dashboards')
    expect(link?.className).toBe('active')
    expect(root.querySelector('#drawer-section-sharing')).toBeNull()
    expect(customize()?.textContent).toBe('🎛️Customize menu (2 hidden)')
  })

  it('leave that page out when it shows pinned', async () => {
    menu.hidden = ['/feed', '/challenges']
    menu.pinned = ['/dashboards']
    await open('/')
    expect(root.querySelectorAll('.nav-drawer a[href="/dashboards"]')).toHaveLength(1)
  })
})

describe('the title', () => {
  it("is the page's object once known, and the section until then", async () => {
    await open('/meals/m1')
    expect(title()).toBe('Meals')
    await act(() => renameMeal('Lunch'))
    expect(title()).toBe('Lunch')
    await act(() => renameMeal('Late lunch'))
    expect(title()).toBe('Late lunch')
    await act(() => renameMeal(undefined))
    expect(title()).toBe('Meals')
  })

  it('changes with the page and is dropped on leaving it', async () => {
    await open('/meals/m1')
    await act(() => renameMeal('Lunch'))
    await goTo('/people/p1')
    expect(title()).toBe('Freja')
    await goTo('/people/p2')
    expect(title()).toBe('People')
    await goTo('/people/p1')
    expect(title()).toBe('Freja')
    await goTo('/meals')
    expect(title()).toBe('Meals')
  })

  it('is not carried over to a page that is still loading', async () => {
    await open('/meals/m1')
    await act(() => renameMeal('Lunch'))
    await goTo('/routes/r1')
    await act(() => renameMeal('Late lunch'))
    expect(title()).toBe('Routes')
    await act(() => openSlow())
    await flush()
    expect(title()).toBe('Routes')
  })
})
