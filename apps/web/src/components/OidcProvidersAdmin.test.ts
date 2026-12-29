// @vitest-environment jsdom
import type { OidcProvidersResponse } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addOidcProvider: vi.fn(),
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  deleteOidcProvider: vi.fn(),
  fetchAdminOidcProviders: vi.fn(),
  updateOidcProvider: vi.fn(),
}))
vi.mock('../state/api', () => mocks)

import { OidcProvidersAdmin } from './OidcProvidersAdmin'

const REDIRECT_URI = 'https://aurboda.example.com/api/auth/oidc/callback'

const work: OidcProvidersResponse['providers'][number] = {
  allow_signup: false,
  allowed_email_domains: [],
  client_id: 'client',
  client_secret_set: true,
  created_at: '2026-12-01T12:00:00.000Z',
  display_name: 'Work',
  dynamic: false,
  enabled: true,
  id: 'work',
  issuer: 'https://sso.example.com',
  preset: null,
  redirect_uri: REDIRECT_URI,
  show_on_login: false,
  updated_at: '2026-12-01T12:00:00.000Z',
}
const answer = (providers = [work]) => ({ providers, redirect_uri: REDIRECT_URI, success: true })

const root = document.createElement('div')
const settle = async () => {
  for (let round = 0; round < 4; round++) await act(async () => void (await vi.advanceTimersByTimeAsync(20)))
}
const mount = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(OidcProvidersAdmin, null)), root))
  await settle()
  return client
}
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)
const press = async (text: string) => {
  act(() => button(text)!.click())
  await settle()
}
const form = () => root.querySelector('form')!
const inForm = () => form().querySelector<HTMLInputElement>('#oidc-form-redirect-uri')

beforeEach(() => {
  vi.useFakeTimers()
  document.body.append(root)
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.resetAllMocks()
})

it('shows the redirect URI in the form, before the client id, when adding Google', async () => {
  mocks.fetchAdminOidcProviders.mockResolvedValue(answer([]))
  await mount()
  await press('Add Google')

  expect(inForm()!.value).toBe(REDIRECT_URI)
  expect(form().querySelector('label[for="oidc-form-redirect-uri"]')!.textContent).toBe('Redirect URI')
  expect(form().textContent).toContain('Authorized redirect URIs')
  const ids = [...form().querySelectorAll('input')].map((input) => input.id)
  expect(ids.indexOf('oidc-form-redirect-uri')).toBeLessThan(ids.indexOf('oidc-client-id'))
})

it.each(['Add other provider', 'Edit'])('shows it without Google’s own words under %s', async (name) => {
  mocks.fetchAdminOidcProviders.mockResolvedValue(answer())
  await mount()
  await press(name)

  expect(inForm()!.value).toBe(REDIRECT_URI)
  expect(form().textContent).not.toContain('Authorized redirect URIs')
  expect(form().textContent).toContain('Register this address with the provider')
})

it('copies the redirect URI from the form, and leaves the form as it is', async () => {
  mocks.fetchAdminOidcProviders.mockResolvedValue(answer([]))
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  await mount()
  await press('Add Google')
  const copy = form().querySelector<HTMLButtonElement>('.copy-button')!
  act(() => copy.click())
  await settle()

  expect(writeText).toHaveBeenCalledWith(REDIRECT_URI)
  expect(copy.textContent).toBe('Copied')
  expect(mocks.addOidcProvider).not.toHaveBeenCalled()
})

it('says that the list could not be loaded, and loads it again on request', async () => {
  mocks.fetchAdminOidcProviders.mockRejectedValueOnce(new Error('offline')).mockResolvedValue(answer())
  await mount()

  expect(root.querySelector('[role="alert"]')!.textContent).toContain(
    'The sign-in providers and the redirect URI could not be loaded.',
  )
  expect(root.textContent).not.toContain('No providers yet')
  expect(button('Add Google')).toBeUndefined()

  await press('Try again')
  expect(root.querySelector('[role="alert"]')).toBeNull()
  expect(root.querySelector<HTMLInputElement>('#oidc-redirect-uri')!.value).toBe(REDIRECT_URI)
  expect(root.querySelectorAll('li')).toHaveLength(1)
})

it('keeps an open form when the list cannot be loaded again', async () => {
  mocks.fetchAdminOidcProviders.mockResolvedValueOnce(answer()).mockRejectedValue(new Error('offline'))
  const client = await mount()
  await press('Edit')
  await act(async () => void (await client.invalidateQueries({ queryKey: ['adminOidcProviders'] })))
  await settle()

  expect(root.querySelector('[role="alert"]')!.textContent).toContain('may be out of date')
  expect(inForm()!.value).toBe(REDIRECT_URI)
  expect(root.querySelectorAll('li')).toHaveLength(1)
})
