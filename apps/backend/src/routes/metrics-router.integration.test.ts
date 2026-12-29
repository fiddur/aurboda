import { measurementsResponseSchema, metricListResponseSchema } from '@aurboda/api-spec'
import express from 'express'
import supertest from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { getCustomMetricByName, insertCustomMetricDefinition } from '../db/custom-metrics.ts'
import { insertActivity, upsertUserSettings } from '../db/index.ts'
import { insertTimeSeries } from '../db/time-series.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { createMetricsRouter } from './metrics-router.ts'

const CONTAINER_TIMEOUT = 120_000

const buildApp = (user: string) => {
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = user
    next()
  }
  app.use(createMetricsRouter(auth) as unknown as express.RequestHandler)
  return app
}

describe('PATCH /metrics/custom/:name', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('persists min_value and max_value, and null clears them', async () => {
    const user = getTestUser()
    await insertCustomMetricDefinition(user, { name: 'mood', unit: 'score' })
    const request = supertest(buildApp(user))

    const set = await request.patch('/metrics/custom/mood').send({ max_value: 10, min_value: 1 })
    expect(set.status).toBe(200)
    expect(await getCustomMetricByName(user, 'mood')).toMatchObject({ max_value: 10, min_value: 1 })

    const cleared = await request.patch('/metrics/custom/mood').send({ min_value: null })
    expect(cleared.status).toBe(200)
    const metric = await getCustomMetricByName(user, 'mood')
    expect(metric?.min_value).toBeUndefined()
    expect(metric?.max_value).toBe(10)
  })

  test('sets better, and rejects a value outside higher, lower and neutral', async () => {
    const user = getTestUser()
    await insertCustomMetricDefinition(user, { name: 'pain', unit: 'score' })
    const request = supertest(buildApp(user))

    const set = await request.patch('/metrics/custom/pain').send({ better: 'lower' })
    expect(set.status).toBe(200)
    expect(set.body.data).toMatchObject({ better: 'lower', name: 'pain' })

    const invalid = await request.patch('/metrics/custom/pain').send({ better: 'down' })
    expect(invalid.status).toBe(400)
    expect((await getCustomMetricByName(user, 'pain'))?.better).toBe('lower')
  })
})

describe('POST /metrics/custom', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('refuses an alias of a catalogue metric unless separate_metric is given', async () => {
    const user = getTestUser()
    const request = supertest(buildApp(user))

    const refused = await request.post('/metrics/custom').send({ name: 'ldl', unit: 'mg/dL' })
    expect(refused.status).toBe(400)
    expect(refused.body.error).toContain('"ldl" is the built-in metric "ldl_cholesterol"')
    expect(await getCustomMetricByName(user, 'ldl')).toBeNull()

    const created = await request
      .post('/metrics/custom')
      .send({ name: 'ldl', separate_metric: true, unit: 'mg/dL' })
    expect(created.status).toBe(200)
    expect(created.body.data).toEqual({ name: 'ldl', unit: 'mg/dL' })
    expect(await getCustomMetricByName(user, 'ldl')).toMatchObject({ name: 'ldl', unit: 'mg/dL' })
  })
})

describe('POST /metrics', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('answers 400 with the message when the write is refused', async () => {
    const request = supertest(buildApp(getTestUser()))

    const refused = await request
      .post('/metrics')
      .send({ metric: 'strength_score', time: '2026-01-15T08:00:00.000Z', value: 90 })
    expect(refused.status).toBe(400)
    expect(refused.body).toMatchObject({
      error: '"strength_score" is calculated by Aurboda and cannot be written.',
      success: false,
    })
  })

  test('answers 200 when the write is accepted', async () => {
    const request = supertest(buildApp(getTestUser()))

    const accepted = await request
      .post('/metrics')
      .send({ metric: 'weight', time: '2026-01-15T08:00:00.000Z', value: 72 })
    expect(accepted.status).toBe(200)
    expect(accepted.body).toMatchObject({ metric: 'weight', success: true, value: 72 })
  })
})

describe('GET /daily-summary', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  // 06:30 on 3 Nov in Tokyo, still 2 Nov in UTC
  const seedTokyoMorningSteps = (user: string) =>
    insertTimeSeries(user, [
      { metric: 'steps', source: 'aurboda', time: new Date('2026-11-02T21:30:00Z'), value: 12345 },
    ])

  test('counts the day in the tz query parameter', async () => {
    const user = getTestUser()
    await seedTokyoMorningSteps(user)

    const res = await supertest(buildApp(user)).get('/daily-summary?date=2026-11-03&tz=Asia/Tokyo')
    expect(res.status).toBe(200)
    expect(res.body.data.steps.total).toBe(12345)
  })

  test('uses the UTC day without tz or a stored timezone', async () => {
    const user = getTestUser()
    await seedTokyoMorningSteps(user)

    const res = await supertest(buildApp(user)).get('/daily-summary?date=2026-11-03')
    expect(res.status).toBe(200)
    expect(res.body.data.steps.total).toBe(0)
  })

  test("falls back to the user's stored device_timezone", async () => {
    const user = getTestUser()
    await seedTokyoMorningSteps(user)
    await upsertUserSettings(user, { device_timezone: 'Asia/Tokyo' })

    const res = await supertest(buildApp(user)).get('/daily-summary?date=2026-11-03')
    expect(res.status).toBe(200)
    expect(res.body.data.steps.total).toBe(12345)
  })

  test('rejects an unknown tz with 400', async () => {
    const user = getTestUser()

    const res = await supertest(buildApp(user)).get('/daily-summary?date=2026-11-03&tz=Not/AZone')
    expect(res.status).toBe(400)
  })
})

