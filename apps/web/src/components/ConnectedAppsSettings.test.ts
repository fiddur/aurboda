// @vitest-environment jsdom
import type { ConnectedApp } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  auth: { value: { is_admin: false } },
  disconnectApp: vi.fn(),
  getSession: vi.fn(),
  listConnectedApps: vi.fn(),
}))
vi.mock('../state/api', () => mocks)
vi.mock('../state/api/oauth-consent', () => mocks)
vi.mock('../state/api/sessions', () => mocks)
vi.mock('../state/auth', () => mocks)

import { ConnectedAppsSettings } from './ConnectedAppsSettings'

const appOf = (name: string, scopes: ConnectedApp['scopes']): ConnectedApp => ({
  client_id: `aur_${name}`,
  connected_at: '2026-12-01T12:00:00.000Z',
  name,
  scopes,
  website: null,
})

const root = document.createElement('div')

const settle = async () => {
  for (let round = 0; round < 4; round++) await act(async () => void (await vi.advanceTimersByTimeAsync(20)))
}
const mount = async (is_admin = false) => {
  mocks.getSession.mockResolvedValue({ is_admin })
  mocks.listConnectedApps.mockResolvedValue([
    appOf('Claude', null),
    appOf('Reader', ['read']),
    appOf('Comments', ['profile']),
    appOf('Tomorrow', []),
  ])
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() => render(h(QueryClientProvider, { client }, h(ConnectedAppsSettings, null)), root))
  await settle()
}
const access = () =>
  [...root.querySelectorAll('li')].map((item) => [
    item.querySelector('.api-tokens-name')!.textContent,
    item.querySelector('.api-tokens-item-text > span:nth-child(2)')!.textContent,
  ])

beforeEach(() => {
  vi.useFakeTimers()
  document.body.append(root)
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.clearAllMocks()
})

it('says what each client may do', async () => {
  await mount()
  expect(access()).toEqual([
    ['Claude', 'Read and change all your data'],
    ['Reader', 'Read all your data'],
    ['Comments', 'See your name and picture'],
    ['Tomorrow', 'Limited access'],
  ])
})

it('says that an admin’s client with full access runs the server too', async () => {
  await mount(true)
  expect(access().slice(0, 2)).toEqual([
    ['Claude', 'Read and change all your data · Run this server'],
    ['Reader', 'Read all your data'],
  ])
})

it('disconnects by a button that says which, once confirmed', async () => {
  await mount()
  const confirm = vi.fn(() => false)
  vi.stubGlobal('confirm', confirm)
  const button = root.querySelector<HTMLButtonElement>('button[aria-label="Disconnect Reader"]')!
  expect(button.classList).toContain('btn-secondary')
  act(() => button.click())
  expect(mocks.disconnectApp).not.toHaveBeenCalled()
  confirm.mockReturnValue(true)
  act(() => button.click())
  await settle()
  expect(mocks.disconnectApp.mock.calls[0]![0]).toBe('aur_Reader')
})
