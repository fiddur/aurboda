// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'

const getRegistration = vi.hoisted(() => {
  const mock = vi.fn()
  vi.stubGlobal('PushManager', class {})
  vi.stubGlobal('Notification', class {})
  Object.defineProperty(navigator, 'serviceWorker', { value: { getRegistration: mock } })
  return mock
})

import { browserPush } from './push-browser'

const JSON_FORM = { endpoint: 'https://push.test/x', keys: { auth: 'a', p256dh: 'p' } }

beforeEach(() => {
  getRegistration.mockReset()
})

describe('browserPush', () => {
  it('takes every notification the browser shows off the screen', async () => {
    const shown = [{ close: vi.fn() }, { close: vi.fn() }]
    getRegistration.mockResolvedValue({ getNotifications: async () => shown })
    await browserPush.closeShown()
    for (const { close } of shown) expect(close).toHaveBeenCalledOnce()
  })

  it('gives the subscription this browser has as it is, and never makes one', async () => {
    const subscribe = vi.fn()
    const getSubscription = vi.fn().mockResolvedValue({ toJSON: () => JSON_FORM })
    getRegistration.mockResolvedValue({ pushManager: { getSubscription, subscribe } })
    expect(await browserPush.subscription()).toEqual(JSON_FORM)

    getSubscription.mockResolvedValue(null)
    expect(await browserPush.subscription()).toBeNull()
    expect(subscribe).not.toHaveBeenCalled()
  })

  it('has nothing to close or give without a service worker', async () => {
    getRegistration.mockResolvedValue(undefined)
    await expect(browserPush.closeShown()).resolves.toBeUndefined()
    expect(await browserPush.subscription()).toBeNull()
  })
})
