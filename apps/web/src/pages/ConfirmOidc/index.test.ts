// @vitest-environment jsdom
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const auth: { value: { token?: string; user?: string } } = { value: {} }
  return {
    auth,
    exchangeOidcCode: vi.fn(),
    fetchConfirmation: vi.fn(),
    startOidcConfirm: vi.fn(),
    storedAuth: () => auth.value,
  }
})
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/api/confirmation', () => mocks)
vi.mock('../../state/auth', () => mocks)

import { DONE, NEW_TAB_TEXTS, SAME_TAB_TEXTS } from './confirm-oidc'
import { ConfirmOidc } from './index'

const PROVIDER_URL = 'https://provider.example/authorize'
const VERIFIER = 'aurboda_oidc_verifier'
const NEXT = 'aurboda_login_next'
const ANSWERED = 'aurboda_confirm_answered'

const root = document.createElement('div')
const close = vi.fn()
const replace = vi.fn()

const memoryStorage = () => {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    items,
    removeItem: (key: string) => void items.delete(key),
    setItem: (key: string, value: string) => void items.set(key, value),
  }
}
const tab = memoryStorage()
const browser = memoryStorage()

/** The page as it is loaded at `address`: a reload when that is where it was. */
const open = async (address: string) => {
  render(null, root)
  history.replaceState(null, '', address)
  act(() => render(h(LocationProvider, null, h(ConfirmOidc, null)), root))
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
}
const reload = () => open(window.location.pathname + window.location.search + window.location.hash)
const says = (role: string) => root.querySelector(`[role=${role}]`)?.textContent
const back = () => root.querySelector('a')

beforeEach(() => {
  mocks.auth.value = { token: 'old', user: 'alice' }
  mocks.exchangeOidcCode.mockResolvedValue({ is_admin: false, token: 'new', username: 'alice' })
  mocks.fetchConfirmation.mockResolvedValue({
    providers: [{ display_name: 'Google', id: 'google', login_hint: 'alice@example.org' }],
  })
  mocks.startOidcConfirm.mockImplementation(async () => {
    browser.setItem(VERIFIER, 'verifier')
    return PROVIDER_URL
  })
  vi.stubGlobal('close', close)
  vi.stubGlobal('localStorage', browser)
  vi.stubGlobal('sessionStorage', tab)
  // jsdom goes nowhere, and lets nobody watch its own `replace`.
  const { location } = window
  vi.stubGlobal(
    'location',
    new Proxy({} as Location, {
      get: (_, name) => (name === 'replace' ? replace : Reflect.get(location, name, location)),
    }),
  )
  document.body.append(root)
})
afterEach(() => {
  render(null, root)
  root.remove()
  window.opener = null
  vi.unstubAllGlobals()
  vi.resetAllMocks()
  tab.items.clear()
  browser.items.clear()
})

it('says where it goes', async () => {
  mocks.startOidcConfirm.mockReturnValue(new Promise(() => {}))
  await open('/confirm/oidc?provider=google&prompt=a')
  expect(says('status')).toBe('Taking you to Google…')
  expect(back()).toBeNull()
})

