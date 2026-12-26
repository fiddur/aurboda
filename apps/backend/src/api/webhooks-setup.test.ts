import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { WithingsClient } from '../integrations/withings/client.ts'
import type { ServerSideActivityFileImports } from '../services/archive-imports/server-side.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { KeyedDebouncerOptions } from '../services/keyed-debouncer.ts'
import type { StravaQueue } from '../services/strava-queue.ts'

vi.mock('../services/keyed-debouncer.ts', () => ({
  keyedDebouncer: <T>({ run }: KeyedDebouncerOptions<T>) => ({ clear: () => {}, schedule: run }),
}))
vi.mock('../services/withings-sync.ts', () => ({ syncWithingsForUser: vi.fn(async () => null) }))
const stravaManager = vi.hoisted(() => ({
  ensureSubscription: vi.fn(async () => {}),
  subscriptionId: vi.fn((): number | undefined => undefined),
}))
vi.mock('../services/strava-webhook-manager.ts', () => ({
  createStravaWebhookManager: vi.fn(() => stravaManager),
}))
vi.mock('../services/audit-log.ts', () => ({
  auditError: vi.fn(async () => {}),
  auditInfo: vi.fn(async () => {}),
  auditWarn: vi.fn(async () => {}),
}))

import { stravaWebhookPathToken, stravaWebhookVerifyToken } from '../integrations/strava/webhook-secrets.ts'
import { auditInfo } from '../services/audit-log.ts'
import { createStravaWebhookManager } from '../services/strava-webhook-manager.ts'
import { syncWithingsForUser } from '../services/withings-sync.ts'
import { setupStravaWebhook, setupWahooWebhook, setupWithingsWebhook } from './webhooks-setup.ts'

const setup = (readOnly: boolean) => {
  const httpd = express()
  const isReadOnly = vi.fn(async () => readOnly)
  const withings = {
    isNotifyTokenValid: vi.fn(async (_user: string, token?: string) => token === 'right'),
  }
  setupWithingsWebhook({
    centralDb: { getUsernameByWithingsUserId: async () => 'alice' } as unknown as CentralDb,
    httpd,
    isReadOnly,
    onActivitySynced: vi.fn(),
    withings: withings as unknown as WithingsClient,
  })
  const notify = (token: string) =>
    request(httpd).post(`/webhooks/withings?token=${token}`).type('form').send({ appli: '1', userid: '1' })
  return { isReadOnly, notify, withings }
}

