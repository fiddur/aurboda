import { type ExerciseMuscleGroup, exerciseMuscleGroups } from '@aurboda/api-spec'
import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { createActivityTypesRouter } from './activity-types-router.ts'

vi.mock('../services/activity-type-definitions.ts', () => ({
  addActivityTypeDefinition: vi.fn(),
  addCatalogFieldsToActivityType: vi.fn(),
  deleteActivityTypeDefinition: vi.fn(),
  listActivityTypeDefinitions: vi.fn(),
  mergeActivityType: vi.fn(),
  renameActivityTypeDefinition: vi.fn(),
  updateActivityTypeDefinition: vi.fn(),
}))

vi.mock('../services/queries/index.ts', async () => {
  const { sessionsOptionsFromQuery } = await import('../services/queries/activity-sessions.ts')
  return {
    getActivityTypeSummary: vi.fn(),
    queryActivityFieldValues: vi.fn(),
    queryActivitySessions: vi.fn(),
    queryMuscleGroupHistory: vi.fn(),
    queryMuscleGroupOverview: vi.fn(),
    queryMuscleRecovery: vi.fn(),
    queryMuscleRecoveryHistory: vi.fn(),
    queryStrengthScore: vi.fn(),
    queryStrengthScoreHistory: vi.fn(),
    sessionsOptionsFromQuery,
  }
})

vi.mock('../services/item-value-aliases.ts', () => ({
  deleteAlias: vi.fn(),
  listAliases: vi.fn(),
  mergeItemValues: vi.fn(),
}))

vi.mock('../services/item-value-identities.ts', () => ({
  clearItemValueIdentity: vi.fn(),
  getItemValueIdentity: vi.fn(),
  listUnmappedItemValues: vi.fn(),
  setItemValueIdentity: vi.fn(),
}))

vi.mock('../services/activity-records.ts', () => ({ getActivityRecords: vi.fn() }))

vi.mock('../db/index.ts', () => ({}))

const queries = await import('../services/queries/index.ts')
const service = await import('../services/activity-type-definitions.ts')
const aliases = await import('../services/item-value-aliases.ts')
const records = await import('../services/activity-records.ts')
const identities = await import('../services/item-value-identities.ts')

const buildApp = () => {
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use('/activity-types', createActivityTypesRouter(auth) as unknown as express.RequestHandler)
  return app
}

describe('GET /activity-types/:name/sessions', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(queries.queryActivitySessions).mockResolvedValue({ activity_type: 'yoga', sessions: [] })
  })

  test('maps the query onto the service options', async () => {
    const res = await supertest(buildApp()).get('/activity-types/yoga/sessions').query({
      filter_field: 'session_name',
      filter_value: 'Mobility Flow, with Ember',
      group_by: 'session_name',
      start: '2026-01-01T00:00:00Z',
    })

    expect(res.status).toBe(200)
    expect(queries.queryActivitySessions).toHaveBeenCalledWith('tester', 'yoga', {
      end: undefined,
      filter: { field: 'session_name', value: 'Mobility Flow, with Ember' },
      groupBy: 'session_name',
      start: new Date('2026-01-01T00:00:00Z'),
    })
  })

  test('400s on a filter field without a value', async () => {
    const res = await supertest(buildApp()).get('/activity-types/yoga/sessions?filter_field=session_name')

    expect(res.status).toBe(400)
    expect(queries.queryActivitySessions).not.toHaveBeenCalled()
  })
})

describe('GET /activity-types/:name/records', () => {
  beforeEach(() => vi.clearAllMocks())

  test('returns the records for the filter and start', async () => {
    const data = {
      activity_type: 'strength_training',
      records: [
        {
          measure: 'e1rm' as const,
          session_id: 'a1',
          set: { reps: 3, weight: 90 },
          start_time: '2026-03-01T08:00:00.000Z',
          value: 99,
        },
      ],
    }
    vi.mocked(records.getActivityRecords).mockResolvedValue(data)

    const res = await supertest(buildApp()).get('/activity-types/strength_training/records').query({
      filter_field: 'sets.exercise',
      filter_value: 'Bench Press',
      start: '2026-01-01T00:00:00Z',
    })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(records.getActivityRecords).toHaveBeenCalledWith('tester', 'strength_training', {
      filter_field: 'sets.exercise',
      filter_value: 'Bench Press',
      start: '2026-01-01T00:00:00Z',
    })
  })

  test('400s on a filter field without a value', async () => {
    const res = await supertest(buildApp()).get(
      '/activity-types/strength_training/records?filter_field=sets.exercise',
    )

    expect(res.status).toBe(400)
    expect(records.getActivityRecords).not.toHaveBeenCalled()
  })
})

