// @vitest-environment jsdom
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'session', user: 'alice' } },
  deleteMyAccount: vi.fn(),
  forgetAccountStorage: vi.fn(),
  signOut: vi.fn(),
}))
vi.mock('../state/account-storage', () => mocks)
vi.mock('../state/api', () => ({ ...mocks, apiErrorMessage: (_: unknown, fallback: string) => fallback }))
vi.mock('../state/auth', () => mocks)
vi.mock('../state/leave-session', () => mocks)

import { DeleteAccountSettings } from './DeleteAccountSettings'

const root = document.createElement('div')
const button = (label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label)!
const deleteIt = async () => {
  act(() => render(h(LocationProvider, null, h(DeleteAccountSettings, null)), root))
  act(() => button('Delete account').click())
  const input = root.querySelector('input')!
  input.value = 'alice'
  act(() => void input.dispatchEvent(new Event('input', { bubbles: true })))
  await act(async () => button('Delete permanently').click())
}

beforeEach(() => document.body.append(root))
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

it('forgets what the browser kept for a deleted account, and signs out', async () => {
  mocks.deleteMyAccount.mockResolvedValueOnce(undefined)
  await deleteIt()
  expect(mocks.forgetAccountStorage).toHaveBeenCalledExactlyOnceWith('alice')
  expect(mocks.signOut).toHaveBeenCalledExactlyOnceWith('/')
})

it('keeps both when the account could not be deleted', async () => {
  mocks.deleteMyAccount.mockRejectedValueOnce(new Error('500'))
  await deleteIt()
  expect(root.textContent).toContain('Deletion failed')
  expect(mocks.forgetAccountStorage).not.toHaveBeenCalled()
  expect(mocks.signOut).not.toHaveBeenCalled()
})