describe('GET /sleep-debt', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('returns the debt per date for the range', async () => {
    const user = getTestUser()
    await insertActivity(user, {
      activity_type: 'sleep',
      end_time: new Date('2026-11-03T06:00:00Z'),
      external_id: 'oura-sleep-2026-11-03',
      source: 'oura',
      start_time: new Date('2026-11-03T00:00:00Z'),
    })

    const res = await supertest(buildApp(user)).get('/sleep-debt?start=2026-11-02&end=2026-11-03&tz=UTC')

    expect(res.status).toBe(200)
    expect(res.body.data).toEqual({
      days: [
        { date: '2026-11-02', debt_minutes: 0, severity: 'none', slept_minutes: null },
        { date: '2026-11-03', debt_minutes: 120, severity: 'mild', slept_minutes: 360 },
      ],
      debt_minutes: 120,
      severity: 'mild',
      sleep_need_minutes: 480,
    })
  })

  test('rejects a start after the end with 400', async () => {
    const res = await supertest(buildApp(getTestUser())).get('/sleep-debt?start=2026-11-04&end=2026-11-03')
    expect(res.status).toBe(400)
  })
})

describe('single measurements over REST', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  const time = '2026-01-15T08:00:42.000Z'

  test('GET /metrics lists the metrics with their latest measurement', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [{ metric: 'weight', source: 'withings', time: new Date(time), value: 70 }])

    const res = await supertest(buildApp(user)).get('/metrics')

    expect(res.status).toBe(200)
    expect(metricListResponseSchema.parse(res.body)).toEqual(res.body)
    expect(res.body.data.metrics.find((m: { name: string }) => m.name === 'weight').latest).toEqual({
      id: `${time}|weight|withings`,
      source: 'withings',
      time,
      value: 70,
    })
  })

  test('GET /metrics/:metric/measurements pages, and answers 400 for a cursor that is none', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      { metric: 'weight', source: 'withings', time: new Date(time), value: 70 },
      { metric: 'weight', source: 'withings', time: new Date('2026-01-16T08:00:00Z'), value: 71 },
    ])
    const request = supertest(buildApp(user))

    const first = await request.get('/metrics/weight/measurements').query({ limit: 1 })
    expect(first.status).toBe(200)
    expect(measurementsResponseSchema.parse(first.body)).toEqual(first.body)
    expect(first.body.data.measurements).toMatchObject([{ value: 71 }])
    const second = await request
      .get('/metrics/weight/measurements')
      .query({ cursor: first.body.data.next_cursor, limit: 1 })
    expect(second.body.data).toMatchObject({ measurements: [{ value: 70 }], next_cursor: null })

    for (const query of [{ cursor: 'nonsense' }, { limit: 0 }, { until: 'yesterday' }]) {
      expect((await request.get('/metrics/weight/measurements').query(query)).status).toBe(400)
    }
    expect((await request.get('/metrics/hrv_sleep/measurements')).status).toBe(400)
  })

  test('PATCH /metrics/:metric edits one measurement', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [{ metric: 'weight', source: 'withings', time: new Date(time), value: 70 }])
    const request = supertest(buildApp(user))
    const key = { source: 'withings', time }

    const edited = await request.patch('/metrics/weight').query(key).send({ new_value: 69.5 })
    expect(edited.status).toBe(200)
    expect(edited.body).toEqual({
      id: `${time}|weight|aurboda`,
      metric: 'weight',
      source: 'aurboda',
      success: true,
      time,
      unit: 'kg',
      value: 69.5,
    })

    const again = await request.patch('/metrics/weight').query(key).send({ new_value: 69 })
    expect(again.status).toBe(404)
    expect(again.body).toEqual({ error: 'Measurement not found', success: false })
  })

  test('PATCH /metrics/:metric answers 409 for a taken time and 400 for a change it refuses', async () => {
    const user = getTestUser()
    await insertTimeSeries(user, [
      { metric: 'weight', source: 'withings', time: new Date(time), value: 70 },
      { metric: 'weight', source: 'aurboda', time: new Date(time), value: 71 },
    ])
    const request = supertest(buildApp(user))
    const patch = (metric: string, source: string, body: object) =>
      request.patch(`/metrics/${metric}`).query({ source, time }).send(body)

    expect((await patch('weight', 'withings', { new_value: 72 })).status).toBe(409)
    expect((await patch('weight', 'withings', {})).status).toBe(400)
    expect((await patch('weight', 'lab_report', { new_value: 72 })).status).toBe(400)
    expect((await patch('ffmi', 'aurboda', { new_value: 72 })).status).toBe(400)
    expect((await request.patch('/metrics/weight').send({ new_value: 72 })).status).toBe(400)
  })
})