describe('GET /activity-types/:name/summary', () => {
  beforeEach(() => vi.clearAllMocks())

  test('returns the summary for the range and filter', async () => {
    const data = {
      activity_type_name: 'Running',
      avg_speed_kmh: 10,
      best_pace_sec_per_km: 330,
      count: 4,
      distance_km: 32,
      sleep: null,
      total_minutes: 192,
    }
    vi.mocked(queries.getActivityTypeSummary).mockResolvedValue(data)
    const query = {
      end: '2026-10-31T23:59:59Z',
      filter_field: 'run_kind',
      filter_value: 'intervals',
      start: '2026-10-01T00:00:00Z',
    }

    const res = await supertest(buildApp()).get('/activity-types/running/summary').query(query)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(queries.getActivityTypeSummary).toHaveBeenCalledWith('tester', 'running', query)
  })

  test('400s without a range or on a filter field without a value', async () => {
    const app = buildApp()
    expect((await supertest(app).get('/activity-types/running/summary')).status).toBe(400)
    expect(
      (
        await supertest(app).get('/activity-types/running/summary').query({
          end: '2026-10-31T23:59:59Z',
          filter_field: 'run_kind',
          start: '2026-10-01T00:00:00Z',
        })
      ).status,
    ).toBe(400)
    expect(queries.getActivityTypeSummary).not.toHaveBeenCalled()
  })
})

describe('GET /activity-types/:name/field-values', () => {
  beforeEach(() => vi.clearAllMocks())

  test('returns the values of the field', async () => {
    const data = {
      activity_type: 'yoga',
      field: 'session_name',
      values: [{ count: 2, last_used: '2026-10-01T07:00:00.000Z', value: 'Flow' }],
    }
    vi.mocked(queries.queryActivityFieldValues).mockResolvedValue(data)

    const res = await supertest(buildApp()).get('/activity-types/yoga/field-values?field=session_name')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(queries.queryActivityFieldValues).toHaveBeenCalledWith('tester', 'yoga', 'session_name')
  })

  test('400s on a missing or malformed field name', async () => {
    const app = buildApp()
    expect((await supertest(app).get('/activity-types/yoga/field-values')).status).toBe(400)
    expect((await supertest(app).get("/activity-types/yoga/field-values?field=a'b")).status).toBe(400)
    expect(queries.queryActivityFieldValues).not.toHaveBeenCalled()
  })
})

describe('GET /activity-types/:name/muscle-groups', () => {
  beforeEach(() => vi.clearAllMocks())

  test('returns every group with when it was last trained', async () => {
    const data = {
      field: 'sets.exercise',
      groups: [{ last_trained: '2026-10-01T07:00:00.000Z', muscle_group: 'chest' as const, name: 'Chest' }],
    }
    vi.mocked(queries.queryMuscleGroupOverview).mockResolvedValue({ data, success: true })

    const res = await supertest(buildApp()).get(
      '/activity-types/strength_training/muscle-groups?field=sets.exercise',
    )

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(queries.queryMuscleGroupOverview).toHaveBeenCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
    )
  })

  test('400s on a field that is not catalogue-backed, 404s on an unknown type', async () => {
    const app = buildApp()
    vi.mocked(queries.queryMuscleGroupOverview).mockResolvedValueOnce({
      error: '"sets.note" is not a catalogue-backed item field of "strength_training"',
      success: false,
    })
    expect(
      (await supertest(app).get('/activity-types/strength_training/muscle-groups?field=sets.note')).status,
    ).toBe(400)
    vi.mocked(queries.queryMuscleGroupOverview).mockResolvedValueOnce({
      error: 'Activity type "nope" not found',
      success: false,
    })
    expect((await supertest(app).get('/activity-types/nope/muscle-groups?field=sets.exercise')).status).toBe(
      404,
    )
  })
})

