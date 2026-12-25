import { beforeEach, describe, expect, test, vi } from 'vitest'

const http = vi.hoisted(() => ({ delete: vi.fn(), get: vi.fn(), post: vi.fn() }))

vi.mock('axios', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  default: http,
}))

import { createStravaWebhookManager, probeStravaCallback } from './strava-webhook-manager.ts'

const CALLBACK = 'https://aurboda.example.test/api/webhooks/strava/fake-path-token'

const setup = (existingUrl: string | null, probeResults: boolean[] = []) => {
  const calls: string[] = []
  http.get.mockResolvedValue({ data: existingUrl === null ? [] : [{ callback_url: existingUrl, id: 7 }] })
  http.delete.mockImplementation(async (url: string) => void calls.push(`delete ${url.split('/').pop()}`))
  http.post.mockImplementation(async () => {
    calls.push('create')
    return { data: { id: 8 } }
  })
  const manager = createStravaWebhookManager({
    callbackUrl: CALLBACK,
    clientId: 'id',
    clientSecret: 'fake-client-secret',
    probe: async () => {
      const ok = probeResults.shift() ?? false
      calls.push(ok ? 'probe ok' : 'probe failed')
      return ok
    },
    verifyToken: 'fake-verify-token',
    wait: async (ms) => void calls.push(`wait ${ms}`),
  })
  return { calls, manager }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.spyOn(console, 'info').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

describe('ensureSubscription', () => {
  test('leaves a subscription to this URL alone and records it', async () => {
    const { calls, manager } = setup(CALLBACK)
    expect(manager.subscriptionId()).toBeUndefined()
    await manager.ensureSubscription()
    expect(calls).toEqual([])
    expect(manager.subscriptionId()).toBe(7)
  })

  test('creates one without probing when there is none', async () => {
    const { calls, manager } = setup(null)
    await manager.ensureSubscription()
    expect(calls).toEqual(['create'])
    expect(http.post.mock.calls[0][1]).toMatchObject({
      callback_url: CALLBACK,
      verify_token: 'fake-verify-token',
    })
    expect(manager.subscriptionId()).toBe(8)
  })

  test('replaces one with another URL once the new URL answers', async () => {
    const { calls, manager } = setup('https://aurboda.example.test/api/webhooks/strava', [true])
    await manager.ensureSubscription()
    expect(calls).toEqual(['probe ok', 'delete 7', 'create'])
    expect(manager.subscriptionId()).toBe(8)
  })

  test('keeps the old one while the new URL does not answer', async () => {
    const { calls, manager } = setup('https://old.example.test/hook', [false, false, false, true])
    await manager.ensureSubscription()
    expect(calls).toEqual([
      ...Array.from({ length: 3 }, () => ['probe failed', 'wait 30000']).flat(),
      'probe ok',
      'delete 7',
      'create',
    ])
    expect(manager.subscriptionId()).toBe(8)
  })

  test('replaces it anyway after the tenth failed probe', async () => {
    const { calls, manager } = setup('https://old.example.test/hook')
    await manager.ensureSubscription()
    expect(calls.filter((call) => call === 'probe failed')).toHaveLength(10)
    expect(calls.filter((call) => call.startsWith('wait'))).toHaveLength(9)
    expect(calls.slice(-3)).toEqual(['probe failed', 'delete 7', 'create'])
    expect(manager.subscriptionId()).toBe(8)
  })

  test('knows no subscription when neither lookup nor creation works', async () => {
    const { manager } = setup(null)
    http.get.mockRejectedValue(new Error('down'))
    http.post.mockRejectedValue(new Error('already exists'))
    await manager.ensureSubscription()
    expect(manager.subscriptionId()).toBeUndefined()
  })

  test('never logs the secret callback URL', async () => {
    for (const existing of [CALLBACK, null, 'https://old.example.test/hook']) {
      await setup(existing).manager.ensureSubscription()
    }
    const logged = JSON.stringify([vi.mocked(console.info).mock.calls, vi.mocked(console.warn).mock.calls])
    expect(logged).not.toContain('fake-path-token')
  })
})

describe('probeStravaCallback', () => {
  const answerWith = (answer: (challenge: string) => unknown) =>
    http.get.mockImplementation(async (_url: string, { params }: { params: Record<string, string> }) => ({
      data: answer(params['hub.challenge']),
      status: 200,
    }))

  test('asks as Strava does and wants its own challenge back', async () => {
    answerWith((challenge) => ({ 'hub.challenge': challenge }))
    expect(await probeStravaCallback(CALLBACK, 'fake-verify-token')).toBe(true)
    expect(http.get).toHaveBeenCalledWith(
      CALLBACK,
      expect.objectContaining({
        params: expect.objectContaining({
          'hub.mode': 'subscribe',
          'hub.verify_token': 'fake-verify-token',
        }),
      }),
    )
  })

  test.each([
    ['another challenge', { 'hub.challenge': 'x' }],
    ['the web app’s page', '<!doctype html>'],
    ['nothing', null],
  ])('is false for %s', async (_label, data) => {
    answerWith(() => data)
    expect(await probeStravaCallback(CALLBACK, 'fake-verify-token')).toBe(false)
  })

  test('is false when the request fails', async () => {
    http.get.mockRejectedValue(new Error('404'))
    expect(await probeStravaCallback(CALLBACK, 'fake-verify-token')).toBe(false)
  })
})