describe('in the tab that the prompt opened', () => {
  const START = '/confirm/oidc?provider=google&prompt=a'

  it('goes on to the provider, in the place of this page, without a way into the tab with the prompt', async () => {
    window.opener = window
    await open(START)
    expect(replace).toHaveBeenCalledExactlyOnceWith(PROVIDER_URL)
    expect(window.opener).toBeNull()
  })

  it('stores the session, closes the tab, and says that it is done where a tab cannot close itself', async () => {
    await open(START)
    await open('/confirm/oidc#code=abc')
    expect(mocks.exchangeOidcCode).toHaveBeenCalledExactlyOnceWith('abc', 'verifier')
    expect(mocks.auth.value).toEqual({ is_admin: false, token: 'new', user: 'alice' })
    expect(close).toHaveBeenCalledTimes(1)
    expect(says('status')).toBe(DONE)
    expect(window.location.hash).toBe('')
  })

  it('says whose prompt it answers before the session is there', async () => {
    const answeredAsStored: unknown[] = []
    let value: object = { token: 'old', user: 'alice' }
    Object.defineProperty(mocks.auth, 'value', {
      configurable: true,
      get: () => value,
      set: (session: object) => {
        answeredAsStored.push(browser.getItem(ANSWERED))
        value = session
      },
    })
    await open(START)
    expect(browser.getItem(ANSWERED)).toBeNull()
    await open('/confirm/oidc#code=abc')
    Object.defineProperty(mocks.auth, 'value', { configurable: true, value, writable: true })
    expect(answeredAsStored).toEqual(['a'])
  })

  it('answers no prompt when the sign-in is of another account, and leaves session and tab alone', async () => {
    mocks.exchangeOidcCode.mockResolvedValue({ token: 'new', username: 'bob' })
    await open(START)
    await open('/confirm/oidc#code=abc')
    expect(says('alert')).toBe(NEW_TAB_TEXTS.otherAccount('bob'))
    expect(back()).toBeNull()
    expect(mocks.auth.value).toEqual({ token: 'old', user: 'alice' })
    expect(browser.getItem(ANSWERED)).toBeNull()
    expect(close).not.toHaveBeenCalled()
  })

  it('knows nothing of what the tab that opened it kept', async () => {
    await open('/confirm/oidc?provider=google&here=1')
    await open(START)
    await open('/confirm/oidc?oidc_error=not_linked')
    expect(says('alert')).toBe(NEW_TAB_TEXTS.notLinked)
    expect(back()).toBeNull()
  })
})

describe('in the tab of the prompt itself', () => {
  const START = '/confirm/oidc?provider=google&here=1'
  const PAGE = '/settings?tab=2#tokens'
  const start = async () => {
    browser.setItem(NEXT, PAGE)
    await open(START)
  }

  it('goes on to the provider, and keeps the page that opened this tab', async () => {
    window.opener = window
    await start()
    expect(replace).toHaveBeenCalledExactlyOnceWith(PROVIDER_URL)
    expect(window.opener).toBe(window)
  })

  it('goes back to the page of the prompt when it is done, and answers none', async () => {
    await open('/confirm/oidc?provider=google&prompt=a')
    await start()
    await open('/confirm/oidc#code=abc')
    expect(mocks.auth.value.token).toBe('new')
    expect(close).not.toHaveBeenCalled()
    expect(window.location.href).toMatch(/\/settings\?tab=2#tokens$/)
    expect([...tab.items, ...browser.items]).toEqual([])
  })

  it('leads back after a refusal, also when the page is loaded again, until the link is used', async () => {
    await start()
    await open('/confirm/oidc?oidc_error=not_linked')
    expect(says('alert')).toBe(SAME_TAB_TEXTS.notLinked)
    expect(back()?.getAttribute('href')).toBe(PAGE)
    await reload()
    expect(says('alert')).toBe(SAME_TAB_TEXTS.notLinked)
    expect(back()?.getAttribute('href')).toBe(PAGE)
    act(() => back()?.click())
    expect(window.location.href).toMatch(/\/settings\?tab=2#tokens$/)
    await open('/confirm/oidc?oidc_error=not_linked')
    expect(back()).toBeNull()
  })

  it('leads back after a code that was not taken, also when the page is loaded again', async () => {
    mocks.exchangeOidcCode.mockResolvedValue({ token: 'new', username: 'bob' })
    await start()
    await open('/confirm/oidc#code=abc')
    expect(says('alert')).toBe(SAME_TAB_TEXTS.otherAccount('bob'))
    await reload()
    expect(says('alert')).toBe(SAME_TAB_TEXTS.notStartedHere)
    expect(back()?.getAttribute('href')).toBe(PAGE)
  })

  it('leads back when the provider cannot be started', async () => {
    mocks.fetchConfirmation.mockResolvedValue({ providers: [] })
    await start()
    expect(says('alert')).toBe(SAME_TAB_TEXTS.notLinked)
    expect(back()?.getAttribute('href')).toBe(PAGE)
    expect(replace).not.toHaveBeenCalled()
  })

  it('leads to the start page when the prompt was there', async () => {
    await open(START)
    await open('/confirm/oidc?oidc_error=not_linked')
    expect(back()?.getAttribute('href')).toBe('/')
  })
})

it('says so when the address asks for nothing', async () => {
  await open('/confirm/oidc')
  expect(says('alert')).toBe(NEW_TAB_TEXTS.notStartedHere)
  expect(mocks.fetchConfirmation).not.toHaveBeenCalled()
})