describe('GET /activity-types/:name/muscle-groups/:group', () => {
  beforeEach(() => vi.clearAllMocks())

  const data = {
    end: '2026-04-01T00:00:00.000Z',
    exercises: [],
    field: 'sets.exercise',
    last_trained: null,
    muscle_group: 'chest' as const,
    name: 'Chest',
    sessions: [],
    start: '2026-03-01T00:00:00.000Z',
    totals: {},
  }

  test('returns the group’s history over the period', async () => {
    vi.mocked(queries.queryMuscleGroupHistory).mockResolvedValue({ data, success: true })

    const res = await supertest(buildApp()).get(
      '/activity-types/strength_training/muscle-groups/chest?field=sets.exercise&start=2026-03-01T00:00:00Z&end=2026-04-01T00:00:00Z',
    )

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(queries.queryMuscleGroupHistory).toHaveBeenCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
      'chest',
      { end: new Date('2026-04-01T00:00:00Z'), start: new Date('2026-03-01T00:00:00Z') },
    )
  })

  test('400s on an unknown muscle group or start not before end without querying', async () => {
    const app = buildApp()
    expect(
      (await supertest(app).get('/activity-types/strength_training/muscle-groups/wings?field=sets.exercise'))
        .status,
    ).toBe(400)
    expect(
      (
        await supertest(app).get(
          '/activity-types/strength_training/muscle-groups/chest?field=sets.exercise&start=2026-04-01T00:00:00Z&end=2026-03-01T00:00:00Z',
        )
      ).status,
    ).toBe(400)
    expect(queries.queryMuscleGroupHistory).not.toHaveBeenCalled()
  })

  test('400s on a field that is not catalogue-backed, 404s on an unknown type', async () => {
    const app = buildApp()
    vi.mocked(queries.queryMuscleGroupHistory).mockResolvedValueOnce({
      error: '"sets.note" is not a catalogue-backed item field of "strength_training"',
      success: false,
    })
    expect(
      (await supertest(app).get('/activity-types/strength_training/muscle-groups/chest?field=sets.note'))
        .status,
    ).toBe(400)
    vi.mocked(queries.queryMuscleGroupHistory).mockResolvedValueOnce({
      error: 'Activity type "nope" not found',
      success: false,
    })
    expect(
      (await supertest(app).get('/activity-types/nope/muscle-groups/chest?field=sets.exercise')).status,
    ).toBe(404)
  })
})

describe('GET /activity-types/:name/muscle-groups/recovery', () => {
  beforeEach(() => vi.clearAllMocks())

  const data = {
    at: '2026-06-01T12:00:00.000Z',
    field: 'sets.exercise',
    groups: [],
    ready_percent: 80,
    window_days: 10,
  }

  test('returns the recovery at the given moment, not a muscle group named recovery', async () => {
    vi.mocked(queries.queryMuscleRecovery).mockResolvedValue({ data, success: true })

    const res = await supertest(buildApp()).get(
      '/activity-types/strength_training/muscle-groups/recovery?field=sets.exercise&at=2026-06-01T12:00:00Z',
    )

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(queries.queryMuscleRecovery).toHaveBeenCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
      new Date('2026-06-01T12:00:00Z'),
    )
    expect(queries.queryMuscleGroupHistory).not.toHaveBeenCalled()
  })

  test('gives the recovery now without `at`', async () => {
    vi.mocked(queries.queryMuscleRecovery).mockResolvedValue({ data, success: true })
    const before = Date.now()

    await supertest(buildApp()).get(
      '/activity-types/strength_training/muscle-groups/recovery?field=sets.exercise',
    )

    const at = vi.mocked(queries.queryMuscleRecovery).mock.calls[0]?.[3]
    expect(at?.getTime()).toBeGreaterThanOrEqual(before)
    expect(at?.getTime()).toBeLessThanOrEqual(Date.now())
  })

  test('400s on a field that is not catalogue-backed, 404s on an unknown type', async () => {
    const app = buildApp()
    vi.mocked(queries.queryMuscleRecovery).mockResolvedValueOnce({
      error: '"sets.note" is not a catalogue-backed item field of "strength_training"',
      success: false,
    })
    expect(
      (await supertest(app).get('/activity-types/strength_training/muscle-groups/recovery?field=sets.note'))
        .status,
    ).toBe(400)
    vi.mocked(queries.queryMuscleRecovery).mockResolvedValueOnce({
      error: 'Activity type "nope" not found',
      success: false,
    })
    expect(
      (await supertest(app).get('/activity-types/nope/muscle-groups/recovery?field=sets.exercise')).status,
    ).toBe(404)
  })
})

