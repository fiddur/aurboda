import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as ActivityPeopleModule from '../services/activity-people.ts'

import { impactData } from '../test/impact-fixture.ts'
import { createCorrelationsRouter } from './correlations-router.ts'

vi.mock('../services/correlations/activity-impact.ts', () => ({ getActivityImpact: vi.fn() }))
vi.mock('../services/correlations/hrv-activities.ts', () => ({ getHrvActivitiesCorrelation: vi.fn() }))
vi.mock('../services/correlations/impact-metrics.ts', () => ({ getImpactMetrics: vi.fn() }))
vi.mock('../services/correlations/explore.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getContinuousCorrelation: vi.fn(async () => ({})),
}))
vi.mock('../services/activity-people.ts', async (importOriginal) => {
  const original = await importOriginal<typeof ActivityPeopleModule>()
  return {
    ...original,
    personReadError: vi.fn(async (_user: string, ids?: string[]) =>
      ids?.length ? original.unknownPeopleError(ids) : null,
    ),
  }
})

const { getActivityImpact } = await import('../services/correlations/activity-impact.ts')
const { getHrvActivitiesCorrelation } = await import('../services/correlations/hrv-activities.ts')
const { getImpactMetrics } = await import('../services/correlations/impact-metrics.ts')
const { getContinuousCorrelation } = await import('../services/correlations/explore.ts')

const buildApp = () => {
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use('/correlations', createCorrelationsRouter(auth) as unknown as express.RequestHandler)
  return app
}

