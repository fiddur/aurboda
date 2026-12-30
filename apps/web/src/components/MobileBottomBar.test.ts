// @vitest-environment jsdom
import { h, render } from 'preact'
import { LocationProvider, useLocation } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token' as string | undefined, user: 'maja' } },
  embedded: false,
  menu: { hidden: [] as string[], loaded: true, loading: false, pinned: [] as string[] },
  sheetGone: false,
}))
vi.mock('../state/auth', () => ({
  auth: mocks.auth,
  ensureStatusLoaded: vi.fn(),
  logout: vi.fn(),
  signupMode: { value: 'closed' },
}))
vi.mock('../embed', () => ({ isEmbedded: () => mocks.embedded }))
vi.mock('./NotificationBell', () => ({ NotificationBellLink: () => null }))
vi.mock('./useMenuSettings', () => ({ useMenuSettings: () => mocks.menu }))
vi.mock('./QuickCapture', () => ({
  get QuickCapture() {
    if (mocks.sheetGone) throw new Error('404')
    return ({ onClose }: { onClose: () => void }) =>
      h('div', { class: 'capture' }, h('button', { onClick: onClose }, 'Close'))
  },
}))

import { Header } from './Header'
import { MobileBottomBar } from './MobileBottomBar'

let root: HTMLElement
let go: (url: string) => void
const App = () => {
  go = useLocation().route
  return [h(Header, {}), h(MobileBottomBar, {})]
}

const flush = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)))
const open = async (url: string) => {
  window.history.pushState(null, '', url)
  await act(() => render(h(LocationProvider, {}, h(App, {})), root))
}
const bar = () => root.querySelector('nav.bottom-bar')
const slots = () => [...(bar()?.children ?? [])]
const label = (el: Element) => el.querySelector('.bottom-bar-label')?.textContent ?? ''
const button = (name: string) =>
  slots().find((el): el is HTMLButtonElement => el.tagName === 'BUTTON' && label(el) === name)
const current = () =>
  slots()
    .filter((el) => el.getAttribute('aria-current') === 'page')
    .map(label)

beforeEach(() => {
  window.scrollTo = vi.fn()
  root = document.createElement('div')
  document.body.append(root)
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  mocks.auth.value = { token: 'token', user: 'maja' }
  mocks.embedded = false
  mocks.sheetGone = false
  mocks.menu = { hidden: [], loaded: true, loading: false, pinned: [] }
})

describe('the bottom bar', () => {
  it('has Home, the Timeline, Add, a page of yours and Menu', async () => {
    mocks.menu.pinned = ['/goals']
    await open('/')
    expect(bar()?.getAttribute('aria-label')).toBe('Quick navigation')
    expect(slots().map((el) => [label(el), el.getAttribute('href')])).toEqual([
      ['Home', '/'],
      ['Timeline', '/timeline'],
      ['Add', null],
      ['Goals', '/goals'],
      ['Menu', null],
    ])
  })

  it('marks the current page, a page below it included', async () => {
    mocks.menu.pinned = ['/meals']
    await open('/')
    expect(current()).toEqual(['Home'])
    await act(() => go('/meals/m1'))
    expect(current()).toEqual(['Meals'])
    await act(() => go('/people'))
    expect(current()).toEqual([])
  })

  it('leaves out a slot nothing is left for', async () => {
    mocks.menu.hidden = ['/strength', '/meals', '/feed']
    await open('/')
    expect(slots().map(label)).toEqual(['Home', 'Timeline', 'Add', 'Menu'])
  })

  it('keeps the page slots empty until the settings say which pages they are', async () => {
    mocks.menu.loading = true
    await open('/')
    expect(slots().map(label)).toEqual(['Home', '', 'Add', '', 'Menu'])
  })

  it('is not there embedded, signed out or in a workout under way', async () => {
    mocks.embedded = true
    await open('/')
    expect(bar()).toBeNull()
    mocks.embedded = false
    await act(() => go('/strength/session/s1'))
    expect(bar()).toBeNull()
    await act(() => go('/strength'))
    expect(bar()).not.toBeNull()
    await act(() => render(null, root))
    mocks.auth.value.token = undefined
    await open('/people')
    expect(bar()).toBeNull()
  })
})

describe('its buttons', () => {
  it('open and close the sheet from Add', async () => {
    await open('/')
    expect(root.querySelector('.capture')).toBeNull()
    await act(() => button('Add')?.click())
    await vi.waitFor(async () => {
      await flush()
      expect(root.querySelector('.capture')).not.toBeNull()
    })
    expect(button('Add')?.getAttribute('aria-expanded')).toBe('true')
    await act(() => root.querySelector<HTMLButtonElement>('.capture button')?.click())
    expect(root.querySelector('.capture')).toBeNull()
  })

  it('keep the sheet for as long as the account is the same, and give the next one a sheet of its own', async () => {
    await open('/verify-email')
    await act(() => button('Add')?.click())
    await vi.waitFor(async () => {
      await flush()
      expect(root.querySelector('.capture')).not.toBeNull()
    })
    const signedIn = async (auth: { token: string; user: string }) => {
      mocks.auth.value = auth
      await open('/verify-email')
    }
    await signedIn({ token: 'renewed', user: 'maja' })
    expect(root.querySelector('.capture')).not.toBeNull()
    await signedIn({ token: 'other', user: 'nils' })
    expect(bar()).not.toBeNull()
    expect(root.querySelector('.capture')).toBeNull()
  })

  it('open the Add page when the sheet cannot be fetched', async () => {
    mocks.sheetGone = true
    await open('/people')
    await act(() => button('Add')?.click())
    await flush()
    expect(root.querySelector('.capture')).toBeNull()
    expect(window.location.pathname).toBe('/add')
  })

  it('toggle the drawer from Menu, with ☰ telling the same', async () => {
    await open('/')
    const expanded = () => [
      button('Menu')?.getAttribute('aria-expanded'),
      root.querySelector('.hamburger-btn')?.getAttribute('aria-expanded'),
      String(root.querySelector('.nav-drawer')?.classList.contains('open')),
    ]
    expect(expanded()).toEqual(['false', 'false', 'false'])
    await act(() => button('Menu')?.click())
    expect(expanded()).toEqual(['true', 'true', 'true'])
    await act(() => button('Menu')?.click())
    expect(expanded()).toEqual(['false', 'false', 'false'])
    await act(() => button('Menu')?.click())
    await act(() => go('/people'))
    expect(expanded()).toEqual(['false', 'false', 'false'])
  })
})