describe('GET /activity-types/:name/muscle-groups/recovery/history', () => {
  beforeEach(() => vi.clearAllMocks())

  const data = {
    end: '2026-06-01T00:00:00.000Z',
    field: 'sets.exercise',
    points: [
      {
        at: '2026-06-01T00:00:00.000Z',
        recovery: { ...Object.fromEntries(exerciseMuscleGroups.map((g) => [g, 100])), chest: 50 } as Record<
          ExerciseMuscleGroup,
          number
        >,
      },
    ],
    start: '2026-05-31T00:00:00.000Z',
    step_hours: 12,
  }

  test('returns the history over the period', async () => {
    vi.mocked(queries.queryMuscleRecoveryHistory).mockResolvedValue({ data, success: true })

    const res = await supertest(buildApp()).get(
      '/activity-types/strength_training/muscle-groups/recovery/history?field=sets.exercise&start=2026-05-31T00:00:00Z&end=2026-06-01T00:00:00Z&step_hours=12',
    )

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(queries.queryMuscleRecoveryHistory).toHaveBeenCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
      {
        end: new Date('2026-06-01T00:00:00Z'),
        start: new Date('2026-05-31T00:00:00Z'),
        step_hours: 12,
      },
    )
  })

  test('400s on start after end or a period of too many points without querying', async () => {
    const app = buildApp()
    expect(
      (
        await supertest(app).get(
          '/activity-types/strength_training/muscle-groups/recovery/history?field=sets.exercise&start=2026-06-01T00:00:00Z&end=2026-05-01T00:00:00Z',
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await supertest(app).get(
          '/activity-types/strength_training/muscle-groups/recovery/history?field=sets.exercise&start=2026-01-01T00:00:00Z&end=2026-06-01T00:00:00Z&step_hours=1',
        )
      ).status,
    ).toBe(400)
    expect(queries.queryMuscleRecoveryHistory).not.toHaveBeenCalled()
  })

  test('400s on a field that is not catalogue-backed, 404s on an unknown type', async () => {
    const app = buildApp()
    vi.mocked(queries.queryMuscleRecoveryHistory).mockResolvedValueOnce({
      error: '"sets.note" is not a catalogue-backed item field of "strength_training"',
      success: false,
    })
    expect(
      (
        await supertest(app).get(
          '/activity-types/strength_training/muscle-groups/recovery/history?field=sets.note',
        )
      ).status,
    ).toBe(400)
    vi.mocked(queries.queryMuscleRecoveryHistory).mockResolvedValueOnce({
      error: 'Activity type "nope" not found',
      success: false,
    })
    expect(
      (await supertest(app).get('/activity-types/nope/muscle-groups/recovery/history?field=sets.exercise'))
        .status,
    ).toBe(404)
  })
})

describe('GET /activity-types/:name/strength-score', () => {
  beforeEach(() => vi.clearAllMocks())

  const data = {
    at: '2026-06-01T12:00:00.000Z',
    field: 'sets.exercise',
    groups: [],
    missing: [],
    score: 112,
    window_days: 90,
  }

  test('returns the score at the given moment', async () => {
    vi.mocked(queries.queryStrengthScore).mockResolvedValue({ data, success: true })

    const res = await supertest(buildApp()).get(
      '/activity-types/strength_training/strength-score?field=sets.exercise&at=2026-06-01T12:00:00Z',
    )

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(queries.queryStrengthScore).toHaveBeenCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
      new Date('2026-06-01T12:00:00Z'),
    )
  })

  test('scores now without `at`, and passes on what is missing', async () => {
    const missing = { ...data, missing: ['sex' as const, 'bodyweight' as const], score: null }
    vi.mocked(queries.queryStrengthScore).mockResolvedValue({ data: missing, success: true })
    const before = Date.now()

    const res = await supertest(buildApp()).get(
      '/activity-types/strength_training/strength-score?field=sets.exercise',
    )

    expect(res.body).toEqual({ data: missing, success: true })
    const at = vi.mocked(queries.queryStrengthScore).mock.calls[0]?.[3]
    expect(at?.getTime()).toBeGreaterThanOrEqual(before)
    expect(at?.getTime()).toBeLessThanOrEqual(Date.now())
  })

  test('400s on a field that is not catalogue-backed, 404s on an unknown type', async () => {
    const app = buildApp()
    vi.mocked(queries.queryStrengthScore).mockResolvedValueOnce({
      error: '"sets.note" is not a catalogue-backed item field of "strength_training"',
      success: false,
    })
    expect(
      (await supertest(app).get('/activity-types/strength_training/strength-score?field=sets.note')).status,
    ).toBe(400)
    vi.mocked(queries.queryStrengthScore).mockResolvedValueOnce({
      error: 'Activity type "nope" not found',
      success: false,
    })
    expect((await supertest(app).get('/activity-types/nope/strength-score?field=sets.exercise')).status).toBe(
      404,
    )
  })
})

