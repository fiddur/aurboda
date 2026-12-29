// @vitest-environment jsdom
import type { ComponentType } from 'preact'

import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const signedIn = async () => ({ is_admin: false, token: 'new', username: 'alice' })
  return {
    auth: { value: {} },
    completeAccountRecovery: vi.fn(signedIn),
    emailEnabled: { value: true },
    ensureStatusLoaded: async () => {},
    exchangeOidcCode: vi.fn(signedIn),
    fetchOidcSignupInfo: async () => ({ suggested_username: 'alice' }),
    oidcSignup: vi.fn(signedIn),
    passwordSignIn: { value: false },
    statusFailed: { value: false },
  }
})
vi.mock('../state/api', () => mocks)
vi.mock('../state/auth', () => mocks)

import { Recover } from './AccountRecovery'
import { LoginOidc, SignupOidc } from './OidcSignIn'

const root = document.createElement('div')

const wait = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))

beforeEach(() => {
  mocks.auth.value = { confirmed_for: 'a', token: 'old', token_renewed_at: 5, user: 'alice' }
  const items = new Map([['aurboda_oidc_verifier', 'verifier']])
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    removeItem: (key: string) => void items.delete(key),
    setItem: (key: string, value: string) => void items.set(key, value),
  })
  document.body.append(root)
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.unstubAllGlobals()
})

it.each<[string, string, ComponentType]>([
  ['a login with a provider', '/login/oidc#code=abc', LoginOidc],
  ['a sign-up with a provider', '/signup/oidc#code=abc', SignupOidc],
  ['a recovery link', '/recover?token=abc', Recover],
])(
  '%s stores its session in the place of the one before, with nothing left of that',
  async (_label, address, page) => {
    history.replaceState(null, '', address)
    act(() => render(h(LocationProvider, null, h(page, null)), root))
    await wait()
    root.querySelector<HTMLButtonElement>('button.primary')?.click()
    await wait()
    expect(mocks.auth.value).toEqual({ is_admin: false, token: 'new', user: 'alice' })
  },
)
