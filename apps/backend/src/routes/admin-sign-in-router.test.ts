import express, { type RequestHandler } from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { SignInSettingsAdmin } from '../services/sign-in-settings.ts'

import { createAdminSignInRouter } from './admin-sign-in-router.ts'

const pass: RequestHandler = (req, _res, next) => {
  req.user = 'root'
  next()
}
const forbid: RequestHandler = (_req, res) => {
  res.status(403).json({ error: 'Forbidden', success: false })
}

const setup = (admin: RequestHandler = pass) => {
  const settings: SignInSettingsAdmin = {
    read: vi.fn(async () => ({ dynamic_registration: true })),
    update: vi.fn(async (_admin, body) => ({ dynamic_registration: body.dynamic_registration ?? true })),
  }
  const app = express()
  app.use(express.json())
  app.use('/admin/sign-in-settings', createAdminSignInRouter(pass, admin, settings))
  return { app, settings }
}

describe('admin sign-in settings router', () => {
  test('GET answers the settings', async () => {
    const { app } = setup()
    const response = await supertest(app).get('/admin/sign-in-settings')
    expect(response.body).toEqual({ settings: { dynamic_registration: true }, success: true })
  })

  test('PATCH changes them as the signed-in admin', async () => {
    const { app, settings } = setup()
    const response = await supertest(app)
      .patch('/admin/sign-in-settings')
      .send({ dynamic_registration: false })
    expect(response.body).toEqual({ settings: { dynamic_registration: false }, success: true })
    expect(settings.update).toHaveBeenCalledWith('root', { dynamic_registration: false })
  })

  test('PATCH refuses a body that is not the schema', async () => {
    const { app, settings } = setup()
    const response = await supertest(app)
      .patch('/admin/sign-in-settings')
      .send({ dynamic_registration: 'no' })
    expect(response.status).toBe(400)
    expect(settings.update).not.toHaveBeenCalled()
  })

  test('a non-admin is refused', async () => {
    const { app, settings } = setup(forbid)
    expect((await supertest(app).get('/admin/sign-in-settings')).status).toBe(403)
    expect((await supertest(app).patch('/admin/sign-in-settings').send({})).status).toBe(403)
    expect(settings.read).not.toHaveBeenCalled()
  })
})