describe('GET /activity-types/:name/strength-score/history', () => {
  beforeEach(() => vi.clearAllMocks())

  const data = {
    end: '2026-06-01T00:00:00.000Z',
    field: 'sets.exercise',
    missing: [],
    points: [{ at: '2026-06-01T00:00:00.000Z', groups: { biceps: 112 }, score: 112 }],
    start: '2026-05-01T00:00:00.000Z',
    step_days: 14,
  }

  test('returns the history over the period', async () => {
    vi.mocked(queries.queryStrengthScoreHistory).mockResolvedValue({ data, success: true })

    const res = await supertest(buildApp()).get(
      '/activity-types/strength_training/strength-score/history?field=sets.exercise&start=2026-05-01T00:00:00Z&end=2026-06-01T00:00:00Z&step_days=14',
    )

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(queries.queryStrengthScoreHistory).toHaveBeenCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
      {
        end: new Date('2026-06-01T00:00:00Z'),
        start: new Date('2026-05-01T00:00:00Z'),
        step_days: 14,
      },
    )
  })

  test('400s on start after end or a period of too many points without querying', async () => {
    const app = buildApp()
    expect(
      (
        await supertest(app).get(
          '/activity-types/strength_training/strength-score/history?field=sets.exercise&start=2026-06-01T00:00:00Z&end=2026-05-01T00:00:00Z',
        )
      ).status,
    ).toBe(400)
    expect(
      (
        await supertest(app).get(
          '/activity-types/strength_training/strength-score/history?field=sets.exercise&start=2020-01-01T00:00:00Z&end=2026-01-01T00:00:00Z&step_days=1',
        )
      ).status,
    ).toBe(400)
    expect(queries.queryStrengthScoreHistory).not.toHaveBeenCalled()
  })

  test('400s on a field that is not catalogue-backed, 404s on an unknown type', async () => {
    const app = buildApp()
    vi.mocked(queries.queryStrengthScoreHistory).mockResolvedValueOnce({
      error: '"sets.note" is not a catalogue-backed item field of "strength_training"',
      success: false,
    })
    expect(
      (await supertest(app).get('/activity-types/strength_training/strength-score/history?field=sets.note'))
        .status,
    ).toBe(400)
    vi.mocked(queries.queryStrengthScoreHistory).mockResolvedValueOnce({
      error: 'Activity type "nope" not found',
      success: false,
    })
    expect(
      (await supertest(app).get('/activity-types/nope/strength-score/history?field=sets.exercise')).status,
    ).toBe(404)
  })
})

describe('POST /activity-types', () => {
  beforeEach(() => vi.clearAllMocks())

  test('passes aliases through to the service', async () => {
    vi.mocked(service.addActivityTypeDefinition).mockResolvedValue({
      data: {
        aliases: ['sauna', 'bastu'],
        color: '#6b7280',
        display_category: 'other',
        display_name: 'Sauna',
        is_builtin: false,
        name: 'sauna',
        show_on_timeline: true,
        timers: [],
      },
      success: true,
    })

    const res = await supertest(buildApp())
      .post('/activity-types')
      .send({ aliases: ['bastu'], display_category: 'other', display_name: 'Sauna', name: 'sauna' })

    expect(res.status).toBe(201)
    expect(service.addActivityTypeDefinition).toHaveBeenCalledWith(
      'tester',
      expect.objectContaining({ aliases: ['bastu'], name: 'sauna' }),
    )
  })

  test('passes parent_type and show_on_timeline through and answers with them (#1220)', async () => {
    vi.mocked(service.addActivityTypeDefinition).mockImplementation(async (_user, input) => ({
      data: {
        aliases: [input.name],
        color: '#6b7280',
        display_category: input.display_category ?? 'other',
        display_name: input.display_name ?? input.name,
        is_builtin: false,
        name: input.name,
        parent_type: input.parent_type,
        show_on_timeline: input.show_on_timeline ?? true,
        timers: [],
      },
      success: true,
    }))
    const body = {
      display_category: 'exercise',
      display_name: 'Yin Yoga',
      name: 'yoga_yin',
      parent_type: 'yoga',
      show_on_timeline: false,
    }

    const res = await supertest(buildApp()).post('/activity-types').send(body)

    expect(res.status).toBe(201)
    expect(service.addActivityTypeDefinition).toHaveBeenCalledWith('tester', body)
    expect(res.body.data).toMatchObject({ parent_type: 'yoga', show_on_timeline: false })
  })

  test('accepts a catalogue name alone (#1700)', async () => {
    vi.mocked(service.addActivityTypeDefinition).mockResolvedValue({
      data: {
        aliases: ['sauna'],
        color: '#f97316',
        display_category: 'wellness',
        display_name: 'Sauna',
        icon: '🧖',
        is_builtin: false,
        name: 'sauna',
        show_on_timeline: true,
        timers: [],
      },
      success: true,
    })

    const res = await supertest(buildApp()).post('/activity-types').send({ name: 'sauna' })

    expect(res.status).toBe(201)
    expect(service.addActivityTypeDefinition).toHaveBeenCalledWith('tester', { name: 'sauna' })
    expect(res.body.data).toMatchObject({ display_category: 'wellness', display_name: 'Sauna' })
  })

  test('answers 400 for a name alone outside the catalogue (#1700)', async () => {
    const error =
      'display_name and display_category are required for a type that is not in the built-in catalogue'
    vi.mocked(service.addActivityTypeDefinition).mockResolvedValue({ error, success: false })

    const res = await supertest(buildApp()).post('/activity-types').send({ name: 'driving' })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error, success: false })
  })

  test('passes separate_type on to the service', async () => {
    vi.mocked(service.addActivityTypeDefinition).mockResolvedValue({ error: 'x', success: false })
    const body = { display_category: 'other', display_name: 'Beer', name: 'beer', separate_type: true }

    await supertest(buildApp()).post('/activity-types').send(body)

    expect(service.addActivityTypeDefinition).toHaveBeenCalledWith('tester', body)
  })
})

