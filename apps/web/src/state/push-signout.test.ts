import { beforeEach, describe, expect, it, vi } from 'vitest'

import { deletePushSubscription, fetchPushSubscriptions } from './api/notifications'
import { storedAuth } from './auth'
import { browserPush } from './push-browser'
import { dropPushOfNobody, forgetBrowserPush } from './push-signout'

vi.mock('./api/notifications', () => ({ deletePushSubscription: vi.fn(), fetchPushSubscriptions: vi.fn() }))
vi.mock('./auth', () => ({ storedAuth: vi.fn() }))
vi.mock('./push-browser', () => ({
  browserPush: { closeShown: vi.fn(), endpoint: vi.fn(), supported: true, unsubscribe: vi.fn() },
}))

const listed = [
  { created_at: '', current: false, id: 'phone', user_agent: null },
  { created_at: '', current: true, id: 'here', user_agent: null },
]

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  vi.mocked(browserPush.closeShown).mockResolvedValue()
  vi.mocked(browserPush.endpoint).mockResolvedValue('https://push.test/x')
  vi.mocked(browserPush.unsubscribe).mockResolvedValue('https://push.test/x')
  vi.mocked(fetchPushSubscriptions).mockResolvedValue(listed as never)
})

describe('forgetBrowserPush', () => {
  it('unsubscribes this browser and removes only it from the server', async () => {
    await forgetBrowserPush('session')
    expect(browserPush.unsubscribe).toHaveBeenCalledOnce()
    expect(fetchPushSubscriptions).toHaveBeenCalledExactlyOnceWith('https://push.test/x', 'session')
    expect(deletePushSubscription).toHaveBeenCalledExactlyOnceWith('here', 'session')
  })

  it('unsubscribes without waiting for the server', async () => {
    vi.mocked(fetchPushSubscriptions).mockReturnValue(new Promise(() => undefined))
    void forgetBrowserPush('session')
    await vi.waitFor(() => expect(browserPush.unsubscribe).toHaveBeenCalledOnce())
  })

  it('does the one when the other fails', async () => {
    vi.mocked(fetchPushSubscriptions).mockRejectedValueOnce(new Error('offline'))
    await forgetBrowserPush('session')
    expect(browserPush.unsubscribe).toHaveBeenCalledOnce()

    vi.mocked(browserPush.unsubscribe).mockRejectedValueOnce(new Error('push service'))
    await forgetBrowserPush('session')
    expect(deletePushSubscription).toHaveBeenCalledOnce()
  })

  it('takes the notifications this browser shows off the screen, and does the rest when that fails', async () => {
    await forgetBrowserPush('session')
    expect(browserPush.closeShown).toHaveBeenCalledOnce()

    vi.clearAllMocks()
    vi.mocked(browserPush.closeShown).mockRejectedValueOnce(new Error('no service worker'))
    await forgetBrowserPush('session')
    expect(browserPush.unsubscribe).toHaveBeenCalledOnce()
    expect(deletePushSubscription).toHaveBeenCalledExactlyOnceWith('here', 'session')
  })

  it('only takes shown notifications off in a browser that is not subscribed', async () => {
    vi.mocked(browserPush.endpoint).mockResolvedValue(null)
    await forgetBrowserPush('session')
    expect(fetchPushSubscriptions).not.toHaveBeenCalled()
    expect(browserPush.unsubscribe).not.toHaveBeenCalled()
    expect(browserPush.closeShown).toHaveBeenCalledOnce()
  })
})

describe('dropPushOfNobody', () => {
  it.each([{}, { session_ended: true as const }])('unsubscribes a browser that holds %o', async (held) => {
    vi.mocked(storedAuth).mockReturnValue(held)
    await dropPushOfNobody()
    expect(browserPush.unsubscribe).toHaveBeenCalledOnce()
  })

  it('leaves the subscription of the account the browser holds', async () => {
    vi.mocked(storedAuth).mockReturnValue({ token: 'session', user: 'bob' })
    await dropPushOfNobody()
    expect(browserPush.unsubscribe).not.toHaveBeenCalled()
  })
})
