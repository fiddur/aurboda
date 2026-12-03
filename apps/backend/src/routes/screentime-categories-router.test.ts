import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import { getCategoryById, isRecategorizing } from '../services/screentime-categories.ts'
import { createScreentimeCategoriesRouter } from './screentime-categories-router.ts'

vi.mock('../services/screentime-categories.ts', () => ({
  getCategoryById: vi.fn(),
  isRecategorizing: vi.fn(),
}))

const authMiddleware: express.RequestHandler = (req, _res, next) => {
  req.user = 'alice'
  next()
}

const buildApp = () => {
  const app = express()
  app.use(
    '/screentime-categories',
    createScreentimeCategoriesRouter(authMiddleware) as unknown as express.RequestHandler,
  )
  return app
}

describe('GET /screentime-categories/recategorization', () => {
  test("reports whether the user's recategorization is running, not as a category id", async () => {
    vi.mocked(isRecategorizing).mockReturnValue(true)

    const res = await supertest(buildApp()).get('/screentime-categories/recategorization')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ running: true, success: true })
    expect(isRecategorizing).toHaveBeenCalledWith('alice')
    expect(getCategoryById).not.toHaveBeenCalled()
  })

  test('reports false when nothing runs', async () => {
    vi.mocked(isRecategorizing).mockReturnValue(false)

    const res = await supertest(buildApp()).get('/screentime-categories/recategorization')

    expect(res.body).toEqual({ running: false, success: true })
  })
})