describe('POST /activity-types/merge', () => {
  beforeEach(() => vi.clearAllMocks())

  test('passes set_data on and answers with activities_data_set', async () => {
    vi.mocked(service.mergeActivityType).mockResolvedValue({
      activities_data_set: 3,
      activities_reassigned: 4,
      deduction_rules_updated: 0,
      success: true,
    })

    const res = await supertest(buildApp())
      .post('/activity-types/merge')
      .send({ set_data: { kind: 'beer' }, source: 'beer', target: 'alcohol' })

    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ activities_data_set: 3, activities_reassigned: 4, success: true })
    expect(service.mergeActivityType).toHaveBeenCalledWith('tester', 'beer', 'alcohol', { kind: 'beer' })
  })

  test('passes no set_data when none is given', async () => {
    vi.mocked(service.mergeActivityType).mockResolvedValue({ activities_reassigned: 1, success: true })

    await supertest(buildApp()).post('/activity-types/merge').send({ source: 'beer', target: 'alcohol' })

    expect(service.mergeActivityType).toHaveBeenCalledWith('tester', 'beer', 'alcohol', undefined)
  })

  test('answers 400 for set_data the target does not allow', async () => {
    const error = 'set_data is not valid for "alcohol": Field "colour" is not a field of this type'
    vi.mocked(service.mergeActivityType).mockResolvedValue({ error, success: false })

    const res = await supertest(buildApp())
      .post('/activity-types/merge')
      .send({ set_data: { colour: 'red' }, source: 'beer', target: 'alcohol' })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error, success: false })
  })

  test('answers 404 for an unknown type', async () => {
    vi.mocked(service.mergeActivityType).mockResolvedValue({
      error: 'Activity type "beer" or "alcohol" not found.',
      success: false,
    })

    const res = await supertest(buildApp())
      .post('/activity-types/merge')
      .send({ source: 'beer', target: 'alcohol' })

    expect(res.status).toBe(404)
  })
})

describe('POST /activity-types/:name/catalog-fields', () => {
  beforeEach(() => vi.clearAllMocks())

  test('answers with the updated definition', async () => {
    const data = {
      color: '#f97316',
      data_schema: { fields: [{ name: 'temperature', type: 'number' as const }] },
      display_category: 'wellness' as const,
      display_name: 'Sauna',
      is_builtin: false,
      name: 'sauna',
      show_on_timeline: true,
      timers: [],
    }
    vi.mocked(service.addCatalogFieldsToActivityType).mockResolvedValue({ data, success: true })

    const res = await supertest(buildApp()).post('/activity-types/sauna/catalog-fields')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(service.addCatalogFieldsToActivityType).toHaveBeenCalledWith('tester', 'sauna')
  })

  test('answers 404 for a type the user does not have', async () => {
    vi.mocked(service.addCatalogFieldsToActivityType).mockResolvedValue({
      error: 'Activity type "sauna" not found',
      success: false,
    })

    const res = await supertest(buildApp()).post('/activity-types/sauna/catalog-fields')

    expect(res.status).toBe(404)
  })

  test('answers 400 for a type that is not a catalogue type', async () => {
    const error = '"driving" is not a built-in catalogue type'
    vi.mocked(service.addCatalogFieldsToActivityType).mockResolvedValue({ error, success: false })

    const res = await supertest(buildApp()).post('/activity-types/driving/catalog-fields')

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error, success: false })
  })
})

