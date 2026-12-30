// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  // Node's own localStorage, which is off, hides the one of jsdom.
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
  return { auth: { value: {} as { token?: string } } }
})
vi.mock('../../state/api', () => ({ apiErrorMessage: vi.fn(), fetchOidcProviders: async () => [] }))
vi.mock('../../state/auth', () => ({
  auth: mocks.auth,
  emailEnabled: { value: false },
  ensureStatusLoaded: vi.fn(),
  signupAllowed: { value: false },
}))
vi.mock('./usePasskeyAutofill', () => ({ usePasskeyAutofill: () => ({ restart: vi.fn() }) }))

import { Login } from './index'

const root = document.createElement('div')
const open = async (url: string) => {
  history.replaceState(null, '', url)
  const page = h(LocationProvider, {}, h(Login, {}))
  await act(() => render(h(QueryClientProvider, { client: new QueryClient() }, page), root))
}
const at = () => window.location.pathname + window.location.search
afterEach(() => act(() => render(null, root)))

describe('the login page', () => {
  it.each([
    ['/login?next=%2Fjournal%3Fx%3D1', '/journal?x=1'],
    ['/login?signed_out=1&next=%2Fsettings', '/settings'],
    ['/login?next=%2Flogin', '/'],
    ['/login', '/'],
  ])('goes on from %s to %s when someone is signed in', async (url, next) => {
    mocks.auth.value = { token: 'session' }
    await open(url)
    expect(at()).toBe(next)
  })

  it('stays as it is for a visitor', async () => {
    mocks.auth.value = {}
    await open('/login?next=%2Fjournal')
    expect(at()).toBe('/login?next=%2Fjournal')
    expect(root.querySelector('h1')?.textContent).toBe('Log in')
  })
})
