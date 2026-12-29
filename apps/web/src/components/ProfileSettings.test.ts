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

it('saves the email address once its field is left, not when the window loses the focus', async () => {
  const field = root.querySelector<HTMLInputElement>('#email')!
  field.focus()
  field.value = 'new@example.org'
  act(() => void field.dispatchEvent(new Event('input', { bubbles: true })))
  act(() => void field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })))
  await settle()
  expect(api.updateMyEmail).not.toHaveBeenCalled()
  act(() => field.blur())
  await settle()
  expect(api.updateMyEmail).toHaveBeenCalledExactlyOnceWith({ email: 'new@example.org' })
})
