import express from 'express'
import supertest from 'supertest'
import { expect, test, vi } from 'vitest'

import { errorResponseBody } from '../http-error.ts'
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

const errorAnswer: express.ErrorRequestHandler = (err, _req, res, _next) => {
  res.status(err.status).json(errorResponseBody(err, err.status))
}

const uploadFit = (file: Buffer, name: string) =>
  supertest(
    express()
      .use(
        createActivitiesRouter((req, _res, next) => {
          req.user = 'tester'
          next()
        }) as unknown as express.RequestHandler,
      )
      .use(errorAnswer),
  )
    .post('/activities/upload-fit')
    .attach('fit_file', file, name)

test('a small uploaded FIT file is read as sent', async () => {
  const start = new Date('2026-05-01T08:00:00Z')

  const response = await uploadFit(Buffer.from(encodeActivityFit({ start })), 'run.fit')

  expect(response.body).toMatchObject({
    data: { activity_type: 'running', start_time: start.toISOString() },
    success: true,
  })
})

test('a file that is not FIT is a 400 with what the parser says, unlogged', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const zip = Buffer.alloc(40)
  zip.set([0x50, 0x4b, 0x03, 0x04, 0x14])
  const response = await uploadFit(zip, 'export.zip')

  expect(response.status).toBe(400)
  expect(response.body).toEqual({ error: 'Not a FIT file: incorrect header size', success: false })
  expect(log).not.toHaveBeenCalled()
  log.mockRestore()
})

test('malformed bytes that crash the parser are a 400 without the crash message, which is logged', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const fit = Buffer.from(encodeActivityFit({ start: new Date('2026-05-01T08:00:00Z') }))
  const firstRecordHeader = 14
  fit[firstRecordHeader] = 0
  const response = await uploadFit(fit, 'broken.fit')

  expect(response.status).toBe(400)
  expect(response.body).toEqual({ error: 'Failed to parse FIT file', success: false })
  expect(log.mock.calls).toEqual([['POST /activities/upload-fit failed:', expect.any(TypeError)]])
  log.mockRestore()
})