describe('GET /correlations/activity-impact/:activity', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getActivityImpact).mockResolvedValue(impactData())
  })

  test('without start/end analyses the last period_days', async () => {
    const res = await supertest(buildApp()).get(
      '/correlations/activity-impact/yoga?activity_type=activity_type',
    )
    expect(res.status).toBe(200)
    expect(getActivityImpact).toHaveBeenCalledWith(
      'tester',
      'yoga',
      'activity_type',
      30,
      90,
      undefined,
      undefined,
      undefined,
      undefined,
      [],
      { filters: [] },
      { excludeFlagged: true },
    )
  })

  test('start and end fix the analysed period', async () => {
    const res = await supertest(buildApp()).get(
      '/correlations/activity-impact/yoga?activity_type=activity_type&match=exact&start=2026-01-01T00:00:00Z&end=2026-03-01T00:00:00Z',
    )
    expect(res.status).toBe(200)
    expect(getActivityImpact).toHaveBeenCalledWith(
      'tester',
      'yoga',
      'activity_type',
      30,
      90,
      undefined,
      new Date('2026-03-01T00:00:00Z'),
      new Date('2026-01-01T00:00:00Z'),
      'exact',
      [],
      { filters: [] },
      { excludeFlagged: true },
    )
  })

  test('400 for one bound alone or a reversed period', async () => {
    const app = buildApp()
    const base = '/correlations/activity-impact/yoga?activity_type=activity_type'
    const onlyStart = await supertest(app).get(`${base}&start=2026-01-01T00:00:00Z`)
    expect(onlyStart.status).toBe(400)
    expect(onlyStart.body).toEqual({ error: 'Give both start and end, or neither.', success: false })
    const reversed = await supertest(app).get(`${base}&start=2026-03-01T00:00:00Z&end=2026-01-01T00:00:00Z`)
    expect(reversed.status).toBe(400)
    expect(getActivityImpact).not.toHaveBeenCalled()
  })

  test('breakdown, buckets, filters and dimensions reach the service, parsed', async () => {
    const res = await supertest(buildApp()).get(
      '/correlations/activity-impact/yoga?activity_type=activity_type&breakdown=field:session_name&duration_buckets=20,%2045&time_buckets=6,22&filters=duration:0-20;field:session_name:Morning%2520flow,(none)&include_dimensions=true&tz=Europe/Stockholm',
    )
    expect(res.status).toBe(200)
    expect(vi.mocked(getActivityImpact).mock.calls[0][10]).toEqual({
      breakdown: 'field:session_name',
      durationBuckets: [20, 45],
      filters: [
        { dimension: 'duration', keys: ['0-20'] },
        { dimension: 'field:session_name', keys: ['Morning flow', '(none)'] },
      ],
      includeDimensions: true,
      timeBuckets: [6, 22],
      tz: 'Europe/Stockholm',
    })
  })

  test('the type and year dimensions reach the service', async () => {
    const res = await supertest(buildApp()).get(
      '/correlations/activity-impact/running?activity_type=activity_type&breakdown=year&filters=type:trail_running;year:2024,2025',
    )
    expect(res.status).toBe(200)
    expect(vi.mocked(getActivityImpact).mock.calls[0][10]).toMatchObject({
      breakdown: 'year',
      filters: [
        { dimension: 'type', keys: ['trail_running'] },
        { dimension: 'year', keys: ['2024', '2025'] },
      ],
    })
  })

  test('400 for bad bucket limits, malformed filters or an unknown breakdown', async () => {
    const app = buildApp()
    const base = '/correlations/activity-impact/yoga?activity_type=activity_type'
    const descending = await supertest(app).get(`${base}&duration_buckets=30,15`)
    expect(descending.status).toBe(400)
    expect(descending.body.error).toMatch(/strictly ascending/)
    const hour = await supertest(app).get(`${base}&time_buckets=6,24`)
    expect(hour.status).toBe(400)
    const notANumber = await supertest(app).get(`${base}&duration_buckets=15,abc`)
    expect(notANumber.status).toBe(400)
    const filters = await supertest(app).get(`${base}&filters=colour:red`)
    expect(filters.status).toBe(400)
    expect(filters.body).toEqual({ error: 'Malformed filters', success: false })
    const breakdown = await supertest(app).get(`${base}&breakdown=weather`)
    expect(breakdown.status).toBe(400)
    expect(getActivityImpact).not.toHaveBeenCalled()
  })

  test('control=same_time reaches the service; any other control is a 400', async () => {
    const app = buildApp()
    const base = '/correlations/activity-impact/yoga?activity_type=activity_type'
    const bad = await supertest(app).get(`${base}&control=yesterday`)
    expect(bad.status).toBe(400)
    expect(getActivityImpact).not.toHaveBeenCalled()
    const res = await supertest(app).get(`${base}&control=same_time`)
    expect(res.status).toBe(200)
    expect(vi.mocked(getActivityImpact).mock.calls[0][10]).toMatchObject({ control: 'same_time' })
  })

  test('field_groups reaches the service as trimmed words', async () => {
    const res = await supertest(buildApp()).get(
      '/correlations/activity-impact/yoga?activity_type=activity_type&breakdown=field:session_name&field_groups=flow,%20Yin',
    )
    expect(res.status).toBe(200)
    expect(vi.mocked(getActivityImpact).mock.calls[0][10]).toMatchObject({
      breakdown: 'field:session_name',
      fieldGroups: ['flow', 'Yin'],
    })
  })

  test('400 for field_groups without a field breakdown, with too many words or a reserved key', async () => {
    const app = buildApp()
    const base = '/correlations/activity-impact/yoga?activity_type=activity_type'
    const noField = await supertest(app).get(`${base}&breakdown=duration&field_groups=flow`)
    expect(noField.status).toBe(400)
    expect(noField.body).toEqual({
      error: 'field_groups needs a breakdown by a data field (breakdown=field:<path>)',
      success: false,
    })
    const noBreakdown = await supertest(app).get(`${base}&field_groups=flow`)
    expect(noBreakdown.status).toBe(400)
    const nine = Array.from({ length: 9 }, (_, i) => `w${i}`).join(',')
    const tooMany = await supertest(app).get(`${base}&breakdown=field:session_name&field_groups=${nine}`)
    expect(tooMany.status).toBe(400)
    expect(tooMany.body.error).toMatch(/1 to 8 words/)
    const reserved = await supertest(app).get(`${base}&breakdown=field:session_name&field_groups=(other)`)
    expect(reserved.status).toBe(400)
    expect(getActivityImpact).not.toHaveBeenCalled()
  })

  test('400 for a duration breakdown of meal_sensitivity', async () => {
    const res = await supertest(buildApp()).get(
      '/correlations/activity-impact/flag-1?activity_type=meal_sensitivity&breakdown=duration',
    )
    expect(res.status).toBe(400)
    expect(res.body.error).toMatch(/meal is a point in time/)
    expect(getActivityImpact).not.toHaveBeenCalled()
  })
})

describe('extra metrics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getActivityImpact).mockResolvedValue(impactData())
    vi.mocked(getHrvActivitiesCorrelation).mockResolvedValue({} as never)
  })

  test('the metrics param reaches both analyses, parsed', async () => {
    const app = buildApp()
    const impact = await supertest(app).get(
      '/correlations/activity-impact/yoga?activity_type=activity_type&metrics=body_battery,%20respiratory_rate,body_battery',
    )
    expect(impact.status).toBe(200)
    expect(vi.mocked(getActivityImpact).mock.calls[0][9]).toEqual(['body_battery', 'respiratory_rate'])

    const context = await supertest(app).get('/correlations/hrv-activities?metrics=body_battery')
    expect(context.status).toBe(200)
    expect(getHrvActivitiesCorrelation).toHaveBeenCalledWith(
      'tester',
      30,
      undefined,
      undefined,
      30,
      ['body_battery'],
      { excludeFlagged: true },
    )
  })

  test('400 for a cumulative metric or too many', async () => {
    const app = buildApp()
    const cumulative = await supertest(app).get(
      '/correlations/activity-impact/yoga?activity_type=activity_type&metrics=steps',
    )
    expect(cumulative.status).toBe(400)
    expect(cumulative.body).toMatchObject({ success: false })
    const tooMany = await supertest(app).get('/correlations/hrv-activities?metrics=a,b,c,d,e')
    expect(tooMany.status).toBe(400)
    expect(getActivityImpact).not.toHaveBeenCalled()
    expect(getHrvActivitiesCorrelation).not.toHaveBeenCalled()
  })
})

