// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { PushBrowser } from './push'

const mocks = vi.hoisted(() => ({ fetchPushSubscriptions: vi.fn() }))
vi.mock('../embed', () => ({ isEmbedded: () => false }))
vi.mock('../state/api', () => ({
  addPushSubscription: vi.fn(),
  deletePushSubscription: vi.fn(),
  fetchPushConfig: async () => ({ enabled: true, public_key: 'KEY' }),
  fetchPushSubscriptions: mocks.fetchPushSubscriptions,
  sendTestPush: vi.fn(),
}))
vi.mock('../state/auth', () => ({ auth: { value: { token: 'session' } } }))
vi.mock('../state/push-browser', () => ({ browserPush: {} }))

import { usePush } from './usePush'

const browser = {
  endpoint: async () => 'https://push.test/x',
  needsHomeScreen: false,
  permission: () => 'granted',
  supported: true,
} as unknown as PushBrowser
const root = document.createElement('div')
let push: ReturnType<typeof usePush>
const Settings = () => {
  push = usePush(browser)
  return null
}
const open = async () => {
  const client = new QueryClient()
  await act(() => render(h(QueryClientProvider, { client }, h(Settings, {})), root))
  await vi.waitFor(() => expect(push.state).not.toBe('loading'))
}
afterEach(() => act(() => render(null, root)))

describe('usePush', () => {
  const mine = { current: true, id: 'mine' }

  it('is on for a browser that is subscribed', async () => {
    mocks.fetchPushSubscriptions.mockResolvedValue([mine])
    await open()
    expect(push.state).toBe('on')
  })

  it('is off for a browser whose subscription was made by a session that has ended', async () => {
    mocks.fetchPushSubscriptions.mockResolvedValue([{ ...mine, session_ended: true }])
    await open()
    expect(push.state).toBe('off')
    expect(push.others).toEqual([])
  })
})
