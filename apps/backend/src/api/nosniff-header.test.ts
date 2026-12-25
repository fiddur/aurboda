import type { NextFunction, Request, Response } from 'express'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import { noSniff } from './nosniff-header.ts'

const app = express()
app.use(noSniff)
app.get('/ok', (_req, res) => {
  res.json({ success: true })
})
app.get('/boom', () => {
  throw new Error('boom')
})
app.use((_err: Error, _req: Request, res: Response, _next: NextFunction) => {
  res.status(500).json({ error: 'boom' })
})

describe('noSniff', () => {
  test.each([
    ['/ok', 200],
    ['/boom', 500],
    ['/nothing-here', 404],
  ])('%s answers %i with nosniff', async (path, status) => {
    const response = await supertest(app).get(path)
    expect(response.status).toBe(status)
    expect(response.headers['x-content-type-options']).toBe('nosniff')
  })
})