describe('POST /activity-types/:name/item-values/merge', () => {
  beforeEach(() => vi.clearAllMocks())

  const body = { field: 'sets.exercise', source: 'Dumbbell Bicep Curl', target: 'Dumbbell Curl' }

  test('merges and answers with the result', async () => {
    const data = {
      activities_updated: 4,
      alias: {
        alias: 'Dumbbell Bicep Curl',
        created_at: '2026-10-01T00:00:00.000Z',
        field: 'sets.exercise',
        id: '00000000-0000-4000-8000-000000000001',
        value: 'Dumbbell Curl',
      },
    }
    vi.mocked(aliases.mergeItemValues).mockResolvedValue({ data, success: true })

    const res = await supertest(buildApp())
      .post('/activity-types/strength_training/item-values/merge')
      .send(body)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(aliases.mergeItemValues).toHaveBeenCalledWith('tester', 'strength_training', body)
  })

  test('404s on an unknown type and 400s on another error', async () => {
    const app = buildApp()
    vi.mocked(aliases.mergeItemValues).mockResolvedValueOnce({
      error: 'Activity type "nope" not found',
      success: false,
    })
    expect((await supertest(app).post('/activity-types/nope/item-values/merge').send(body)).status).toBe(404)

    vi.mocked(aliases.mergeItemValues).mockResolvedValueOnce({ error: 'not categorical', success: false })
    const res = await supertest(app).post('/activity-types/strength_training/item-values/merge').send(body)
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'not categorical', success: false })
  })

  test('400s on an invalid body without calling the service', async () => {
    const res = await supertest(buildApp())
      .post('/activity-types/strength_training/item-values/merge')
      .send({ field: 'sets.exercise', source: '  ', target: 'Dumbbell Curl' })
    expect(res.status).toBe(400)
    expect(aliases.mergeItemValues).not.toHaveBeenCalled()
  })
})

describe('GET /activity-types/:name/item-values/aliases', () => {
  beforeEach(() => vi.clearAllMocks())

  test('lists the aliases of the field', async () => {
    const data = [
      {
        alias: 'DB Curl',
        created_at: '2026-10-01T00:00:00.000Z',
        field: 'sets.exercise',
        id: '00000000-0000-4000-8000-000000000001',
        value: 'Dumbbell Curl',
      },
    ]
    vi.mocked(aliases.listAliases).mockResolvedValue({ data, success: true })

    const res = await supertest(buildApp()).get(
      '/activity-types/strength_training/item-values/aliases?field=sets.exercise',
    )

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(aliases.listAliases).toHaveBeenCalledWith('tester', 'strength_training', 'sets.exercise')
  })

  test('400s on a missing field', async () => {
    const res = await supertest(buildApp()).get('/activity-types/strength_training/item-values/aliases')
    expect(res.status).toBe(400)
    expect(aliases.listAliases).not.toHaveBeenCalled()
  })
})

describe('DELETE /activity-types/:name/item-values/aliases/:id', () => {
  beforeEach(() => vi.clearAllMocks())

  const id = '00000000-0000-4000-8000-000000000001'

  test('deletes the alias', async () => {
    vi.mocked(aliases.deleteAlias).mockResolvedValue({ success: true })
    const res = await supertest(buildApp()).delete(
      `/activity-types/strength_training/item-values/aliases/${id}`,
    )
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ success: true })
    expect(aliases.deleteAlias).toHaveBeenCalledWith('tester', id, 'strength_training')
  })

  test('404s on an unknown alias', async () => {
    vi.mocked(aliases.deleteAlias).mockResolvedValue({ error: 'Alias not found', success: false })
    const res = await supertest(buildApp()).delete(
      `/activity-types/strength_training/item-values/aliases/${id}`,
    )
    expect(res.status).toBe(404)
  })
})

describe('POST /activity-types/:name/rename', () => {
  beforeEach(() => vi.clearAllMocks())

  const rename = () =>
    supertest(buildApp()).post('/activity-types/sauna/rename').send({ new_name: 'hot_sauna' })

  test.each([
    ['not_found', 404],
    ['conflict', 409],
    ['invalid', 400],
  ] as const)('answers a %s refusal with %i', async (error_code, status) => {
    vi.mocked(service.renameActivityTypeDefinition).mockResolvedValue({
      error: 'Refused',
      error_code,
      success: false,
    })

    const res = await rename()

    expect(res.status).toBe(status)
    expect(res.body).toEqual({ error: 'Refused', success: false })
    expect(service.renameActivityTypeDefinition).toHaveBeenCalledWith('tester', 'sauna', 'hot_sauna')
  })

  test('answers the renamed type', async () => {
    const definition = {
      color: '#ef4444',
      display_category: 'wellness' as const,
      display_name: 'Sauna',
      is_builtin: false,
      name: 'hot_sauna',
      show_on_timeline: true,
      timers: [],
    }
    vi.mocked(service.renameActivityTypeDefinition).mockResolvedValue({
      activities_updated: 2,
      data: definition,
      deduction_rules_updated: 1,
      success: true,
    })

    const res = await rename()

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      activities_updated: 2,
      data: definition,
      deduction_rules_updated: 1,
      success: true,
    })
  })
})

