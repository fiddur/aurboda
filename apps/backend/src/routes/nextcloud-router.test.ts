import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { createNextcloudRouter } from './nextcloud-router.ts'

const calendars = {
  data: [{ display_name: 'Home', href: '/dav/home/', selected: false }],
  success: true,
}

const buildApp = () => {
  const nextcloud = {
    disconnect: vi.fn(async () => ({ revoked: true, success: true })),
    getConnection: vi.fn(async () => ({ connected: false, success: true })),
    listCalendars: vi.fn(async () => calendars),
    pollLogin: vi.fn(async () => ({ connected: false, status: 'pending' as const, success: true })),
    setCalendars: vi.fn(async (_user: string, _hrefs: string[]) => calendars),
    startLogin: vi.fn(async (_user: string, _address: string) => ({
      expires_at: '2026-06-01T06:20:00.000Z',
      login_url: 'https://cloud.example.org/login/v2/flow/a',
      success: true,
    })),
  }
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use('/nextcloud', createNextcloudRouter(auth, nextcloud))
  return { app, nextcloud }
}

describe('/nextcloud', () => {
  test('answers and drops the connection', async () => {
    const { app, nextcloud } = buildApp()
    expect((await supertest(app).get('/nextcloud')).body).toEqual({ connected: false, success: true })
    expect((await supertest(app).delete('/nextcloud')).body).toEqual({ revoked: true, success: true })
    expect(nextcloud.disconnect).toHaveBeenCalledWith('tester')
  })

  test('starts and polls a sign-in', async () => {
    const { app, nextcloud } = buildApp()
    const start = await supertest(app).post('/nextcloud/login').send({ server_url: ' cloud.example.org ' })
    expect(start.status).toBe(200)
    expect(nextcloud.startLogin).toHaveBeenCalledWith('tester', 'cloud.example.org')
    const poll = await supertest(app).post('/nextcloud/login/poll')
    expect(poll.body).toEqual({ connected: false, status: 'pending', success: true })
  })

  test('lists and chooses the calendars', async () => {
    const { app, nextcloud } = buildApp()
    expect((await supertest(app).get('/nextcloud/calendars')).body).toEqual(calendars)
    const put = await supertest(app)
      .put('/nextcloud/calendars')
      .send({ hrefs: ['/dav/home/'] })
    expect(put.body).toEqual(calendars)
    expect(nextcloud.setCalendars).toHaveBeenCalledWith('tester', ['/dav/home/'])
  })

  test('refuses a body that is not valid', async () => {
    const { app, nextcloud } = buildApp()
    expect((await supertest(app).post('/nextcloud/login').send({ server_url: ' ' })).status).toBe(400)
    expect((await supertest(app).put('/nextcloud/calendars').send({})).status).toBe(400)
    expect(nextcloud.startLogin).not.toHaveBeenCalled()
    expect(nextcloud.setCalendars).not.toHaveBeenCalled()
  })

  test.each([
    [400, new NextcloudInputError('Nextcloud is not connected')],
    [502, new NextcloudApiError('Nextcloud answered 503', 503)],
  ])('answers %i with the reason', async (status, error) => {
    const { app, nextcloud } = buildApp()
    nextcloud.startLogin.mockRejectedValue(error)
    nextcloud.pollLogin.mockRejectedValue(error)
    nextcloud.listCalendars.mockRejectedValue(error)
    nextcloud.setCalendars.mockRejectedValue(error)
    const responses = [
      await supertest(app).post('/nextcloud/login').send({ server_url: 'x' }),
      await supertest(app).post('/nextcloud/login/poll'),
      await supertest(app).get('/nextcloud/calendars'),
      await supertest(app).put('/nextcloud/calendars').send({ hrefs: [] }),
    ]
    for (const response of responses) {
      expect(response.status).toBe(status)
      expect(response.body).toEqual({ error: error.message, success: false })
    }
  })
})
