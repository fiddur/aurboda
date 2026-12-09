import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { ScreentimeCategory } from '../db/types.ts'

import {
  getDistinctApps,
  getProductivityById,
  getProductivitySegments,
  getScreentimeCategoryById,
} from '../db/index.ts'
import { createProductivityRouter } from './productivity-router.ts'

vi.mock('../db/index.ts', () => ({
  getDistinctApps: vi.fn(),
  getProductivityBucketed: vi.fn(),
  getProductivityById: vi.fn(),
  getProductivitySegments: vi.fn(),
  getScreentimeCategoryById: vi.fn(),
}))

const authMiddleware: express.RequestHandler = (req, _res, next) => {
  req.user = 'alice'
  next()
}

const buildApp = () => {
  const app = express()
  app.use('/productivity', createProductivityRouter(authMiddleware) as unknown as express.RequestHandler)
  return app
}

const CATEGORY_ID = '11111111-1111-4111-8111-111111111111'

const app = {
  activity: 'vscode',
  last_seen: new Date('2026-12-01T10:00:00Z'),
  record_count: 2,
  resolved_category: ['Work', 'Programming'],
  total_duration_sec: 600,
}

describe('GET /productivity/apps', () => {
  beforeEach(() => {
    vi.mocked(getDistinctApps).mockReset().mockResolvedValue([app])
    vi.mocked(getScreentimeCategoryById).mockReset()
  })

  test('lists every app without a category', async () => {
    const res = await supertest(buildApp()).get('/productivity/apps')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: [{ ...app, last_seen: '2026-12-01T10:00:00.000Z' }], success: true })
    expect(getDistinctApps).toHaveBeenCalledWith('alice', undefined)
    expect(getScreentimeCategoryById).not.toHaveBeenCalled()
  })

  test("narrows to the category's path with category_id", async () => {
    vi.mocked(getScreentimeCategoryById).mockResolvedValue({
      id: CATEGORY_ID,
      name: ['Work'],
    } as ScreentimeCategory)

    const res = await supertest(buildApp()).get(`/productivity/apps?category_id=${CATEGORY_ID}`)

    expect(res.status).toBe(200)
    expect(getScreentimeCategoryById).toHaveBeenCalledWith('alice', CATEGORY_ID)
    expect(getDistinctApps).toHaveBeenCalledWith('alice', ['Work'])
  })

  test('answers 404 for a category that does not exist', async () => {
    vi.mocked(getScreentimeCategoryById).mockResolvedValue(null)

    const res = await supertest(buildApp()).get(`/productivity/apps?category_id=${CATEGORY_ID}`)

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Category not found', success: false })
    expect(getDistinctApps).not.toHaveBeenCalled()
  })

  test('answers 400 for a category_id that is not a uuid', async () => {
    const res = await supertest(buildApp()).get('/productivity/apps?category_id=Work')

    expect(res.status).toBe(400)
    expect(getDistinctApps).not.toHaveBeenCalled()
  })
})

describe('GET /productivity/:id', () => {
  const RECORD_ID = '22222222-2222-4222-8222-222222222222'
  const start = new Date('2026-12-01T10:00:00Z')
  const record = {
    activity: 'Firefox',
    duration_sec: 600,
    end_time: new Date('2026-12-01T10:10:00Z'),
    id: RECORD_ID,
    start_time: start,
  }

  beforeEach(() => {
    vi.mocked(getProductivityById).mockReset().mockResolvedValue(record)
    vi.mocked(getProductivitySegments).mockReset().mockResolvedValue([])
  })

  test('adds the stored parts with their offsets and categories', async () => {
    vi.mocked(getProductivitySegments).mockResolvedValue([
      {
        context: 'git.example',
        duration_sec: 420,
        end_time: new Date('2026-12-01T10:10:00Z'),
        productivity_id: RECORD_ID,
        resolved_category: ['Work'],
        start_time: new Date('2026-12-01T10:03:00Z'),
        title: 'Repository',
      },
      {
        duration_sec: 180,
        end_time: new Date('2026-12-01T10:03:00Z'),
        productivity_id: RECORD_ID,
        resolved_category: null,
        start_time: start,
      },
    ])

    const res = await supertest(buildApp()).get(`/productivity/${RECORD_ID}`)

    expect(res.status).toBe(200)
    expect(getProductivitySegments).toHaveBeenCalledWith('alice', [RECORD_ID])
    expect(res.body.data.parts).toEqual([
      {
        context: 'git.example',
        duration_sec: 420,
        offset_sec: 180,
        resolved_category: ['Work'],
        title: 'Repository',
      },
      { duration_sec: 180, offset_sec: 0 },
    ])
  })

  test('leaves parts out for a record without stored parts', async () => {
    const res = await supertest(buildApp()).get(`/productivity/${RECORD_ID}`)

    expect(res.status).toBe(200)
    expect(res.body.data).not.toHaveProperty('parts')
  })
})
