import type { AddressInfo } from 'node:net'

import express from 'express'
import { createHmac } from 'node:crypto'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { createOuraWebhookRouter, type OuraWebhookRouterDeps } from './webhook-router.ts'
import { checkOuraSignature, ouraWebhookBodyParser } from './webhook-signature.ts'

const NOW_MS = Date.UTC(2026, 11, 19, 10, 0, 0)
const CLIENT_SECRET = 'test-client-secret'

const sign = (timestamp: string, payload: string, secret = CLIENT_SECRET) =>
  createHmac('sha256', secret)
    .update(timestamp + payload)
    .digest('hex')
    .toUpperCase()

describe('oura-webhook-router', () => {
  const createDeps = (): OuraWebhookRouterDeps => ({
    getClientSecret: vi.fn().mockResolvedValue(CLIENT_SECRET),
    getUsernameByOuraUserId: vi.fn().mockResolvedValue('testuser'),
    // The tests that turn fake timers off, to use a real socket, still sign with NOW_MS.
    now: () => (vi.isFakeTimers() ? Date.now() : NOW_MS),
    syncOuraDataTypeForUser: vi.fn().mockResolvedValue(undefined),
    verificationToken: 'test-verification-token',
  })

  const createApp = (deps: OuraWebhookRouterDeps) => {
    const app = express()
    app.use(ouraWebhookBodyParser())
    app.use('/webhooks/oura', createOuraWebhookRouter(deps))
    return app
  }

  /** Posts an event signed as Oura signs it, over the exact bytes sent. */
  const postEvent = (app: express.Express, event: Record<string, unknown>) => {
    const timestamp = String(NOW_MS / 1000)
    const body = JSON.stringify(event)
    return request(app)
      .post('/webhooks/oura')
      .set('content-type', 'application/json')
      .set({ 'x-oura-signature': sign(timestamp, body), 'x-oura-timestamp': timestamp })
      .send(body)
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW_MS)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.clearAllMocks()
  })

  describe('GET /webhooks/oura - challenge verification', () => {
    test('returns 200 with challenge echoed back when the verification token matches', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const response = await request(app)
        .get('/webhooks/oura')
        .query({ challenge: 'abc123', verification_token: 'test-verification-token' })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ challenge: 'abc123' })
    })

    test.each([
      ['a wrong', { verification_token: 'wrong-token' }],
      ['no', {}],
    ])('returns 401 with %s verification token', async (_label, token) => {
      const deps = createDeps()
      const app = createApp(deps)

      const response = await request(app)
        .get('/webhooks/oura')
        .query({ challenge: 'abc123', ...token })

      expect(response.status).toBe(401)
      expect(response.body).toEqual({ error: 'Invalid verification token', success: false })
    })

    test('echoes the challenge unchecked when the server has no verification token', async () => {
      const app = createApp({ ...createDeps(), verificationToken: '' })

      const response = await request(app).get('/webhooks/oura').query({ challenge: 'abc123' })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ challenge: 'abc123' })
    })

    test('returns 400 when challenge query param is missing', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const response = await request(app)
        .get('/webhooks/oura')
        .query({ verification_token: 'test-verification-token' })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
    })
  })

  describe('POST /webhooks/oura - notification handling', () => {
    test('returns 200 and triggers sync for valid notification', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const response = await postEvent(app, {
        data_type: 'daily_sleep',
        event_type: 'create',
        user_id: 'oura-user-123',
      })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ status: 'ok' })
      expect(deps.getUsernameByOuraUserId).toHaveBeenCalledWith('oura-user-123')

      // Sync is debounced, advance timer
      await vi.advanceTimersByTimeAsync(5000)

      expect(deps.syncOuraDataTypeForUser).toHaveBeenCalledWith('testuser', 'dailySleep')
    })

    test('returns 200 but skips sync for unknown data type', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const response = await postEvent(app, {
        data_type: 'unknown_type',
        event_type: 'create',
        user_id: 'oura-user-123',
      })

      expect(response.status).toBe(200)
      await vi.advanceTimersByTimeAsync(5000)
      expect(deps.syncOuraDataTypeForUser).not.toHaveBeenCalled()
    })

    test('returns 200 but skips sync for unknown user', async () => {
      const deps = createDeps()
      vi.mocked(deps.getUsernameByOuraUserId).mockResolvedValue(null)
      const app = createApp(deps)

      const response = await postEvent(app, {
        data_type: 'daily_sleep',
        event_type: 'create',
        user_id: 'unknown-user',
      })

      expect(response.status).toBe(200)
      await vi.advanceTimersByTimeAsync(5000)
      expect(deps.syncOuraDataTypeForUser).not.toHaveBeenCalled()
    })

    test('returns 200 but skips sync for a data type named like an object property', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const response = await postEvent(app, {
        data_type: 'constructor',
        event_type: 'create',
        user_id: 'oura-user-123',
      })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ status: 'ok' })
      await vi.advanceTimersByTimeAsync(5000)
      expect(deps.getUsernameByOuraUserId).not.toHaveBeenCalled()
      expect(deps.syncOuraDataTypeForUser).not.toHaveBeenCalled()
    })

    test('returns 400 for a body without the event fields', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const response = await postEvent(app, {})

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(deps.getUsernameByOuraUserId).not.toHaveBeenCalled()
    })

    test('refuses an unsigned event, even one carrying the verification token (401)', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const response = await request(app).post('/webhooks/oura').send({
        data_type: 'daily_sleep',
        event_type: 'create',
        user_id: 'oura-user-123',
        verification_token: 'test-verification-token',
      })

      expect(response.status).toBe(401)
      expect(response.body).toEqual({ error: 'Missing signature', success: false })
      await vi.advanceTimersByTimeAsync(5000)
      expect(deps.getUsernameByOuraUserId).not.toHaveBeenCalled()
      expect(deps.syncOuraDataTypeForUser).not.toHaveBeenCalled()
    })

    describe('signed events', () => {
      const timestamp = String(NOW_MS / 1000)
      // Oura's sender writes JSON with spaces after separators, unlike JSON.stringify.
      const rawBody =
        '{"event_type": "update", "data_type": "daily_stress", "object_id": "obj-1", "event_time": "2026-12-19T09:55:00+00:00", "user_id": "oura-user-123"}'

      const post = (app: express.Express, headers: Record<string, string>, body = rawBody) =>
        request(app).post('/webhooks/oura').set('content-type', 'application/json').set(headers).send(body)

      test('accepts an event signed over the exact body, with no verification token', async () => {
        const deps = createDeps()

        const response = await post(createApp(deps), {
          'x-oura-signature': sign(timestamp, rawBody),
          'x-oura-timestamp': timestamp,
        })

        expect(response.status).toBe(200)
        await vi.advanceTimersByTimeAsync(5000)
        expect(deps.syncOuraDataTypeForUser).toHaveBeenCalledWith('testuser', 'dailyStress')
      })

      test("accepts a signature over the re-serialized body, as in Oura's example code", async () => {
        const response = await post(createApp(createDeps()), {
          'x-oura-signature': sign(timestamp, JSON.stringify(JSON.parse(rawBody))),
          'x-oura-timestamp': timestamp,
        })

        expect(response.status).toBe(200)
      })

      test('accepts a lowercase signature and a timestamp in milliseconds', async () => {
        const ms = String(NOW_MS)

        const response = await post(createApp(createDeps()), {
          'x-oura-signature': sign(ms, rawBody).toLowerCase(),
          'x-oura-timestamp': ms,
        })

        expect(response.status).toBe(200)
      })

      test.each([
        ['another secret', sign(timestamp, rawBody, 'other-secret')],
        ['another body', sign(timestamp, rawBody.replace('daily_stress', 'daily_sleep'))],
        ['garbage', 'not-hex'],
      ])('refuses a signature made with %s (401)', async (_label, signature) => {
        const deps = createDeps()

        const response = await post(createApp(deps), {
          'x-oura-signature': signature,
          'x-oura-timestamp': timestamp,
        })

        expect(response.status).toBe(401)
        expect(response.body).toEqual({ error: 'Invalid signature', success: false })
        await vi.advanceTimersByTimeAsync(5000)
        expect(deps.syncOuraDataTypeForUser).not.toHaveBeenCalled()
      })

      test('refuses a correctly signed event whose timestamp is too old (401)', async () => {
        const old = String(NOW_MS / 1000 - 16 * 60)

        const response = await post(createApp(createDeps()), {
          'x-oura-signature': sign(old, rawBody),
          'x-oura-timestamp': old,
        })

        expect(response.status).toBe(401)
        expect(response.body).toEqual({ error: 'Signature timestamp too old', success: false })
      })

      test('refuses a signed event when Oura is not configured (401)', async () => {
        const deps = createDeps()
        vi.mocked(deps.getClientSecret).mockResolvedValue(null)

        const response = await post(createApp(deps), {
          'x-oura-signature': sign(timestamp, rawBody),
          'x-oura-timestamp': timestamp,
        })

        expect(response.status).toBe(401)
      })

      test.each([
        ['no headers', {}],
        ['only a signature', { 'x-oura-signature': sign(timestamp, rawBody) }],
        ['only a timestamp', { 'x-oura-timestamp': timestamp }],
      ])('refuses an event with %s (401)', async (_label, headers) => {
        const response = await post(createApp(createDeps()), headers)

        expect(response.status).toBe(401)
        expect(response.body).toEqual({ error: 'Missing signature', success: false })
      })
    })

    describe('a body the parser reads differently from the signature check', () => {
      const timestamp = String(NOW_MS / 1000)
      const victim = { data_type: 'daily_sleep', event_type: 'create', user_id: 'victim' }

      const postBytes = async (app: express.Express, headers: Record<string, string>, body: Buffer) => {
        vi.useRealTimers()
        const server = app.listen(0)
        try {
          const { port } = server.address() as AddressInfo
          const response = await fetch(`http://127.0.0.1:${port}/webhooks/oura`, {
            body: new Uint8Array(body),
            headers,
            method: 'POST',
          })
          return { body: await response.json(), status: response.status }
        } finally {
          server.close()
        }
      }

      test.each([
        ['utf-16le', Buffer.from(JSON.stringify(victim), 'utf16le')],
        [
          'utf-16',
          Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(JSON.stringify(victim), 'utf16le')]),
        ],
      ])('refuses a %s body signed over the timestamp alone (401)', async (charset, body) => {
        const deps = createDeps()

        const response = await postBytes(
          createApp(deps),
          {
            'content-type': `application/json; charset=${charset}`,
            'x-oura-signature': sign(timestamp, ''),
            'x-oura-timestamp': timestamp,
          },
          body,
        )

        expect(response.status).toBe(401)
        expect(response.body).toEqual({ error: 'Invalid signature', success: false })
        expect(deps.getUsernameByOuraUserId).not.toHaveBeenCalled()
      })

      test('refuses a UTF-7 body that turns a captured event into one for another user (401)', async () => {
        const deps = createDeps()
        const captured = {
          event_type: 'update',
          data_type: 'daily_sleep',
          object_id: 'obj-1',
          event_time: '2026-12-19T09:55:00Z',
          user_id: 'oura-user-123',
        }
        // Read as UTF-8 the first event_type is one string, overwritten by the last; read as UTF-7 it
        // closes that string and adds a user_id after the signed one.
        const smuggled = 'x+ACIALAAi-user_id+ACIAOgAi-victim+ACIALAAi-pad+ACIAOgAi-y'
        const body = Buffer.from(
          `{"event_type":"e","data_type":"daily_sleep","object_id":"obj-1","event_time":"2026-12-19T09:55:00Z","user_id":"oura-user-123","event_type":"${smuggled}","event_type":"update"}`,
        )

        const response = await postBytes(
          createApp(deps),
          {
            'content-type': 'application/json; charset=utf-7',
            'x-oura-signature': sign(timestamp, JSON.stringify(captured)),
            'x-oura-timestamp': timestamp,
          },
          body,
        )

        expect(response.status).toBe(401)
        expect(deps.getUsernameByOuraUserId).not.toHaveBeenCalled()
      })

      test('accepts a body that says it is UTF-8', async () => {
        const body = JSON.stringify(victim)

        const response = await postBytes(
          createApp(createDeps()),
          {
            'content-type': 'application/json; charset=UTF-8',
            'x-oura-signature': sign(timestamp, body),
            'x-oura-timestamp': timestamp,
          },
          Buffer.from(body),
        )

        expect(response.status).toBe(200)
      })
    })

    test('debounces multiple notifications for same user+dataType', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const body = {
        data_type: 'daily_sleep',
        event_type: 'create',
        user_id: 'oura-user-123',
      }

      await postEvent(app, body)
      await vi.advanceTimersByTimeAsync(2000)
      await postEvent(app, body)
      await vi.advanceTimersByTimeAsync(2000)
      await postEvent(app, body)

      // Not enough time passed since last notification
      expect(deps.syncOuraDataTypeForUser).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(5000)

      // Only one sync despite 3 notifications
      expect(deps.syncOuraDataTypeForUser).toHaveBeenCalledTimes(1)
    })

    test('a steady stream of notifications syncs at most a minute after the first', async () => {
      const deps = createDeps()
      const app = createApp(deps)
      const body = { data_type: 'daily_sleep', event_type: 'create', user_id: 'oura-user-123' }

      for (let i = 0; i < 20; i++) {
        await postEvent(app, body)
        await vi.advanceTimersByTimeAsync(4000)
      }

      expect(deps.syncOuraDataTypeForUser).toHaveBeenCalled()
    })

    test('the one-minute cap follows the injected clock, not the system one', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let clock = NOW_MS
      const deps = { ...createDeps(), now: () => clock }
      const app = createApp(deps)
      const body = { data_type: 'daily_sleep', event_type: 'create', user_id: 'oura-user-123' }

      for (let elapsed = 0; elapsed < 60_000; elapsed += 4000) {
        await postEvent(app, body)
        clock += 4000
        await vi.advanceTimersByTimeAsync(4000)
      }

      expect(deps.syncOuraDataTypeForUser).toHaveBeenCalledTimes(1)
    })

    test('maps all known Oura data types correctly', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const dataTypeMappings: Array<[string, string]> = [
        ['daily_activity', 'dailyActivity'],
        ['daily_cardiovascular_age', 'dailyCardiovascularAge'],
        ['daily_readiness', 'dailyReadiness'],
        ['daily_resilience', 'dailyResilience'],
        ['daily_sleep', 'dailySleep'],
        ['daily_spo2', 'dailySpo2'],
        ['daily_stress', 'dailyStress'],
        ['session', 'sessions'],
        ['sleep', 'sleep'],
        ['enhanced_tag', 'tags'],
        ['workout', 'workouts'],
      ]

      for (const [ouraType, expectedType] of dataTypeMappings) {
        vi.mocked(deps.syncOuraDataTypeForUser).mockClear()

        await postEvent(app, {
          data_type: ouraType,
          event_type: 'create',
          user_id: `user-${ouraType}`,
        })

        await vi.advanceTimersByTimeAsync(5000)

        expect(deps.syncOuraDataTypeForUser).toHaveBeenCalledWith('testuser', expectedType)
      }
    })
  })

  test('a daily_activity notification also syncs heart rate, which has no webhook of its own', async () => {
    const deps = createDeps()
    const app = createApp(deps)

    await postEvent(app, {
      data_type: 'daily_activity',
      event_type: 'update',
      user_id: 'oura-user-123',
    })
    await vi.advanceTimersByTimeAsync(5000)

    expect(vi.mocked(deps.syncOuraDataTypeForUser).mock.calls).toEqual([
      ['testuser', 'dailyActivity'],
      ['testuser', 'heartRate'],
    ])
  })

  test('the response does not wait for the sync it schedules', async () => {
    const deps = createDeps()
    vi.mocked(deps.syncOuraDataTypeForUser).mockReturnValue(new Promise(() => {}))
    const app = createApp(deps)

    const response = await postEvent(app, {
      data_type: 'workout',
      event_type: 'create',
      user_id: 'oura-user-123',
    })

    expect(response.status).toBe(200)
    expect(deps.syncOuraDataTypeForUser).not.toHaveBeenCalled()
  })

  describe('cleanup', () => {
    test('clearPendingWebhookSyncs cancels pending syncs', async () => {
      const deps = createDeps()
      const router = createOuraWebhookRouter(deps)
      const app = express()
      app.use(ouraWebhookBodyParser())
      app.use('/webhooks/oura', router)

      await postEvent(app, {
        data_type: 'daily_sleep',
        event_type: 'create',
        user_id: 'oura-user-123',
      })

      router.clearPendingWebhookSyncs()

      await vi.advanceTimersByTimeAsync(5000)

      expect(deps.syncOuraDataTypeForUser).not.toHaveBeenCalled()
    })
  })
})

describe('checkOuraSignature', () => {
  test('a body that is not JSON is not checked as an empty one', () => {
    const timestamp = String(NOW_MS / 1000)
    expect(
      checkOuraSignature({
        clientSecret: CLIENT_SECRET,
        nowMs: NOW_MS,
        rawBody: Buffer.from('not json'),
        signature: sign(timestamp, ''),
        timestamp,
      }),
    ).toBe('invalid')
  })

  test('without the raw body the signature cannot be checked', () => {
    const timestamp = String(NOW_MS / 1000)
    expect(
      checkOuraSignature({
        clientSecret: CLIENT_SECRET,
        nowMs: NOW_MS,
        rawBody: undefined,
        signature: sign(timestamp, '{}'),
        timestamp,
      }),
    ).toBe('invalid')
  })
})
