import { beforeEach, describe, expect, it, vi } from 'vitest'

import { deletePushSubscription, fetchPushSubscriptions } from './api/notifications'
import { browserPush } from './push-browser'
import { forgetBrowserPush } from './push-signout'

vi.mock('./api/notifications', () => ({ deletePushSubscription: vi.fn(), fetchPushSubscriptions: vi.fn() }))
vi.mock('./push-browser', () => ({
  browserPush: { endpoint: vi.fn(), supported: true, unsubscribe: vi.fn() },
}))

const listed = [
  { created_at: '', current: false, id: 'phone', user_agent: null },
  { created_at: '', current: true, id: 'here', user_agent: null },
]

beforeEach(() => {
  vi.clearAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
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

  it('asks the server nothing for a browser without push', async () => {
    vi.mocked(browserPush.endpoint).mockResolvedValue(null)
    await forgetBrowserPush('session')
    expect(fetchPushSubscriptions).not.toHaveBeenCalled()
    expect(browserPush.unsubscribe).not.toHaveBeenCalled()
  })
})
