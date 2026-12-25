import express, { json } from 'express'
import request from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { WahooWebhookRouterDeps } from './webhook-router.ts'

import { createWahooWebhookRouter, wahooTokensMatch } from './webhook-router.ts'

const TOKEN = 'fake-webhook-token'

const setup = ({
  token = TOKEN as string | null,
  username = 'alice' as string | null,
  importWorkout = vi.fn(async () => 'imported' as const) as WahooWebhookRouterDeps['importWorkout'],
} = {}) => {
  const deps = {
    auditInfo: vi.fn(async () => {}),
    auditWarn: vi.fn(async () => {}),
    getUsernameByWahooUserId: vi.fn(async () => username),
    getWebhookToken: vi.fn(async () => token),
    importWorkout: vi.fn(importWorkout),
    logWarn: vi.fn(),
  }
  const app = express()
  app.use('/webhooks/wahoo', json(), createWahooWebhookRouter(deps))
  return { app, deps }
}

const event = (overrides: Record<string, unknown> = {}) => ({
  event: 'workout_summary',
  user: { id: 60462 },
  webhook_token: TOKEN,
  workout_summary: {
    file: { url: 'https://cdn.wahooligan.com/123.fit' },
    heart_rate_avg: '140.0',
    id: 99,
    workout: { id: 123, name: 'Morning ride' },
    workout_id: 123,
  },
  ...overrides,
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

describe('wahooTokensMatch', () => {
  test('matches only the same string', () => {
    expect(wahooTokensMatch(TOKEN, TOKEN)).toBe(true)
    expect(wahooTokensMatch(`${TOKEN}x`, TOKEN)).toBe(false)
    expect(wahooTokensMatch('', TOKEN)).toBe(false)
    expect(wahooTokensMatch(undefined, TOKEN)).toBe(false)
    expect(wahooTokensMatch(42, TOKEN)).toBe(false)
  })
})

describe('wahoo webhook router', () => {
  test('a wrong or missing token is refused 401 without the token in the log', async () => {
    const { app, deps } = setup()
    const wrong = await request(app)
      .post('/webhooks/wahoo')
      .send(event({ webhook_token: 'guess' }))
    expect(wrong.status).toBe(401)
    const missing = await request(app)
      .post('/webhooks/wahoo')
      .send(event({ webhook_token: undefined }))
    expect(missing.status).toBe(401)
    expect(JSON.stringify(deps.logWarn.mock.calls)).not.toContain('guess')
    expect(JSON.stringify(deps.logWarn.mock.calls)).not.toContain(TOKEN)
    expect(deps.getUsernameByWahooUserId).not.toHaveBeenCalled()
  })

  test('without a configured token every event is refused 401', async () => {
    const { app, deps } = setup({ token: null })
    const response = await request(app).post('/webhooks/wahoo').send(event())
    expect(response.status).toBe(401)
    expect(deps.logWarn).toHaveBeenCalledWith(expect.stringContaining('no wahoo_webhook_token'))
    expect(deps.importWorkout).not.toHaveBeenCalled()
  })

  test('an event that is not a workout summary is answered 200 and ignored', async () => {
    const { app, deps } = setup()
    const response = await request(app)
      .post('/webhooks/wahoo')
      .send(event({ event: 'user_updated' }))
    expect(response.status).toBe(200)
    expect(response.body).toEqual({ status: 'ok' })
    await settle()
    expect(deps.getUsernameByWahooUserId).not.toHaveBeenCalled()
  })

  test('an event for an unknown Wahoo user is answered 200 and ignored', async () => {
    const { app, deps } = setup({ username: null })
    const response = await request(app).post('/webhooks/wahoo').send(event())
    expect(response.status).toBe(200)
    await settle()
    expect(deps.getUsernameByWahooUserId).toHaveBeenCalledWith('60462')
    expect(deps.importWorkout).not.toHaveBeenCalled()
    expect(deps.logWarn).toHaveBeenCalledWith(expect.stringContaining('unknown Wahoo user'))
  })

  test('a workout summary for a known user is answered 200 and its file imported', async () => {
    const { app, deps } = setup()
    const response = await request(app).post('/webhooks/wahoo').send(event())
    expect(response.status).toBe(200)
    await settle()
    expect(deps.importWorkout).toHaveBeenCalledWith('alice', {
      fileUrl: 'https://cdn.wahooligan.com/123.fit',
      id: 123,
      name: 'Morning ride',
    })
    expect(deps.auditInfo).toHaveBeenCalledWith('alice', 'sync', 'Wahoo webhook: workout 123')
  })

  test("reads the documented event, whose workout id is the nested workout's", async () => {
    const { app, deps } = setup()
    const { workout_summary, ...rest } = event({ event: undefined, event_type: 'workout_summary' })
    const documented = { ...rest, workout_summary: { ...(workout_summary as object), workout_id: undefined } }
    expect((await request(app).post('/webhooks/wahoo').send(documented)).status).toBe(200)
    await settle()
    expect(deps.importWorkout).toHaveBeenCalledWith('alice', expect.objectContaining({ id: 123 }))
  })

  test("reads a null workout id as absent, and takes the nested workout's", async () => {
    const { app, deps } = setup()
    await request(app)
      .post('/webhooks/wahoo')
      .send(event({ workout_summary: { workout: { id: 5 }, workout_id: null } }))
    await settle()
    expect(deps.importWorkout).toHaveBeenCalledWith('alice', expect.objectContaining({ id: 5 }))
  })

  test("reads a null nested workout id as absent, and takes the summary's", async () => {
    const { app, deps } = setup()
    await request(app)
      .post('/webhooks/wahoo')
      .send(event({ workout_summary: { workout: { id: null }, workout_id: 7 } }))
    await settle()
    expect(deps.importWorkout).toHaveBeenCalledWith('alice', expect.objectContaining({ id: 7 }))
  })

  test('a summary that names no workout is answered 200 and ignored', async () => {
    const { app, deps } = setup()
    const response = await request(app)
      .post('/webhooks/wahoo')
      .send(event({ workout_summary: { id: 99, workout: { name: 'Ride' } } }))
    expect(response.status).toBe(200)
    await settle()
    expect(deps.getUsernameByWahooUserId).not.toHaveBeenCalled()
  })

  test('accepts the event type under event_type', async () => {
    const { app, deps } = setup()
    await request(app)
      .post('/webhooks/wahoo')
      .send(event({ event: undefined, event_type: 'workout_summary' }))
    await settle()
    expect(deps.importWorkout).toHaveBeenCalledTimes(1)
  })

  test('a summary without a file passes no file on', async () => {
    const { app, deps } = setup()
    await request(app)
      .post('/webhooks/wahoo')
      .send(event({ workout_summary: { id: 99, workout_id: 123 } }))
    await settle()
    expect(deps.importWorkout).toHaveBeenCalledWith('alice', { fileUrl: undefined, id: 123 })
  })

  test("one user's events are imported one at a time, in the order they came", async () => {
    const order: string[] = []
    let release = () => {}
    const first = new Promise<void>((resolve) => {
      release = resolve
    })
    const { app } = setup({
      importWorkout: async (_user, workout) => {
        order.push(`start ${workout.id}`)
        if (workout.id === 1) await first
        order.push(`end ${workout.id}`)
        return 'imported'
      },
    })
    await request(app)
      .post('/webhooks/wahoo')
      .send(event({ workout_summary: { workout_id: 1 } }))
    await request(app)
      .post('/webhooks/wahoo')
      .send(event({ workout_summary: { workout_id: 2 } }))
    await settle()
    expect(order).toEqual(['start 1'])
    release()
    await settle()
    expect(order).toEqual(['start 1', 'end 1', 'start 2', 'end 2'])
  })

  test('a failed import does not hold up the next event', async () => {
    const importWorkout = vi
      .fn<WahooWebhookRouterDeps['importWorkout']>()
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValueOnce('imported')
    const { app, deps } = setup({ importWorkout })
    await request(app).post('/webhooks/wahoo').send(event())
    await request(app).post('/webhooks/wahoo').send(event())
    await settle()
    expect(deps.importWorkout).toHaveBeenCalledTimes(2)
  })

  test('an import that throws is warned about in the user audit log', async () => {
    const { app, deps } = setup({
      importWorkout: async () => {
        throw new Error('db down')
      },
    })
    const response = await request(app).post('/webhooks/wahoo').send(event())
    expect(response.status).toBe(200)
    await settle()
    expect(deps.auditWarn).toHaveBeenCalledWith(
      'alice',
      'sync',
      'Wahoo webhook: importing workout 123 failed',
      { error: 'db down' },
    )
  })

  test('a body without a workout id is answered 200 and ignored', async () => {
    const { app, deps } = setup()
    const response = await request(app)
      .post('/webhooks/wahoo')
      .send(event({ workout_summary: null }))
    expect(response.status).toBe(200)
    await settle()
    expect(deps.getUsernameByWahooUserId).not.toHaveBeenCalled()
  })
})
