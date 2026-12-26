import { describe, expect, test, vi } from 'vitest'

vi.mock('../../services/audit-log', () => ({
  auditError: vi.fn(),
  auditInfo: vi.fn(),
  auditWarn: vi.fn(),
}))

import express from 'express'
import request from 'supertest'

import {
  createStravaWebhookRouter,
  type StravaWebhookRouterDeps,
  stravaWebhookBodyParser,
} from './webhook-router.ts'

const PATH_TOKEN = 'fake-path-token'
const CALLBACK_PATH = `/webhooks/strava/${PATH_TOKEN}`

const createDeps = (overrides?: Partial<StravaWebhookRouterDeps>): StravaWebhookRouterDeps => ({
  enqueueActivityFetch: vi.fn(),
  expectedSubscriptionId: () => 1,
  getUsernameByStravaAthleteId: vi.fn().mockResolvedValue('testuser'),
  handleDeauthorization: vi.fn(),
  pathToken: PATH_TOKEN,
  softDeleteStravaActivity: vi.fn(),
  verifyToken: 'test-verify-token',
  ...overrides,
})

const createApp = (deps: StravaWebhookRouterDeps) => {
  const app = express()
  app.use('/webhooks/strava', stravaWebhookBodyParser(PATH_TOKEN))
  app.use(express.json())
  app.use('/webhooks/strava', createStravaWebhookRouter(deps))
  return app
}

const activityDeleted = {
  aspect_type: 'delete',
  event_time: 1516126040,
  object_id: 12345678,
  object_type: 'activity',
  owner_id: 87654321,
  subscription_id: 1,
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50))

const expectUntouched = (deps: StravaWebhookRouterDeps) => {
  expect(deps.getUsernameByStravaAthleteId).not.toHaveBeenCalled()
  expect(deps.enqueueActivityFetch).not.toHaveBeenCalled()
  expect(deps.softDeleteStravaActivity).not.toHaveBeenCalled()
  expect(deps.handleDeauthorization).not.toHaveBeenCalled()
}

