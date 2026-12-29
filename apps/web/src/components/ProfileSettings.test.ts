// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({
  fetchMyEmail: vi.fn(async () => ({ email: 'old@example.org', email_enabled: true, verified: true })),
  fetchUserSettings: vi.fn(async () => ({})),
  sendEmailVerification: vi.fn(),
  updateMyEmail: vi.fn(async ({ email }: { email: string | null }) => ({ email, verified: false })),
  updateUserSettings: vi.fn(),
}))
vi.mock('../state/api', () => api)

import { ProfileSettings } from './ProfileSettings'

const root = document.createElement('div')
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))

beforeEach(async () => {
  document.body.append(root)
  act(() => render(h(QueryClientProvider, { client: new QueryClient() }, h(ProfileSettings, null)), root))
  await settle()
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

const field = () => root.querySelector<HTMLInputElement>('#email')!
const type = (text: string) => {
  field().focus()
  field().value = text
  act(() => void field().dispatchEvent(new Event('input', { bubbles: true })))
}

it('saves the email address once its field is left, not when the window loses the focus', async () => {
  type('new@example.org')
  act(() => void field().dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  await settle()
  expect(api.updateMyEmail).not.toHaveBeenCalled()
  act(() => field().blur())
  await settle()
  expect(api.updateMyEmail).toHaveBeenCalledExactlyOnceWith({ email: 'new@example.org' })
})

const pressEnter = () =>
  act(() => void field().dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'Enter' })))

it('saves the email address on Enter, once, and stays in the field', async () => {
  let saved: (answer: { email: string; verified: boolean }) => void = () => {}
  api.updateMyEmail.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)))
  type('new@example.org')
  pressEnter()
  expect(document.activeElement).toBe(field())
  pressEnter()
  act(() => field().blur())
  saved({ email: 'new@example.org', verified: false })
  await settle()
  expect(api.updateMyEmail).toHaveBeenCalledExactlyOnceWith({ email: 'new@example.org' })
})

it('tries again with Enter after a failure', async () => {
  api.updateMyEmail.mockRejectedValueOnce(new Error('No network'))
  type('new@example.org')
  pressEnter()
  await settle()
  expect(root.textContent).toContain('No network')
  pressEnter()
  await settle()
  expect(api.updateMyEmail).toHaveBeenCalledTimes(2)
  expect(root.textContent).not.toContain('No network')
})

it('keeps what was typed while the address before it was being saved', async () => {
  let saved: (answer: { email: string; verified: boolean }) => void = () => {}
  api.updateMyEmail.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)))
  type('new@example.o')
  act(() => field().blur())
  type('new@example.org')
  saved({ email: 'new@example.o', verified: false })
  await settle()
  expect(field().value).toBe('new@example.org')
  act(() => field().blur())
  await settle()
  expect(api.updateMyEmail).toHaveBeenLastCalledWith({ email: 'new@example.org' })
  expect(field().value).toBe('new@example.org')
})
