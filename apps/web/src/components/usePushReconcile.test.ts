// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  addPushSubscription: vi.fn(),
  auth: { value: {} as { token?: string } },
  browserPush: {
    endpoint: vi.fn(),
    permission: () => 'granted',
    subscription: vi.fn(),
    subscriptionKey: vi.fn(),
    supported: true,
    unsubscribe: vi.fn(),
  },
  embedded: false,
  fetchPushSubscriptions: vi.fn(),
  invalidateQueries: vi.fn(),
  stored: {} as { token?: string },
}))
vi.mock('../embed', () => ({ isEmbedded: () => mocks.embedded }))
vi.mock('../state/api', () => ({
  addPushSubscription: mocks.addPushSubscription,
  fetchPushConfig: vi.fn(),
  fetchPushSubscriptions: mocks.fetchPushSubscriptions,
}))
vi.mock('../state/auth', () => ({ auth: mocks.auth, storedAuth: () => mocks.stored }))
vi.mock('../state/push-browser', () => ({ browserPush: mocks.browserPush }))
vi.mock('../state/queryClient', () => ({
  queryClient: {
    fetchQuery: async () => ({ enabled: true, public_key: 'KEY' }),
    invalidateQueries: mocks.invalidateQueries,
  },
}))

import { usePushReconcile } from './usePushReconcile'

const SUBSCRIPTION = { endpoint: 'https://push.test/x', keys: { auth: 'a', p256dh: 'p' } }
const root = document.createElement('div')
const Page = () => {
  usePushReconcile()
  return null
}
const open = async ({ stored, token }: { stored?: string; token?: string }) => {
  mocks.auth.value = { token }
  mocks.stored = { token: stored }
  await act(() => render(h(Page, {}), root))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

beforeEach(() => {
  mocks.browserPush.endpoint.mockResolvedValue(SUBSCRIPTION.endpoint)
  mocks.browserPush.subscription.mockResolvedValue(SUBSCRIPTION)
  mocks.browserPush.subscriptionKey.mockResolvedValue('KEY')
  mocks.browserPush.unsubscribe.mockResolvedValue(SUBSCRIPTION.endpoint)
  mocks.fetchPushSubscriptions.mockResolvedValue([{ current: true, id: 'mine', session_ended: true }])
})
afterEach(() => {
  act(() => render(null, root))
  mocks.embedded = false
  vi.clearAllMocks()
})

describe('usePushReconcile', () => {
  it('unsubscribes a browser nobody is signed in to, and asks the server nothing', async () => {
    await open({})
    expect(mocks.browserPush.unsubscribe).toHaveBeenCalledOnce()
    expect(mocks.fetchPushSubscriptions).not.toHaveBeenCalled()
  })

  it('leaves push alone on a page without a session when the browser holds one', async () => {
    await open({ stored: 'other' })
    expect(mocks.browserPush.unsubscribe).not.toHaveBeenCalled()
  })

  it('registers the subscription again for the session that goes on, and shows it', async () => {
    await open({ stored: 'session', token: 'session' })
    expect(mocks.addPushSubscription).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION)
    expect(mocks.invalidateQueries).toHaveBeenCalledExactlyOnceWith({ queryKey: ['push'] })
    expect(mocks.browserPush.unsubscribe).not.toHaveBeenCalled()
  })

  it('registers again when the page goes on with a new session, without loading again', async () => {
    mocks.fetchPushSubscriptions.mockResolvedValueOnce([{ current: true, id: 'mine' }])
    await open({ stored: 'session', token: 'session' })
    expect(mocks.addPushSubscription).not.toHaveBeenCalled()
    await open({ stored: 'next', token: 'next' })
    expect(mocks.addPushSubscription).toHaveBeenCalledExactlyOnceWith(SUBSCRIPTION)
  })

  it('has the page look again when registering fails, so that it does not say push is on', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    mocks.addPushSubscription.mockRejectedValueOnce(new Error('offline'))
    await open({ stored: 'session', token: 'session' })
    expect(mocks.invalidateQueries).toHaveBeenCalledExactlyOnceWith({ queryKey: ['push'] })
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
  })

  it.each([{}, { stored: 'session', token: 'session' }])(
    'does nothing in the app’s embedded pages (%o)',
    async (session) => {
      mocks.embedded = true
      await open(session)
      expect(mocks.browserPush.unsubscribe).not.toHaveBeenCalled()
      expect(mocks.fetchPushSubscriptions).not.toHaveBeenCalled()
    },
  )
})
