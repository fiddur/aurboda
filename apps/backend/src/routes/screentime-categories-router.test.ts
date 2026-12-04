import { defaultScreentimeCategories } from '@aurboda/api-spec'
import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as ScreentimeCategoriesModule from '../services/screentime-categories.ts'

import {
  AwCategoryFetchError,
  createCategory,
  fetchAwCategories,
  getCategoryById,
  importFromActivityWatch,
  isRecategorizing,
  PRIVATE_ACTIVITYWATCH_ADDRESS_MESSAGE,
} from '../services/screentime-categories.ts'
import { createScreentimeCategoriesRouter } from './screentime-categories-router.ts'

vi.mock('../services/screentime-categories.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ScreentimeCategoriesModule>()),
  createCategory: vi.fn(),
  fetchAwCategories: vi.fn(),
  getCategoryById: vi.fn(),
  importFromActivityWatch: vi.fn(),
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
    vi.mocked(isRecategorizing).mockResolvedValue(true)

    const res = await supertest(buildApp()).get('/screentime-categories/recategorization')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ running: true, success: true })
    expect(isRecategorizing).toHaveBeenCalledWith('alice')
    expect(getCategoryById).not.toHaveBeenCalled()
  })

  test('reports false when nothing runs', async () => {
    vi.mocked(isRecategorizing).mockResolvedValue(false)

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

describe('GET /screentime-categories/defaults', () => {
  test('answers the default categories, not as a category id', async () => {
    const res = await supertest(buildApp()).get('/screentime-categories/defaults')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: defaultScreentimeCategories, success: true })
    expect(getCategoryById).not.toHaveBeenCalled()
  })
})

describe('POST /screentime-categories/import-activitywatch', () => {
  beforeEach(() => {
    vi.mocked(fetchAwCategories).mockReset()
    vi.mocked(importFromActivityWatch).mockReset()
  })

  test.each([
    { message: PRIVATE_ACTIVITYWATCH_ADDRESS_MESSAGE, status: 400 as const },
    { message: 'Could not reach ActivityWatch at http://aw.lan:5600 (ECONNREFUSED)', status: 502 as const },
  ])('answers a failed fetch with $status and its message', async ({ message, status }) => {
    vi.mocked(fetchAwCategories).mockRejectedValue(new AwCategoryFetchError(message, status))

    const res = await supertest(buildApp())
      .post('/screentime-categories/import-activitywatch')
      .send({ url: 'http://aw.lan:5600' })

    expect(res.status).toBe(status)
    expect(res.body).toEqual({ error: message, success: false })
    expect(fetchAwCategories).toHaveBeenCalledWith('http://aw.lan:5600')
    expect(importFromActivityWatch).not.toHaveBeenCalled()
  })

  test('imports the fetched categories', async () => {
    const awWork = { name: ['Work'], rule: { type: 'none' as const } }
    const created = new Date('2026-12-01T10:00:00Z')
    vi.mocked(fetchAwCategories).mockResolvedValue([awWork])
    vi.mocked(importFromActivityWatch).mockResolvedValue([
      {
        created_at: created,
        id: 'cat-1',
        ignore_case: true,
        name: ['Work'],
        rule_type: 'none',
        sort_order: 0,
        updated_at: created,
      },
    ])

    const res = await supertest(buildApp())
      .post('/screentime-categories/import-activitywatch')
      .send({ replace: true, url: 'https://aw.example.org' })

    expect(res.status).toBe(200)
    expect(res.body.data).toMatchObject([{ id: 'cat-1', name: ['Work'] }])
    expect(importFromActivityWatch).toHaveBeenCalledWith('alice', [awWork], true)
  })
})
