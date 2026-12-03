import type { ChangelogRelease } from '@aurboda/api-spec'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import { createChangelogRouter } from './changelog-router.ts'

const release = (id: string): ChangelogRelease => ({
  date: id.slice(0, 10),
  id,
  items: [{ link: null, text: null, title: `Change in ${id}` }],
})

const RELEASES = [release('2026-12-03.2'), release('2026-12-03'), release('2026-11-20')]

const buildApp = () => {
  const app = express()
  app.use('/changelog', createChangelogRouter(RELEASES) as unknown as express.RequestHandler)
  return app
}

describe('GET /changelog', () => {
  test('lists the releases newest first, without authentication', async () => {
    const res = await supertest(buildApp()).get('/changelog')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ next_before: null, releases: RELEASES, success: true })
  })

  test('pages with limit and before', async () => {
    const first = await supertest(buildApp()).get('/changelog?limit=1')
    expect(first.body).toMatchObject({ next_before: '2026-12-03.2', releases: [RELEASES[0]] })
    const next = await supertest(buildApp()).get('/changelog?limit=1&before=2026-12-03.2')
    expect(next.body).toMatchObject({ next_before: '2026-12-03', releases: [RELEASES[1]] })
  })

  test('refuses a before that is not a release id', async () => {
    const res = await supertest(buildApp()).get('/changelog?before=yesterday')
    expect(res.status).toBe(400)
    expect(res.body.success).toBe(false)
  })
})
