import type { Request, Response } from 'express'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import { ROBOTS_HEADER, robotsNoindex } from './robots-header.ts'

describe('robotsNoindex', () => {
  test('sets noindex and passes the request on', () => {
    const headers = new Map<string, string>()
    const res = { setHeader: (name: string, value: string) => headers.set(name, value) }
    let nexted = false
    robotsNoindex({} as Request, res as unknown as Response, () => {
      nexted = true
    })
    expect(headers.get(ROBOTS_HEADER)).toBe('noindex')
    expect(nexted).toBe(true)
  })

  test('the header survives an error handler and an unmatched route', async () => {
    const app = express()
    app.use(robotsNoindex)
    app.get('/boom', () => {
      throw new Error('boom')
    })
    app.use((_err: Error, _req: Request, res: Response, _next: express.NextFunction) => {
      res.status(500).json({ error: 'boom' })
    })
    const failed = await supertest(app).get('/boom')
    expect(failed.status).toBe(500)
    expect(failed.headers['x-robots-tag']).toBe('noindex')
    const missing = await supertest(app).get('/nothing-here')
    expect(missing.status).toBe(404)
    expect(missing.headers['x-robots-tag']).toBe('noindex')
  })
})
