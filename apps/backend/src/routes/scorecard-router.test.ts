import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import { createScorecardService } from '../services/scorecard/index.ts'
import { scorecardTemplates } from '../services/scorecard/templates.ts'
import { definition, fakeScorecardService } from '../test/fake-scorecard-deps.ts'
import { createScorecardRouter } from './scorecard-router.ts'

const buildApp = (service = fakeScorecardService()) => {
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'alice'
    next()
  }
  app.use(createScorecardRouter(auth, service) as unknown as express.RequestHandler)
  return supertest(app)
}

const body = {
  areas: [
    {
      id: 'aerobic',
      name: 'Aerobic',
      rows: [
        {
          id: 'vo2',
          name: 'VO2 max',
          reference: { female: 30, male: 50 },
          source: { metric: 'vo2_max', type: 'metric' },
        },
      ],
    },
  ],
  name: 'Mine',
}

describe('scorecard router', () => {
  test('GET answers null before a scorecard is set', async () => {
    const res = await buildApp().get('/scorecard').expect(200)
    expect(res.body).toEqual({ restorable: false, scorecard: null, success: true })
  })

  test('PUT saves with the defaults applied and answers the computed scorecard; GET reads it at `at`', async () => {
    const request = buildApp()
    const put = await request.put('/scorecard').send(body).expect(200)
    expect(put.body.scorecard).toMatchObject({
      areas: [
        {
          rows: [{ better: 'higher', points: 90, value: 45, window_months: 12 }],
          score: 90,
        },
      ],
      name: 'Mine',
      score: 90,
    })
    const get = await request.get('/scorecard?at=2026-05-02T00:00:00Z').expect(200)
    expect(get.body.scorecard).toMatchObject({ at: '2026-05-02T00:00:00.000Z', name: 'Mine' })
  })

  test('PUT refuses an invalid body and a duplicate id with 400', async () => {
    const request = buildApp()
    await request.put('/scorecard').send({ name: 'x' }).expect(400)
    const duplicate = await request
      .put('/scorecard')
      .send({ ...body, areas: [body.areas[0], body.areas[0]] })
      .expect(400)
    expect(duplicate.body).toEqual({ error: 'Duplicate area id "aerobic"', success: false })
  })

  test('GET refuses an invalid `at`', async () => {
    await buildApp().get('/scorecard?at=yesterday').expect(400)
  })

  test('DELETE and restore', async () => {
    const request = buildApp()
    await request.delete('/scorecard').expect(404)
    await request.post('/scorecard/restore').expect(404)
    await request.put('/scorecard').send(definition()).expect(200)
    await request.post('/scorecard/restore').expect(409)
    expect((await request.delete('/scorecard').expect(200)).body).toEqual({ success: true })
    expect((await request.get('/scorecard')).body).toEqual({
      restorable: true,
      scorecard: null,
      success: true,
    })
    const restored = await request.post('/scorecard/restore').expect(200)
    expect(restored.body.scorecard).toMatchObject({ name: 'Mine' })
  })

  test('GET /scorecard-templates lists the built-in templates', async () => {
    const res = await buildApp(createScorecardService()).get('/scorecard-templates').expect(200)
    expect(res.body).toEqual({ success: true, templates: scorecardTemplates })
  })
})
