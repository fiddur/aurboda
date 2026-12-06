import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { createMetricsRouter } from './metrics-router.ts'

vi.mock('../services/mutations.ts', () => ({
  addCustomMetric: vi.fn(),
  addMetric: vi.fn(),
  bulkAddMetrics: vi.fn(),
  deleteCustomMetric: vi.fn(),
  deleteMetric: vi.fn(),
  deleteMetricData: vi.fn(),
  getCustomMetrics: vi.fn(),
  updateCustomMetric: vi.fn(),
}))

vi.mock('../services/calorie-computation.ts', () => ({
  computeAndStoreCalories: vi.fn(),
  computeAndStoreCaloriesAll: vi.fn(),
}))

vi.mock('../services/audit-log.ts', () => ({ auditError: vi.fn(), auditInfo: vi.fn(), auditWarn: vi.fn() }))

const mutations = await import('../services/mutations.ts')
const calories = await import('../services/calorie-computation.ts')

const buildApp = () => {
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use(createMetricsRouter(auth) as unknown as express.RequestHandler)
  return app
}

describe('DELETE /metrics/:metric/data', () => {
  beforeEach(() => vi.clearAllMocks())

  test('answers the number deleted as deleted_count', async () => {
    vi.mocked(mutations.deleteMetricData).mockResolvedValue({
      deleted_count: 3,
      metric: 'weight',
      success: true,
    })

    const res = await supertest(buildApp()).delete('/metrics/weight/data')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ deleted_count: 3, metric: 'weight', success: true })
    expect(mutations.deleteMetricData).toHaveBeenCalledWith('tester', 'weight')
  })

  test('answers 400 for a computed metric', async () => {
    vi.mocked(mutations.deleteMetricData).mockResolvedValue({
      deleted_count: 0,
      error: 'computed',
      metric: 'strength_score',
      success: false,
    })

    const res = await supertest(buildApp()).delete('/metrics/strength_score/data')

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'computed', success: false })
  })
})

describe('POST /metrics/recalculate-calories', () => {
  beforeEach(() => vi.clearAllMocks())

  test('recomputes the given range', async () => {
    vi.mocked(calories.computeAndStoreCalories).mockResolvedValue({
      bmr_source: 'lab',
      points_computed: 4,
      points_stored: 4,
    } as Awaited<ReturnType<typeof calories.computeAndStoreCalories>>)

    const res = await supertest(buildApp())
      .post('/metrics/recalculate-calories')
      .send({ end: '2026-03-02T00:00:00Z', start: '2026-03-01T00:00:00Z' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ bmr_source: 'lab', points_computed: 4, points_stored: 4, success: true })
    expect(calories.computeAndStoreCalories).toHaveBeenCalledWith(
      'tester',
      new Date('2026-03-01T00:00:00Z'),
      new Date('2026-03-02T00:00:00Z'),
    )
  })

  test('starts a full recompute without a range', async () => {
    vi.mocked(calories.computeAndStoreCaloriesAll).mockResolvedValue(
      {} as Awaited<ReturnType<typeof calories.computeAndStoreCaloriesAll>>,
    )

    const res = await supertest(buildApp()).post('/metrics/recalculate-calories').send({})

    expect(res.status).toBe(200)
    expect(res.body.skipped_reason).toBe('full recomputation started in background')
    expect(calories.computeAndStoreCaloriesAll).toHaveBeenCalledWith('tester')
  })

  test('answers 400 for a start that is not a date-time, without computing', async () => {
    const res = await supertest(buildApp())
      .post('/metrics/recalculate-calories')
      .send({ end: '2026-03-02T00:00:00Z', start: 'yesterday' })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({
      details: { start: [expect.any(String)] },
      error: expect.stringMatching(/^Invalid request: start: /),
      success: false,
    })
    expect(calories.computeAndStoreCalories).not.toHaveBeenCalled()
    expect(calories.computeAndStoreCaloriesAll).not.toHaveBeenCalled()
  })
})
