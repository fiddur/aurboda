import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import { createCategory, getCategoryById, isRecategorizing } from '../services/screentime-categories.ts'
import { createScreentimeCategoriesRouter } from './screentime-categories-router.ts'

vi.mock('../services/screentime-categories.ts', () => ({
  createCategory: vi.fn(),
  getCategoryById: vi.fn(),
  isRecategorizing: vi.fn(),
}))

const authMiddleware: express.RequestHandler = (req, _res, next) => {
  req.user = 'alice'
  next()
}

const buildApp = () => {
  const app = express()
  app.use(express.json())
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

describe('POST /screentime-categories', () => {
  test('passes exclude_from_screentime on, as PUT does', async () => {
    vi.mocked(createCategory).mockResolvedValue({
      color: null,
      created_at: new Date('2026-01-01T00:00:00Z'),
      exclude_from_screentime: true,
      id: '00000000-0000-4000-8000-000000000001',
      ignore_case: true,
      name: ['Idle'],
      rule_regex: null,
      rule_type: 'none',
      score: null,
      sort_order: 0,
      updated_at: new Date('2026-01-01T00:00:00Z'),
    } as unknown as Awaited<ReturnType<typeof createCategory>>)

    const res = await supertest(buildApp())
      .post('/screentime-categories')
      .send({ exclude_from_screentime: true, name: ['Idle'] })

    expect(res.status).toBe(201)
    expect(createCategory).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ exclude_from_screentime: true }),
    )
  })
})