describe('Strava webhook router', () => {
  describe.each([
    ['another token', '/webhooks/strava/wrong-token'],
    ['no token', '/webhooks/strava'],
    ['something after the token', `${CALLBACK_PATH}/more`],
  ])('a path with %s', (_label, path) => {
    test('answers 404 to a validation with the right verify token', async () => {
      const res = await request(createApp(createDeps())).get(path).query({
        'hub.challenge': 'abc',
        'hub.mode': 'subscribe',
        'hub.verify_token': 'test-verify-token',
      })
      expect(res.status).toBe(404)
      expect(res.body).toEqual({ error: 'Not found', success: false })
    })

    test('answers 404 to an event and does nothing with it', async () => {
      const deps = createDeps()
      const res = await request(createApp(deps)).post(path).send(activityDeleted)
      expect(res.status).toBe(404)
      await settle()
      expectUntouched(deps)
    })

    test('answers 404 before reading the body', async () => {
      const res = await request(createApp(createDeps()))
        .post(path)
        .set('Content-Type', 'application/json')
        .send('{not json')
      expect(res.status).toBe(404)
    })
  })

  test('the router itself refuses a wrong token, whatever is mounted ahead of it', async () => {
    const deps = createDeps()
    const app = express()
    app.use(express.json())
    app.use('/webhooks/strava', createStravaWebhookRouter(deps))

    expect((await request(app).get('/webhooks/strava/wrong-token')).status).toBe(404)
    expect((await request(app).post('/webhooks/strava/wrong-token').send(activityDeleted)).status).toBe(404)
    await settle()
    expectUntouched(deps)
  })

  describe('GET /:token (subscription validation)', () => {
    test('responds with hub.challenge on valid verification', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const res = await request(app).get(CALLBACK_PATH).query({
        'hub.challenge': '15f7d1a91c1f40f8a748fd134752feb3',
        'hub.mode': 'subscribe',
        'hub.verify_token': 'test-verify-token',
      })

      expect(res.status).toBe(200)
      expect(res.body).toEqual({ 'hub.challenge': '15f7d1a91c1f40f8a748fd134752feb3' })
    })

    test.each([
      ['another length', 'wrong-token'],
      ['the same length', 'test-verify-tokem'],
    ])('responds 403 on an invalid verify token of %s', async (_label, verifyToken) => {
      const deps = createDeps()
      const app = createApp(deps)

      const res = await request(app).get(CALLBACK_PATH).query({
        'hub.challenge': 'abc',
        'hub.mode': 'subscribe',
        'hub.verify_token': verifyToken,
      })

      expect(res.status).toBe(403)
      expect(res.body).toEqual({ error: 'Invalid verification', success: false })
    })

    test.each([
      ['a mode other than subscribe', { 'hub.challenge': 'abc', 'hub.mode': 'unsubscribe' }],
      ['no challenge', { 'hub.mode': 'subscribe' }],
    ])('responds 400 to %s', async (_label, query) => {
      const app = createApp(createDeps())

      const res = await request(app)
        .get(CALLBACK_PATH)
        .query({ ...query, 'hub.verify_token': 'test-verify-token' })

      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
    })
  })

  describe('POST /:token (event handler)', () => {
    test('responds 200 immediately and enqueues activity fetch on create', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const res = await request(app).post(CALLBACK_PATH).send({
        aspect_type: 'create',
        event_time: 1516126040,
        object_id: 12345678,
        object_type: 'activity',
        owner_id: 87654321,
        subscription_id: 1,
      })

      expect(res.status).toBe(200)

      // Wait for async handler
      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(deps.getUsernameByStravaAthleteId).toHaveBeenCalledWith('87654321')
      expect(deps.enqueueActivityFetch).toHaveBeenCalledWith('testuser', '12345678', 1)
    })

    test('enqueues activity fetch on update', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      await request(app)
        .post(CALLBACK_PATH)
        .send({
          aspect_type: 'update',
          event_time: 1516126040,
          object_id: 12345678,
          object_type: 'activity',
          owner_id: 87654321,
          subscription_id: 1,
          updates: { title: 'New Title' },
        })

      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(deps.enqueueActivityFetch).toHaveBeenCalledWith('testuser', '12345678', 1)
    })

    test('soft-deletes activity on delete event', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      await request(app).post(CALLBACK_PATH).send({
        aspect_type: 'delete',
        event_time: 1516126040,
        object_id: 12345678,
        object_type: 'activity',
        owner_id: 87654321,
        subscription_id: 1,
      })

      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(deps.softDeleteStravaActivity).toHaveBeenCalledWith('testuser', '12345678')
    })

    test('handles athlete deauthorization', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      await request(app).post(CALLBACK_PATH).send({
        aspect_type: 'delete',
        event_time: 1516126040,
        object_id: 87654321,
        object_type: 'athlete',
        owner_id: 87654321,
        subscription_id: 1,
      })

      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(deps.handleDeauthorization).toHaveBeenCalledWith('87654321')
    })

    test('ignores events for unknown athletes', async () => {
      const deps = createDeps({
        getUsernameByStravaAthleteId: vi.fn().mockResolvedValue(null),
      })
      const app = createApp(deps)

      await request(app).post(CALLBACK_PATH).send({
        aspect_type: 'create',
        event_time: 1516126040,
        object_id: 12345678,
        object_type: 'activity',
        owner_id: 99999,
        subscription_id: 1,
      })

      await new Promise((resolve) => setTimeout(resolve, 50))

      expect(deps.enqueueActivityFetch).not.toHaveBeenCalled()
    })

    const postRaw = (app: express.Express, body: string) =>
      request(app).post(CALLBACK_PATH).set('Content-Type', 'application/json').send(body)

    test.each([
      ['another subscription', { ...activityDeleted, subscription_id: 2 }],
      ['no subscription', { ...activityDeleted, subscription_id: undefined }],
    ])('acknowledges and ignores an event of %s', async (_label, event) => {
      const deps = createDeps()
      const res = await request(createApp(deps)).post(CALLBACK_PATH).send(event)
      expect(res.status).toBe(200)
      expect(res.text).toBe('EVENT_RECEIVED')
      await settle()
      expectUntouched(deps)
    })

    test('processes an event of any subscription while the own one is not known', async () => {
      const deps = createDeps({ expectedSubscriptionId: () => undefined })
      await request(createApp(deps))
        .post(CALLBACK_PATH)
        .send({ ...activityDeleted, subscription_id: 2 })
      await settle()
      expect(deps.softDeleteStravaActivity).toHaveBeenCalledWith('testuser', '12345678')
    })

    test('passes 64-bit ids exactly on create', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      const res = await postRaw(
        app,
        '{"aspect_type":"create","event_time":1516126040,"object_id":9007199254740993,"object_type":"activity","owner_id":9223372036854775807,"subscription_id":1}',
      )
      expect(res.status).toBe(200)
      expect(res.text).toBe('EVENT_RECEIVED')
      await settle()

      expect(deps.getUsernameByStravaAthleteId).toHaveBeenCalledWith('9223372036854775807')
      expect(deps.enqueueActivityFetch).toHaveBeenCalledWith('testuser', '9007199254740993', 1)
    })

    test('passes 64-bit ids exactly on delete', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      await postRaw(
        app,
        '{"aspect_type":"delete","event_time":1516126040,"object_id":9007199254740993,"object_type":"activity","owner_id":9223372036854775807,"subscription_id":1}',
      )
      await settle()

      expect(deps.getUsernameByStravaAthleteId).toHaveBeenCalledWith('9223372036854775807')
      expect(deps.softDeleteStravaActivity).toHaveBeenCalledWith('testuser', '9007199254740993')
    })

    test('passes a 64-bit athlete id exactly on deauthorization', async () => {
      const deps = createDeps()
      const app = createApp(deps)

      await postRaw(
        app,
        '{"aspect_type":"delete","event_time":1516126040,"object_id":9223372036854775807,"object_type":"athlete","owner_id":9223372036854775807,"subscription_id":1}',
      )
      await settle()

      expect(deps.handleDeauthorization).toHaveBeenCalledWith('9223372036854775807')
    })

    test.each([
      [
        'a non-numeric owner_id',
        '{"subscription_id":1,"aspect_type":"create","object_id":1,"object_type":"activity","owner_id":"abc"}',
      ],
      [
        'a fractional owner_id',
        '{"subscription_id":1,"aspect_type":"create","object_id":1,"object_type":"activity","owner_id":1.5}',
      ],
      [
        'an object as object_id',
        '{"subscription_id":1,"aspect_type":"create","object_id":{},"object_type":"activity","owner_id":2}',
      ],
      [
        'an owner_id above int64',
        '{"subscription_id":1,"aspect_type":"create","object_id":1,"object_type":"activity","owner_id":9223372036854775808}',
      ],
      [
        'an athlete owner_id above int64',
        '{"subscription_id":1,"aspect_type":"delete","object_id":1,"object_type":"athlete","owner_id":9223372036854775808}',
      ],
      [
        'a non-numeric athlete owner_id',
        '{"subscription_id":1,"aspect_type":"delete","object_id":1,"object_type":"athlete","owner_id":"abc"}',
      ],
    ])('ignores an event with %s', async (_, body) => {
      const deps = createDeps()
      const app = createApp(deps)

      const res = await postRaw(app, body)
      expect(res.status).toBe(200)
      await settle()

      expectUntouched(deps)
    })
  })
})