describe('setupWithingsWebhook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('syncs the user whose token the client accepts', async () => {
    const { notify, withings } = setup(false)
    expect((await notify('right')).status).toBe(200)
    await vi.waitFor(() => expect(syncWithingsForUser).toHaveBeenCalledTimes(1))
    expect(vi.mocked(syncWithingsForUser).mock.calls[0][0]).toBe('alice')
    expect(withings.isNotifyTokenValid).toHaveBeenCalledWith('alice', 'right')
  })

  test('ignores a token the client does not accept', async () => {
    const { notify, withings } = setup(false)
    expect((await notify('wrong')).status).toBe(200)
    await vi.waitFor(() => expect(withings.isNotifyTokenValid).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(auditInfo).not.toHaveBeenCalled()
    expect(syncWithingsForUser).not.toHaveBeenCalled()
  })

  test('acknowledges a notification for a read-only account without syncing it', async () => {
    const { isReadOnly, notify } = setup(true)
    expect((await notify('right')).status).toBe(200)
    await vi.waitFor(() => expect(isReadOnly).toHaveBeenCalledWith('alice'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(auditInfo).not.toHaveBeenCalled()
    expect(syncWithingsForUser).not.toHaveBeenCalled()
  })
})

describe('setupWahooWebhook', () => {
  const TOKEN = 'fake-webhook-token-of-32-letters'

  const setupWahoo = (readOnly: boolean) => {
    const httpd = express()
    httpd.use(express.json())
    const isReadOnly = vi.fn(async () => readOnly)
    const downloadFile = vi.fn(async () => new Uint8Array([1]))
    const setWorkoutOutcome = vi.fn(async () => {})
    setupWahooWebhook({
      centralDb: {
        getServerSetting: async () => TOKEN,
        getUsernameByWahooUserId: async () => 'alice',
      } as unknown as CentralDb,
      httpd,
      importDeps: {
        auditWarn: vi.fn(async () => {}),
        client: { downloadFile },
        getWorkouts: async () => new Map(),
        imports: {
          complete: async () => {},
          importFile: async () => ({ ok: true, outcome: 'imported' }),
          recordFailed: async () => {},
          start: async () => 'run-1',
        } as ServerSideActivityFileImports,
        setWorkoutOutcome,
      },
      isReadOnly,
    })
    const send = () =>
      request(httpd)
        .post('/webhooks/wahoo')
        .send({
          event_type: 'workout_summary',
          user: { id: 1 },
          webhook_token: TOKEN,
          workout_summary: { file: { url: 'https://cdn.wahooligan.com/7.fit' }, workout: { id: 7 } },
        })
    return { downloadFile, isReadOnly, send, setWorkoutOutcome }
  }

  test("imports an event's workout", async () => {
    const { send, setWorkoutOutcome } = setupWahoo(false)
    expect((await send()).status).toBe(200)
    await vi.waitFor(() => expect(setWorkoutOutcome).toHaveBeenCalledWith('alice', 7, 'imported'))
  })

  test('acknowledges an event for a read-only account without importing it', async () => {
    const { downloadFile, isReadOnly, send, setWorkoutOutcome } = setupWahoo(true)
    expect((await send()).status).toBe(200)
    await vi.waitFor(() => expect(isReadOnly).toHaveBeenCalledWith('alice'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(downloadFile).not.toHaveBeenCalled()
    expect(setWorkoutOutcome).not.toHaveBeenCalled()
  })
})

describe('setupStravaWebhook', () => {
  const SECRET = 'fake-session-secret'
  const PATH = `/webhooks/strava/${stravaWebhookPathToken(SECRET)}`

  const setupStrava = () => {
    const httpd = express()
    httpd.use(express.json())
    const enqueueActivityFetch = vi.fn(async () => {})
    const ensure = setupStravaWebhook({
      apiBaseUrl: 'https://aurboda.example.test/api',
      centralDb: { getUsernameByStravaAthleteId: async () => 'alice' } as unknown as CentralDb,
      getStravaCredentials: async () => ({ clientId: 'id', clientSecret: 'fake-client-secret' }),
      httpd,
      sessionSecret: SECRET,
      stravaQueue: { enqueueActivityFetch } as unknown as StravaQueue,
    })
    const send = (subscription_id: number) =>
      request(httpd)
        .post(PATH)
        .send({ aspect_type: 'create', object_id: 5, object_type: 'activity', owner_id: 6, subscription_id })
    return { enqueueActivityFetch, ensure, httpd, send }
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('registers the URL and verify token the router answers to', async () => {
    const { ensure, httpd } = setupStrava()
    await ensure()

    const deps = vi.mocked(createStravaWebhookManager).mock.calls[0][0]
    expect(deps.callbackUrl).toBe(`https://aurboda.example.test/api${PATH}`)
    expect(deps.verifyToken).toBe(stravaWebhookVerifyToken(SECRET))
    const res = await request(httpd).get(PATH).query({
      'hub.challenge': 'abc',
      'hub.mode': 'subscribe',
      'hub.verify_token': deps.verifyToken,
    })
    expect(res.body).toEqual({ 'hub.challenge': 'abc' })
  })

  test('takes any event until the subscription is known, then only its own', async () => {
    const { enqueueActivityFetch, ensure, send } = setupStrava()
    await send(1)
    await vi.waitFor(() => expect(enqueueActivityFetch).toHaveBeenCalledTimes(1))

    await ensure()
    stravaManager.subscriptionId.mockReturnValue(2)
    expect((await send(1)).status).toBe(200)
    await send(2)
    await vi.waitFor(() => expect(enqueueActivityFetch).toHaveBeenCalledTimes(2))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(enqueueActivityFetch).toHaveBeenCalledTimes(2)
  })
})
