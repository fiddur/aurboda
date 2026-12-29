// @vitest-environment jsdom
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const auth: { value: { token?: string; user?: string } } = { value: {} }
  return {
    auth,
    exchangeOidcCode: vi.fn(),
    fetchConfirmation: vi.fn(async () => ({
      providers: [{ display_name: 'Google', id: 'google', login_hint: null }],
    })),
    rememberConfirmHere: vi.fn(),
    startOidcConfirm: vi.fn(),
    storedAuth: () => auth.value,
    takeConfirmHere: vi.fn(() => false),
    takeLoginNext: vi.fn((): string | null => null),
    takeOidcVerifier: vi.fn(() => 'verifier'),
  }
})
vi.mock('../../state/api', () => mocks)
vi.mock('../../state/api/confirmation', () => mocks)
vi.mock('../../state/auth', () => mocks)
vi.mock('../../utils/oidc', async (original) => ({ ...(await original<object>()), ...mocks }))

import { DONE, NOT_LINKED, NOT_STARTED_HERE } from './confirm-oidc'
import { ConfirmOidc } from './index'

const root = document.createElement('div')
const close = vi.fn()

const open = async (address: string) => {
  history.replaceState(null, '', address)
  act(() => render(h(LocationProvider, null, h(ConfirmOidc, null)), root))
  await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
}
const says = (role: string) => root.querySelector(`[role=${role}]`)?.textContent

beforeEach(() => {
  mocks.auth.value = { token: 'old', user: 'alice' }
  mocks.exchangeOidcCode.mockResolvedValue({ is_admin: false, token: 'new', username: 'alice' })
  vi.stubGlobal('close', close)
  document.body.append(root)
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

it('says where it goes, and that this tab was opened for it', async () => {
  mocks.startOidcConfirm.mockReturnValue(new Promise(() => {}))
  await open('/confirm/oidc?provider=google')
  expect(says('status')).toBe('Taking you to Google…')
  expect(mocks.rememberConfirmHere).toHaveBeenCalledExactlyOnceWith(false)
  expect(root.querySelector('a')).toBeNull()
})

it('stores the session, closes the tab, and says that it is done where a tab cannot close itself', async () => {
  await open('/confirm/oidc#code=abc')
  expect(mocks.exchangeOidcCode).toHaveBeenCalledExactlyOnceWith('abc', 'verifier')
  expect(mocks.auth.value).toEqual({ is_admin: false, token: 'new', user: 'alice' })
  expect(close).toHaveBeenCalledTimes(1)
  expect(says('status')).toBe(DONE)
  expect(window.location.hash).toBe('')
})

it('goes back to the page the prompt was on when that tab went on itself', async () => {
  mocks.takeConfirmHere.mockReturnValue(true)
  mocks.takeLoginNext.mockReturnValue('/settings?tab=2#tokens')
  await open('/confirm/oidc#code=abc')
  expect(mocks.auth.value.token).toBe('new')
  expect(close).not.toHaveBeenCalled()
  expect(window.location.href).toMatch(/\/settings\?tab=2#tokens$/)
})

it('leaves the session alone, and the tab open, when the sign-in is of another account', async () => {
  mocks.exchangeOidcCode.mockResolvedValue({ token: 'new', username: 'bob' })
  await open('/confirm/oidc#code=abc')
  expect(says('alert')).toBe(
    'That sign-in belongs to the account bob. Close this tab and try again with yours.',
  )
  expect(mocks.auth.value).toEqual({ token: 'old', user: 'alice' })
  expect(close).not.toHaveBeenCalled()
})

it.each([
  ['the tab was opened for it', false, null, null],
  ['the prompt’s own tab went on', true, '/settings', '/settings'],
  ['the prompt was on the start page', true, null, '/'],
])('leads back after a refusal when %s', async (_label, here, next, back) => {
  mocks.takeConfirmHere.mockReturnValue(here)
  mocks.takeLoginNext.mockReturnValue(next)
  await open('/confirm/oidc?oidc_error=not_linked')
  expect(says('alert')).toBe(NOT_LINKED)
  expect(root.querySelector('a')?.getAttribute('href') ?? null).toBe(back)
})

it('says so when the address asks for nothing', async () => {
  await open('/confirm/oidc')
  expect(says('alert')).toBe(NOT_STARTED_HERE)
  expect(mocks.fetchConfirmation).not.toHaveBeenCalled()
})