describe('item value identity routes', () => {
  const identity = {
    catalog: 'exercises' as const,
    catalog_key: 'lat_pulldown',
    catalog_version: '2026.11.0',
    field: 'sets.exercise',
    other_values: [],
    state: 'user' as const,
    value: 'Pulldown',
  }
  const url = '/activity-types/strength_training/item-values'

  beforeEach(() => vi.clearAllMocks())

  test('GET identity resolves the value', async () => {
    vi.mocked(identities.getItemValueIdentity).mockResolvedValue({ data: identity, success: true })
    const res = await supertest(buildApp())
      .get(`${url}/identity`)
      .query({ field: 'sets.exercise', value: 'Pulldown' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: identity, success: true })
    expect(identities.getItemValueIdentity).toHaveBeenCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
      'Pulldown',
    )
  })

  test('GET identity 400s for a field without a catalogue and on a missing value', async () => {
    const app = buildApp()
    vi.mocked(identities.getItemValueIdentity).mockResolvedValueOnce({
      error: '"sets.side" is not a catalogue-backed item field of "strength_training"',
      success: false,
    })
    expect(
      (await supertest(app).get(`${url}/identity`).query({ field: 'sets.side', value: 'L' })).status,
    ).toBe(400)
    expect((await supertest(app).get(`${url}/identity`).query({ field: 'sets.exercise' })).status).toBe(400)
    expect(identities.getItemValueIdentity).toHaveBeenCalledTimes(1)
  })

  test('PUT identity maps or dismisses, 400 on an unknown key', async () => {
    const app = buildApp()
    vi.mocked(identities.setItemValueIdentity).mockResolvedValueOnce({ data: identity, success: true })
    const body = { field: 'sets.exercise', key: 'lat_pulldown', value: 'Pulldown' }
    const res = await supertest(app).put(`${url}/identity`).send(body)
    expect(res.status).toBe(200)
    expect(identities.setItemValueIdentity).toHaveBeenCalledWith('tester', 'strength_training', body)

    vi.mocked(identities.setItemValueIdentity).mockResolvedValueOnce({
      error: 'Unknown exercise catalogue key "nope"',
      success: false,
    })
    expect(
      (
        await supertest(app)
          .put(`${url}/identity`)
          .send({ ...body, key: 'nope' })
      ).status,
    ).toBe(400)

    vi.mocked(identities.setItemValueIdentity).mockResolvedValueOnce({
      data: { ...identity, catalog_key: null, state: 'dismissed' },
      success: true,
    })
    expect(
      (
        await supertest(app)
          .put(`${url}/identity`)
          .send({ ...body, key: null })
      ).status,
    ).toBe(200)
  })

  test('DELETE identity clears, 404 when none is stored', async () => {
    const app = buildApp()
    vi.mocked(identities.clearItemValueIdentity).mockResolvedValueOnce({ success: true })
    const query = { field: 'sets.exercise', value: 'Pulldown' }
    expect((await supertest(app).delete(`${url}/identity`).query(query)).body).toEqual({ success: true })
    expect(identities.clearItemValueIdentity).toHaveBeenCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
      'Pulldown',
    )

    vi.mocked(identities.clearItemValueIdentity).mockResolvedValueOnce({
      error: 'Identity for "Pulldown" not found',
      success: false,
    })
    expect((await supertest(app).delete(`${url}/identity`).query(query)).status).toBe(404)
  })

  test('GET unmapped lists the unmapped values', async () => {
    const data = {
      catalog: 'exercises' as const,
      catalog_version: '2026.11.0',
      field: 'sets.exercise',
      total: 0,
      values: [],
    }
    vi.mocked(identities.listUnmappedItemValues).mockResolvedValue({ data, success: true })
    const res = await supertest(buildApp()).get(`${url}/unmapped`).query({ field: 'sets.exercise' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data, success: true })
    expect(identities.listUnmappedItemValues).toHaveBeenCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
      { limit: 50, offset: 0 },
    )
  })

  test('GET unmapped takes a page, at most 200 names', async () => {
    vi.mocked(identities.listUnmappedItemValues).mockResolvedValue({
      data: { catalog: 'exercises', catalog_version: 'v', field: 'sets.exercise', total: 0, values: [] },
      success: true,
    })
    const page = await supertest(buildApp())
      .get(`${url}/unmapped`)
      .query({ field: 'sets.exercise', limit: '20', offset: '40' })
    expect(page.status).toBe(200)
    expect(identities.listUnmappedItemValues).toHaveBeenLastCalledWith(
      'tester',
      'strength_training',
      'sets.exercise',
      { limit: 20, offset: 40 },
    )
    const tooMany = await supertest(buildApp())
      .get(`${url}/unmapped`)
      .query({ field: 'sets.exercise', limit: 201 })
    expect(tooMany.status).toBe(400)
  })
})
