import type { RequestHandler } from 'express'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { ArchiveImportDeps } from '../services/archive-imports/index.ts'

import { fakeArchiveImport } from '../test/fake-archive-import-deps.ts'
import { createArchiveImportsRouter } from './archive-imports-router.ts'

const auth: RequestHandler = (req, _res, next) => {
  req.user = 'tester'
  next()
}

const setup = (override: Partial<ArchiveImportDeps> = {}) => {
  const fake = fakeArchiveImport()
  const server = express()
  server.use(express.json({ limit: '10mb' }))
  server.use('/archive-imports', createArchiveImportsRouter(auth, { ...fake.deps, ...override }))
  return { fake, http: supertest(server) }
}

const CSV =
  'Activity ID,Activity Date,Filename\n1,"Mar 4, 2019, 7:12:34 AM",activities/1.gpx\n2,"Mar 5, 2019, 7:12:34 AM",\n'
const UNKNOWN = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'

describe('/archive-imports', () => {
  test('GET /sources lists the sources, not a run called "sources"', async () => {
    const { http } = setup()
    const response = await http.get('/archive-imports/sources')

    expect(response.status).toBe(200)
    expect(response.body.data[0]).toMatchObject({ id: 'strava', name: 'Strava' })
  })

  test('start, send the index, check, complete; then read the run, its items and the list', async () => {
    const { http } = setup()

    const started = await http.post('/archive-imports').send({ source: 'strava' })
    expect(started.status).toBe(201)
    const id = started.body.data.id as string

    const index = await http
      .post(`/archive-imports/${id}/files`)
      .send({ content_base64: Buffer.from(CSV).toString('base64'), path: 'activities.csv' })
    expect(index.status).toBe(200)
    expect(index.body.data).toMatchObject({
      outcome: 'indexed',
      path: 'activities.csv',
      run: { counts: { indexed: 2 } },
    })

    const check = await http
      .post(`/archive-imports/${id}/check`)
      .send({ paths: ['activities.csv', 'activities/1.gpx', 'media/2.jpg'] })
    expect(check.body).toEqual({ data: { needed: ['activities.csv', 'activities/1.gpx'] }, success: true })

    const completed = await http.post(`/archive-imports/${id}/complete`)
    expect(completed.status).toBe(200)
    expect(completed.body.data).toMatchObject({ counts: { imported: 2, skipped: 0 }, status: 'completed' })

    expect((await http.get(`/archive-imports/${id}`)).body.data).toMatchObject({ id, status: 'completed' })
    const items = await http.get(`/archive-imports/${id}/items?outcome=imported&limit=5`)
    expect(items.body.data).toContainEqual(
      expect.objectContaining({
        key: 'activities/1.gpx',
        message: 'Imported from activities.csv without its file; choose the archive again to add it',
      }),
    )
    const runs = await http.get('/archive-imports?source=strava')
    expect(runs.body.data.map((run: { id: string }) => run.id)).toEqual([id])
  })

  test('an unknown or malformed id is 404; a completed run is 409 for files', async () => {
    const { http } = setup()
    expect((await http.get(`/archive-imports/${UNKNOWN}`)).status).toBe(404)
    expect((await http.get('/archive-imports/nope/items')).status).toBe(404)
    expect((await http.post(`/archive-imports/${UNKNOWN}/complete`)).status).toBe(404)

    const id = (await http.post('/archive-imports').send({ source: 'strava' })).body.data.id
    await http.post(`/archive-imports/${id}/complete`)
    const late = await http
      .post(`/archive-imports/${id}/files`)
      .send({ content_base64: '', path: 'activities.csv' })
    expect(late.status).toBe(409)
    expect(late.body.success).toBe(false)
  })

  test('invalid bodies and queries are 400s', async () => {
    const { http } = setup()
    const id = (await http.post('/archive-imports').send({ source: 'strava' })).body.data.id

    expect((await http.post('/archive-imports').send({ source: 'suunto' })).status).toBe(400)
    expect((await http.post(`/archive-imports/${id}/check`).send({ paths: [] })).status).toBe(400)
    expect((await http.get('/archive-imports?limit=51')).status).toBe(400)
    expect((await http.get(`/archive-imports/${id}/items?outcome=lost`)).status).toBe(400)
    const notBase64 = await http
      .post(`/archive-imports/${id}/files`)
      .send({ content_base64: '%%%', path: 'activities.csv' })
    expect(notBase64.status).toBe(400)
    expect(notBase64.body.error).toBe('content_base64 is not valid base64')
  })

  test('a file still being imported is 503 with Retry-After', async () => {
    const { http } = setup({ inFlight: { join: async () => ({ done: false }) } })
    const id = (await http.post('/archive-imports').send({ source: 'strava' })).body.data.id

    const response = await http
      .post(`/archive-imports/${id}/files`)
      .send({ content_base64: Buffer.from(CSV).toString('base64'), path: 'activities.csv' })

    expect(response.status).toBe(503)
    expect(response.headers['retry-after']).toBe('5')
    expect(response.body).toEqual({
      error: 'Still importing this file: send it again in a few seconds to get its outcome',
      success: false,
    })
  })
})
