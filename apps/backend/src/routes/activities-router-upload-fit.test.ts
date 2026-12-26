import express from 'express'
import supertest from 'supertest'
import { expect, test, vi } from 'vitest'

import { encodeActivityFit } from '../services/archive-imports/__fixtures__/garmin-fit.ts'
import { createActivitiesRouter } from './activities-router.ts'

vi.mock('../services/mutations.ts', () => ({
  addActivity: vi.fn().mockResolvedValue({ id: '9d0124e7-d161-4855-a54f-fa8bdb45c4f2', success: true }),
  deleteActivity: vi.fn(),
  mergeActivities: vi.fn(),
  restoreActivity: vi.fn(),
  updateActivity: vi.fn(),
}))

vi.mock('../db/index.ts', () => ({ insertTimeSeries: vi.fn() }))

test('a small uploaded FIT file is read as sent', async () => {
  const app = express()
  app.use(
    createActivitiesRouter((req, _res, next) => {
      req.user = 'tester'
      next()
    }) as unknown as express.RequestHandler,
  )
  const start = new Date('2026-05-01T08:00:00Z')

  const response = await supertest(app)
    .post('/activities/upload-fit')
    .attach('fit_file', Buffer.from(encodeActivityFit({ start })), 'run.fit')

  expect(response.body).toMatchObject({
    data: { activity_type: 'running', start_time: start.toISOString() },
    success: true,
  })
})
