// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as AuthState from '../../state/auth'

vi.hoisted(() => {
  // Node's own localStorage, which is off, hides the one of jsdom.
  const { jsdom } = globalThis as unknown as { jsdom: { window: Window } }
  vi.stubGlobal('localStorage', jsdom.window.localStorage)
})
vi.mock('../../state/api', () => ({ fetchOidcProviders: async () => [] }))
vi.mock('../../state/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof AuthState>()),
  ensureStatusLoaded: vi.fn(),
  signup: vi.fn(),
}))

import { auth, signup, signupMode } from '../../state/auth'
import { Signup } from './index'

const alice = { is_admin: false, token: 'a1', user: 'alice' }
const CONSENT = '/oauth/authorize?client_id=c&state=s'
const root = document.createElement('div')
const open = async (url: string) => {
  history.replaceState(null, '', url)
  const page = h(LocationProvider, {}, h(Signup, {}))
  await act(() => render(h(QueryClientProvider, { client: new QueryClient() }, page), root))
}
const at = () => window.location.pathname + window.location.search
const press = (label: string) =>
  act(async () => {
    const all = [...root.querySelectorAll<HTMLElement>('a, button')]
    const found = all.find(({ textContent }) => textContent === label)
    if (!found) throw new Error(`No ${label}`)
    found.click()
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
const type = (id: string, value: string) =>
  act(() => {
    const input = root.querySelector<HTMLInputElement>(`#${id}`)
    if (!input) throw new Error(`No ${id}`)
    input.value = value
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })

beforeEach(() => {
  document.body.append(root)
  auth.value = {}
  signupMode.value = 'open'
})
afterEach(() => act(() => render(null, root)))

describe('the sign-up page', () => {
  it.each([
    [`/signup?next=${encodeURIComponent(CONSENT)}`, CONSENT],
    ['/signup?next=%2Fsignup', '/'],
    ['/signup', '/'],
  ])('goes on from %s to %s when someone is signed in', async (url, next) => {
    auth.value = alice
    await open(url)
    expect(at()).toBe(next)
  })

  it('leads a new account on to where it came for', async () => {
    vi.mocked(signup).mockImplementationOnce(async () => {
      auth.value = alice
      return { success: true }
    })
    await open(`/signup?next=${encodeURIComponent(CONSENT)}`)
    await press('Continue without email')
    await press('Use a password instead')
    await type('user', 'alice')
    await type('pass', 'long enough')
    await type('confirmPass', 'long enough')
    await press('Sign Up')
    expect(signup).toHaveBeenCalledOnce()
    expect(at()).toBe(CONSENT)
  })
})