describe('GET /correlations/impact-metrics', () => {
  test('lists the dense metrics for the period', async () => {
    const metrics = [
      {
        coverage_hours_per_day: 24,
        label: 'Body Battery',
        metric: 'body_battery',
        samples_per_day: 288,
        unit: 'score',
      },
    ]
    vi.mocked(getImpactMetrics).mockResolvedValue(metrics)

    const res = await supertest(buildApp()).get('/correlations/impact-metrics?period_days=14')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: { metrics }, success: true })
    expect(getImpactMetrics).toHaveBeenCalledWith('tester', 14)
  })
})

describe('period_days', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(getActivityImpact).mockResolvedValue(impactData())
    vi.mocked(getHrvActivitiesCorrelation).mockResolvedValue({} as never)
    vi.mocked(getImpactMetrics).mockResolvedValue([])
  })

  const queryRoutes = [
    '/correlations/activity-impact/yoga?activity_type=activity_type&',
    '/correlations/hrv-activities?',
    '/correlations/impact-metrics?',
  ]

  test('400 unless a whole number of days from 1 to 3650, on every query route', async () => {
    const app = buildApp()
    for (const route of queryRoutes) {
      for (const bad of ['0', '-5', '1.5', 'abc', '3651', '99999', '30d']) {
        const res = await supertest(app).get(`${route}period_days=${bad}`)
        expect(res.status, `${route}period_days=${bad}`).toBe(400)
      }
      expect((await supertest(app).get(`${route}period_days=3650`)).status).toBe(200)
    }
    expect(getActivityImpact).toHaveBeenCalledTimes(1)
    expect(vi.mocked(getActivityImpact).mock.calls[0][4]).toBe(3650)
  })

  test('400 out of range in a body', async () => {
    const app = buildApp()
    const body = { outcome_pattern: 'headache', trigger_type: 'activity', trigger_value: 'coffee' }
    for (const period_days of [0, 3651, 1.5]) {
      const res = await supertest(app)
        .post('/correlations/event-probability')
        .send({ ...body, period_days })
      expect(res.status).toBe(400)
      expect(JSON.stringify(res.body.error)).toContain('period_days')
    }
  })
})

describe('POST /correlations/generic with a people trigger', () => {
  const GONE = '22222222-2222-4222-8222-222222222222'
  const outcome = { metric: 'headache', source: 'metric', type: 'event' }

  test('400 naming an unknown or deleted person, with a code to key on', async () => {
    const res = await supertest(buildApp())
      .post('/correlations/generic')
      .send({ outcome, triggers: [{ person_id: GONE, type: 'people' }] })
    expect(res.status).toBe(400)
    expect(res.body).toEqual({
      error: `Unknown people: ${GONE}`,
      error_code: 'unknown_people',
      success: false,
      unknown_ids: [GONE],
    })
  })

  test('400 with an outcome that is not an event', async () => {
    const res = await supertest(buildApp())
      .post('/correlations/generic')
      .send({ outcome: { pattern: 'x', type: 'tag' }, triggers: [{ type: 'people' }] })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('"event" outcome')
    expect(res.body.error_code).toBeUndefined()
  })
})

describe('POST /correlations/continuous with a people selector', () => {
  const GONE = '22222222-2222-4222-8222-222222222222'
  const outcome = { kind: 'metric', metric: 'sleep_score' }

  test('400 naming an unknown or deleted person, on either side', async () => {
    const app = buildApp()
    for (const body of [
      { outcome, trigger: { kind: 'people', person_id: GONE } },
      { outcome: { kind: 'people', person_id: GONE }, trigger: outcome },
    ]) {
      const res = await supertest(app).post('/correlations/continuous').send(body)
      expect(res.status).toBe(400)
      expect(res.body).toMatchObject({
        error: `Unknown people: ${GONE}`,
        error_code: 'unknown_people',
        unknown_ids: [GONE],
      })
    }
    expect(getContinuousCorrelation).not.toHaveBeenCalled()
  })

  test('the time with anyone is analysed', async () => {
    const res = await supertest(buildApp())
      .post('/correlations/continuous')
      .send({ outcome, trigger: { kind: 'people' } })
    expect(res.status).toBe(200)
    expect(getContinuousCorrelation).toHaveBeenCalled()
  })
})
