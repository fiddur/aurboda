import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as MergeModule from '../db/activities/merge.ts'
import type * as ActivityPeopleModule from '../services/activity-people.ts'

import { createActivitiesRouter } from './activities-router.ts'

// Mock the DB barrel and the queries barrel the router pulls from. Only the
// functions the GET /activities/:id plain path calls need real behaviour.
vi.mock('../db/index.ts', async () => ({
  activityHasTrack: vi.fn().mockResolvedValue(false),
  getActivityById: vi.fn(),
  getActivityTrack: vi.fn(),
  getDeductionRule: vi.fn().mockResolvedValue(null),
  getOverlappingActivities: vi.fn().mockResolvedValue([]),
  getAllActivityTypeNames: vi.fn().mockResolvedValue(['running']),
  getNearbyActivities: vi.fn(),
  getRouteForActivity: vi.fn().mockResolvedValue(null),
  leadingMembers: (await vi.importActual<typeof MergeModule>('../db/activities/merge.ts')).leadingMembers,
  blendGroupData: (await vi.importActual<typeof MergeModule>('../db/activities/merge.ts')).blendGroupData,
}))

vi.mock('../services/queries/index.ts', () => ({
  computeActivityDetailMetrics: vi.fn().mockResolvedValue({}),
  dedupeCommentsForIds: vi.fn(),
  getActivityFullDetail: vi.fn(),
  getActivityNeighbors: vi.fn(),
  queryActivityItemHistory: vi.fn(),
  getCommentsMap: vi.fn(),
  getRecentActivities: vi.fn(),
  parseActivityId: vi.fn((raw: string) => ({
    id: raw.replace(/^merged:/, ''),
    isMerged: raw.startsWith('merged:'),
  })),
  parseDataFilter: vi.fn(),
  parseMetricsParam: vi.fn(),
  queryActivities: vi.fn(),
  resolveActivityWindow: vi.fn(),
}))

vi.mock('../services/mutations.ts', () => ({
  addActivity: vi.fn(),
  deleteActivity: vi.fn(),
  mergeActivities: vi.fn(),
  restoreActivity: vi.fn(),
  updateActivity: vi.fn(),
}))

vi.mock('../services/activity-timers.ts', () => ({
  listRunningActivities: vi.fn(),
  startActivity: vi.fn(),
  stopActivity: vi.fn(),
}))

vi.mock('../services/fit-parser.ts', () => ({ parseFitBuffer: vi.fn() }))

vi.mock('../services/activity-features.ts', () => ({ firstActivityFeatures: vi.fn() }))

vi.mock('../services/segments.ts', () => ({ activitySegmentEfforts: vi.fn() }))

vi.mock('../services/activity-people.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof ActivityPeopleModule>()),
  activityPeopleOf: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../services/notes.ts', () => ({ listJournalEntryRefs: vi.fn().mockResolvedValue([]) }))

vi.mock('../services/settings.ts', () => ({ getUserTimezone: vi.fn().mockResolvedValue('Europe/Stockholm') }))

const db = await import('../db/index.ts')
const queries = await import('../services/queries/index.ts')
const mutations = await import('../services/mutations.ts')
const timers = await import('../services/activity-timers.ts')
const activityFeatures = await import('../services/activity-features.ts')
const segments = await import('../services/segments.ts')
const notes = await import('../services/notes.ts')
const settings = await import('../services/settings.ts')

const ACTIVITY_ID = '9d0124e7-d161-4855-a54f-fa8bdb45c4f2'
const TARGET_ID = '5b7e2c1a-3f4d-4e8a-9b2c-1d0e6f7a8b9c'

type ResyncDetail = Parameters<typeof createActivitiesRouter>[3]

const buildApp = (resyncActivityDetail?: ResyncDetail) => {
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use(
    createActivitiesRouter(
      auth,
      undefined,
      undefined,
      resyncActivityDetail,
    ) as unknown as express.RequestHandler,
  )
  return app
}

const activityRow = (overrides: Record<string, unknown> = {}) =>
  ({
    activity_type: 'running',
    data: {},
    id: ACTIVITY_ID,
    source: 'garmin',
    start_time: new Date('2026-06-08T10:00:00Z'),
    ...overrides,
  }) as unknown as Awaited<ReturnType<typeof db.getActivityById>>

describe('GET /activities/recent', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(queries.getRecentActivities).mockResolvedValue({ activities: [], tz: 'Europe/Stockholm' })
  })

  test('answers the latest activities with the defaults and the user timezone', async () => {
    const res = await supertest(buildApp()).get('/activities/recent')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: { activities: [], tz: 'Europe/Stockholm' }, success: true })
    expect(vi.mocked(queries.getRecentActivities)).toHaveBeenCalledWith(
      'tester',
      {
        exclude_types: undefined,
        limit: 5,
        lookback_days: undefined,
        manual_only: undefined,
        types: undefined,
        window: 'today',
      },
      { tz: 'Europe/Stockholm' },
    )
    expect(vi.mocked(db.getActivityById)).not.toHaveBeenCalled()
  })

  test('parses the query: comma lists, numbers, the boolean and tz', async () => {
    const res = await supertest(buildApp()).get(
      '/activities/recent?types=exercise,meditation&exclude_types=walking&limit=3&window=latest&lookback_days=7&manual_only=true&tz=America/New_York',
    )

    expect(res.status).toBe(200)
    expect(vi.mocked(queries.getRecentActivities)).toHaveBeenCalledWith(
      'tester',
      {
        exclude_types: ['walking'],
        limit: 3,
        lookback_days: 7,
        manual_only: true,
        types: ['exercise', 'meditation'],
        window: 'latest',
      },
      { tz: 'America/New_York' },
    )
    expect(vi.mocked(settings.getUserTimezone)).not.toHaveBeenCalled()
  })

  test('rejects a limit over 20', async () => {
    const res = await supertest(buildApp()).get('/activities/recent?limit=21')

    expect(res.status).toBe(400)
    expect(vi.mocked(queries.getRecentActivities)).not.toHaveBeenCalled()
  })

  test('rejects an unknown timezone with 400', async () => {
    const res = await supertest(buildApp()).get('/activities/recent?tz=Nope/Nowhere')

    expect(res.status).toBe(400)
    expect(vi.mocked(queries.getRecentActivities)).not.toHaveBeenCalled()
  })
})

describe('GET /activities/:id', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(queries.computeActivityDetailMetrics).mockResolvedValue(
      {} as Awaited<ReturnType<typeof queries.computeActivityDetailMetrics>>,
    )
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'running',
      data: {},
      id: ACTIVITY_ID,
      source: 'garmin',
      start_time: new Date('2026-06-08T10:00:00Z'),
    } as unknown as Awaited<ReturnType<typeof db.getActivityById>>)
  })

  test('includes the user notes as comments (#794)', async () => {
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map([[ACTIVITY_ID, [{ content: 'Tempo run — felt strong', id: 'note-1' }]]]) as Awaited<
        ReturnType<typeof queries.getCommentsMap>
      >,
    )

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

    expect(res.status).toBe(200)
    expect(res.body.data.comments).toEqual([{ content: 'Tempo run — felt strong', id: 'note-1' }])
    expect(vi.mocked(queries.getCommentsMap)).toHaveBeenCalledWith('tester', 'activity', [ACTIVITY_ID])
  })

  test('includes the route the activity was matched to', async () => {
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
    )
    vi.mocked(db.getRouteForActivity).mockResolvedValueOnce({
      activity_count: 5,
      id: 'route-1',
      name: 'Söderhallarna · 8.2 km',
    } as Awaited<ReturnType<typeof db.getRouteForActivity>>)

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

    expect(res.body.data.route).toEqual({ activity_count: 5, id: 'route-1', name: 'Söderhallarna · 8.2 km' })
    expect(db.getRouteForActivity).toHaveBeenCalledWith('tester', ACTIVITY_ID)
  })

  test('includes the computed features when the activity has them', async () => {
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
    )
    const features = {
      activity_id: ACTIVITY_ID,
      computed_at: '2026-06-01T00:00:00.000Z',
      low_hr_fraction: 0.9,
    }
    vi.mocked(activityFeatures.firstActivityFeatures).mockResolvedValueOnce(
      features as Awaited<ReturnType<typeof activityFeatures.firstActivityFeatures>>,
    )

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

    expect(res.body.data.features).toEqual(features)
    expect(activityFeatures.firstActivityFeatures).toHaveBeenCalledWith('tester', [ACTIVITY_ID])
  })

  test('includes the segment efforts of the activity', async () => {
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
    )
    const efforts = [
      {
        approximate: false,
        avg_hr: 151,
        elapsed_s: 182.4,
        is_best: true,
        pace_s_per_km: 228,
        rank: 1,
        segment_id: 'segment-1',
        segment_name: 'Hammarbybacken · 0.8 km',
        start_offset_s: 640,
      },
    ]
    vi.mocked(segments.activitySegmentEfforts).mockResolvedValueOnce(efforts)

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

    expect(res.body.data.segment_efforts).toEqual(efforts)
    expect(segments.activitySegmentEfforts).toHaveBeenCalledWith('tester', [ACTIVITY_ID])
  })

  test.each([
    [true, ACTIVITY_ID],
    [false, ACTIVITY_ID],
    [true, `merged:${ACTIVITY_ID}`],
  ])('says has_track %s when the track read would answer one, for %s', async (hasTrack, id) => {
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
    )
    vi.mocked(db.activityHasTrack).mockResolvedValueOnce(hasTrack)

    const res = await supertest(buildApp()).get(`/activities/${id}`)

    expect(res.status).toBe(200)
    expect(res.body.data.has_track).toBe(hasTrack)
    expect(db.activityHasTrack).toHaveBeenCalledWith('tester', [ACTIVITY_ID])
  })

  test('asks for a track over the rows an override wraps', async () => {
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
    )
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow({ override_target_ids: [TARGET_ID] }))
    vi.mocked(db.activityHasTrack).mockResolvedValueOnce(true)

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

    expect(res.body.data.has_track).toBe(true)
    expect(db.activityHasTrack).toHaveBeenCalledWith('tester', [ACTIVITY_ID, TARGET_ID])
  })

  test('says has_track false for a deleted activity, whose track read answers 404', async () => {
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
    )
    vi.mocked(db.getActivityById).mockResolvedValue(
      activityRow({ deleted_at: new Date('2026-11-01T00:00:00Z'), override_target_ids: [TARGET_ID] }),
    )

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

    expect(res.body.data.has_track).toBe(false)
    expect(db.activityHasTrack).not.toHaveBeenCalled()
  })

  test('returns an empty comments array when the activity has no notes', async () => {
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
    )

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

    expect(res.status).toBe(200)
    expect(res.body.data.comments).toEqual([])
  })

  describe('referenced_rules (#1219)', () => {
    const RULES: Record<string, string> = {
      'rule-created': 'Sauna from heat',
      'rule-enriched': 'Tag the gym',
      'rule-retyped': 'Yoga is yin',
    }

    beforeEach(() => {
      vi.mocked(queries.getCommentsMap).mockResolvedValue(
        new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
      )
      vi.mocked(db.getDeductionRule).mockImplementation(
        async (_user, id) =>
          (RULES[id] ? { id, name: RULES[id] } : null) as Awaited<ReturnType<typeof db.getDeductionRule>>,
      )
    })

    test('names the rules behind rule_id, _enriched_by and _retyped_by', async () => {
      vi.mocked(db.getActivityById).mockResolvedValue(
        activityRow({
          data: { _enriched_by: 'rule-enriched', _retyped_by: 'rule-retyped', rule_id: 'rule-created' },
        }),
      )

      const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

      expect(res.status).toBe(200)
      expect(res.body.referenced_rules).toEqual(RULES)
    })

    test('names them in the merged view too', async () => {
      const activity = activityRow({ data: { _retyped_by: 'rule-retyped' } })
      vi.mocked(db.getActivityById).mockResolvedValue(activity)
      vi.mocked(db.getOverlappingActivities).mockResolvedValue([activity!])
      vi.mocked(queries.dedupeCommentsForIds).mockReturnValue([])

      const res = await supertest(buildApp()).get(`/activities/merged:${ACTIVITY_ID}`)

      expect(res.status).toBe(200)
      expect(res.body.referenced_rules).toEqual({ 'rule-retyped': 'Yoga is yin' })
    })

    test('leaves referenced_rules out when no rule is found', async () => {
      vi.mocked(db.getActivityById).mockResolvedValue(activityRow({ data: { _retyped_by: 'gone' } }))

      const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

      expect(res.body).not.toHaveProperty('referenced_rules')
    })
  })
})

describe('journal entries on the activity detail', () => {
  const OTHER_ID = '1f5c2e8a-3b4d-4e6f-9a0b-1c2d3e4f5a6b'
  const entry = { entity_type: 'day', excerpt: 'Long walk', id: '2f5c2e8a-3b4d-4e6f-9a0b-1c2d3e4f5a6b' }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(queries.computeActivityDetailMetrics).mockResolvedValue(
      {} as Awaited<ReturnType<typeof queries.computeActivityDetailMetrics>>,
    )
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
    )
    vi.mocked(queries.dedupeCommentsForIds).mockReturnValue([])
    vi.mocked(notes.listJournalEntryRefs).mockResolvedValue([entry] as Awaited<
      ReturnType<typeof notes.listJournalEntryRefs>
    >)
  })

  test('the plain detail lists the entries related to the activity', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow())

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}`)

    expect(res.body.data.journal_entries).toEqual([entry])
    expect(notes.listJournalEntryRefs).toHaveBeenCalledWith('tester', 'activity', [ACTIVITY_ID])
  })

  test('the merged detail matches the entries related to any of its source rows', async () => {
    const activity = activityRow()
    vi.mocked(db.getActivityById).mockResolvedValue(activity)
    vi.mocked(db.getOverlappingActivities).mockResolvedValue([
      activity!,
      activityRow({ id: OTHER_ID, source: 'health_connect' })!,
    ])

    const res = await supertest(buildApp()).get(`/activities/merged:${ACTIVITY_ID}`)

    expect(res.body.data.journal_entries).toEqual([entry])
    expect(notes.listJournalEntryRefs).toHaveBeenCalledWith('tester', 'activity', [ACTIVITY_ID, OTHER_ID])
  })

  test('the full detail carries them too', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow())
    vi.mocked(queries.resolveActivityWindow).mockResolvedValue({
      start_time: new Date('2026-06-08T10:00:00Z'),
    })
    vi.mocked(queries.getActivityFullDetail).mockResolvedValue({})

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/full`)

    expect(res.status).toBe(200)
    expect(res.body.data.journal_entries).toEqual([entry])
  })
})

describe('GET /activities/merged:id of a Sleep as Android session with a longer copy', () => {
  const COPY_ID = '1f5c2e8a-3b4d-4e6f-9a0b-1c2d3e4f5a6b'
  const night = (overrides: Record<string, unknown>) =>
    activityRow({
      activity_type: 'sleep',
      start_time: new Date('2026-06-08T21:00:00Z'),
      ...overrides,
    }) as NonNullable<Awaited<ReturnType<typeof db.getActivityById>>>
  const session = night({
    data: { stages: [{ stage: 5 }] },
    end_time: new Date('2026-06-09T05:00:00Z'),
    source: 'sleep_as_android',
    title: 'Sleep as Android',
  })
  const copy = night({
    data: { copied: true, stages: [{ stage: 4 }] },
    end_time: new Date('2026-06-09T05:30:00Z'),
    id: COPY_ID,
    source: 'health_connect',
    title: 'Sleep',
  })

  test('shows the times, title and stages of the session, with the copy as a source', async () => {
    vi.clearAllMocks()
    vi.mocked(queries.computeActivityDetailMetrics).mockResolvedValue(
      {} as Awaited<ReturnType<typeof queries.computeActivityDetailMetrics>>,
    )
    vi.mocked(queries.getCommentsMap).mockResolvedValue(new Map())
    vi.mocked(queries.dedupeCommentsForIds).mockReturnValue([])
    vi.mocked(db.getActivityById).mockResolvedValue(session)
    vi.mocked(db.getOverlappingActivities).mockResolvedValue([copy, session])

    const { data } = (await supertest(buildApp()).get(`/activities/merged:${ACTIVITY_ID}`)).body

    expect(data).toMatchObject({
      data: session.data,
      merged_end_time: '2026-06-09T05:00:00.000Z',
      merged_start_time: '2026-06-08T21:00:00.000Z',
      title: 'Sleep as Android',
    })
    expect(data.data).not.toHaveProperty('copied')
    expect(data.source_records).toHaveLength(2)
    expect(queries.computeActivityDetailMetrics).toHaveBeenLastCalledWith('tester', {
      data: session.data,
      end_time: session.end_time,
      start_time: session.start_time,
    })
  })
})

describe('GET /activities/merged:id with an aurboda override', () => {
  const GARMIN_ID = '1f5c2e8a-3b4d-4e6f-9a0b-1c2d3e4f5a6b'
  const OVERRIDE_ID = '7a8b9c0d-1e2f-4a3b-8c5d-6e7f8a9b0c1d'

  const row = (overrides: Record<string, unknown>) =>
    activityRow(overrides) as NonNullable<Awaited<ReturnType<typeof db.getActivityById>>>

  const garminRow = row({
    activity_type: 'yoga',
    data: { garmin_field: 1, shared: 'garmin' },
    end_time: new Date('2026-06-08T10:30:00Z'),
    id: GARMIN_ID,
    title: 'Yoga',
  })
  const overrideRow = (overrides: Record<string, unknown> = {}) =>
    row({
      activity_type: 'yoga',
      data: { shared: 'override' },
      end_time: new Date('2026-06-08T10:20:00Z'),
      id: OVERRIDE_ID,
      override_target_ids: [GARMIN_ID],
      source: 'aurboda',
      start_time: new Date('2026-06-08T10:05:00Z'),
      title: 'Hand typed',
      ...overrides,
    })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(queries.computeActivityDetailMetrics).mockResolvedValue(
      {} as Awaited<ReturnType<typeof queries.computeActivityDetailMetrics>>,
    )
    vi.mocked(queries.getCommentsMap).mockResolvedValue(
      new Map() as Awaited<ReturnType<typeof queries.getCommentsMap>>,
    )
    vi.mocked(queries.dedupeCommentsForIds).mockReturnValue([])
  })

  test('reports the override’s own title, span and data when the override is requested', async () => {
    const ov = overrideRow()
    vi.mocked(db.getActivityById).mockResolvedValue(ov)
    vi.mocked(db.getOverlappingActivities).mockResolvedValue([garminRow, ov])

    const res = await supertest(buildApp()).get(`/activities/merged:${OVERRIDE_ID}`)

    expect(res.status).toBe(200)
    expect(res.body.data.title).toBe('Hand typed')
    expect(res.body.data.merged_start_time).toBe('2026-06-08T10:05:00.000Z')
    expect(res.body.data.merged_end_time).toBe('2026-06-08T10:20:00.000Z')
    expect(res.body.data.data).toEqual({ shared: 'override' })
    expect(res.body.data.source_records.map((r: { id: string }) => r.id)).toEqual([GARMIN_ID, OVERRIDE_ID])
    expect(queries.computeActivityDetailMetrics).toHaveBeenLastCalledWith('tester', {
      data: { shared: 'override' },
      end_time: new Date('2026-06-08T10:20:00Z'),
      start_time: new Date('2026-06-08T10:05:00Z'),
    })
  })

  test('reports the override’s title when the synced row it overrides is requested', async () => {
    const ov = overrideRow()
    vi.mocked(db.getActivityById).mockResolvedValue(garminRow)
    vi.mocked(db.getOverlappingActivities).mockResolvedValue([garminRow, ov])

    const res = await supertest(buildApp()).get(`/activities/merged:${GARMIN_ID}`)

    expect(res.status).toBe(200)
    expect(res.body.data.title).toBe('Hand typed')
    expect(res.body.data.id).toBe(GARMIN_ID)
  })

  test('keeps an override’s empty title — the source title does not fill in', async () => {
    const ov = overrideRow({ title: '' })
    vi.mocked(db.getActivityById).mockResolvedValue(ov)
    vi.mocked(db.getOverlappingActivities).mockResolvedValue([garminRow, ov])

    const res = await supertest(buildApp()).get(`/activities/merged:${OVERRIDE_ID}`)

    expect(res.status).toBe(200)
    expect(res.body.data.title).toBe('')
  })

  test('still blends a group without an override', async () => {
    const healthConnect = row({
      activity_type: 'yoga',
      end_time: new Date('2026-06-08T10:35:00Z'),
      id: OVERRIDE_ID,
      source: 'health_connect',
      start_time: new Date('2026-06-08T09:55:00Z'),
      title: 'Health Connect yoga',
    })
    vi.mocked(db.getActivityById).mockResolvedValue(garminRow)
    vi.mocked(db.getOverlappingActivities).mockResolvedValue([garminRow, healthConnect])

    const res = await supertest(buildApp()).get(`/activities/merged:${GARMIN_ID}`)

    expect(res.status).toBe(200)
    expect(res.body.data.title).toBe('Health Connect yoga')
    expect(res.body.data.merged_start_time).toBe('2026-06-08T09:55:00.000Z')
    expect(res.body.data.merged_end_time).toBe('2026-06-08T10:35:00.000Z')
  })

  test('shows the sets logged in Aurboda over the watch sets of a session started later (#1777)', async () => {
    const loggedSets = [
      { exercise: 'Bench Press', reps: 8, weight: 60 },
      { exercise: 'Squat', reps: 5, weight: 100 },
    ]
    const logged = row({
      activity_type: 'strength_training',
      data: { in_progress: false, sets: loggedSets },
      end_time: new Date('2026-06-08T10:22:00Z'),
      id: OVERRIDE_ID,
      source: 'aurboda',
      start_time: new Date('2026-06-08T10:00:00Z'),
    })
    const watch = row({
      activity_type: 'strength_training',
      data: {
        average_hr: 100,
        garmin_activity_id: 1,
        sets: [{ exercise: 'Unknown exercise', reps: 24 }],
        sets_source: 'garmin',
      },
      end_time: new Date('2026-06-08T10:22:04Z'),
      id: GARMIN_ID,
      source: 'garmin',
      start_time: new Date('2026-06-08T10:00:04Z'),
    })
    vi.mocked(db.getActivityById).mockResolvedValue(logged)
    vi.mocked(db.getOverlappingActivities).mockResolvedValue([logged, watch])

    const res = await supertest(buildApp()).get(`/activities/merged:${OVERRIDE_ID}`)

    expect(res.status).toBe(200)
    expect(res.body.data.data.sets).toEqual(loggedSets)
    expect(res.body.data.data).not.toHaveProperty('sets_source')
  })
})

describe('GET /activities', () => {
  test('passes a route filter to the query', async () => {
    vi.mocked(queries.queryActivities).mockResolvedValue([])
    const routeId = '6f1c3b2a-4d5e-4f60-8a7b-9c0d1e2f3a4b'

    const res = await supertest(buildApp()).get('/activities').query({
      end: '2026-06-30T00:00:00Z',
      route_id: routeId,
      start: '2026-06-01T00:00:00Z',
      types: 'running',
    })

    expect(res.status).toBe(200)
    expect(vi.mocked(queries.queryActivities).mock.calls.at(-1)?.[7]).toBe(routeId)
  })

  test('passes a run category filter to the query', async () => {
    vi.mocked(queries.queryActivities).mockResolvedValue([])

    const res = await supertest(buildApp()).get('/activities').query({
      category: 'low_hr',
      end: '2026-06-30T00:00:00Z',
      start: '2026-06-01T00:00:00Z',
      types: 'running',
    })

    expect(res.status).toBe(200)
    expect(vi.mocked(queries.queryActivities).mock.calls.at(-1)?.[8]).toBe('low_hr')
  })
})

describe('an unknown person in an added or updated activity', () => {
  const GONE = '22222222-2222-4222-8222-222222222222'
  const refusal = {
    error: `Unknown people: ${GONE}`,
    error_code: 'unknown_people' as const,
    success: false,
    unknown_ids: [GONE],
  }

  test('is a 400 with the code and the ids', async () => {
    vi.mocked(mutations.addActivity).mockResolvedValue(refusal)
    vi.mocked(mutations.updateActivity).mockResolvedValue({ ...refusal, id: ACTIVITY_ID })

    const added = await supertest(buildApp())
      .post('/activities')
      .send({ activity_type: 'running', people: [GONE], start_time: '2026-06-08T10:00:00Z' })
    expect(added.status).toBe(400)
    expect(added.body).toEqual(refusal)

    const updated = await supertest(buildApp())
      .patch(`/activities/${ACTIVITY_ID}`)
      .send({ people: [GONE] })
    expect(updated.status).toBe(400)
    expect(updated.body).toEqual(refusal)
  })

  test('any other refusal is its text alone', async () => {
    vi.mocked(mutations.updateActivity).mockResolvedValue({ error: 'Activity not found', success: false })
    const res = await supertest(buildApp()).patch(`/activities/${ACTIVITY_ID}`).send({ title: 'x' })
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Activity not found', success: false })
  })
})

describe('activity timers', () => {
  beforeEach(() => vi.clearAllMocks())

  const added = {
    activity_type: 'meditation',
    id: ACTIVITY_ID,
    start_time: '2026-12-06T09:00:00.000Z',
    success: true,
  }

  test('GET /activities/running lists the running activities, not taken for an id', async () => {
    const running = [
      {
        activity_type: 'meditation',
        data: { in_progress: true },
        id: ACTIVITY_ID,
        start_time: added.start_time,
      },
    ]
    vi.mocked(timers.listRunningActivities).mockResolvedValue(running)

    const res = await supertest(buildApp()).get('/activities/running')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: running, success: true })
    expect(timers.listRunningActivities).toHaveBeenCalledWith('tester')
    expect(db.getActivityById).not.toHaveBeenCalled()
  })

  test('POST /activities/start starts a timer and answers the activity', async () => {
    vi.mocked(timers.startActivity).mockResolvedValue(added)

    const res = await supertest(buildApp())
      .post('/activities/start')
      .send({ activity_type: 'meditation', id: ACTIVITY_ID, title: 'Sit' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      data: { activity_type: 'meditation', id: ACTIVITY_ID, start_time: added.start_time },
      success: true,
    })
    expect(timers.startActivity).toHaveBeenCalledWith(
      'tester',
      {
        activity_type: 'meditation',
        data: undefined,
        id: ACTIVITY_ID,
        notes: undefined,
        people: undefined,
        start_time: undefined,
        title: 'Sit',
      },
      undefined,
    )
  })

  test('POST /activities/start passes a given start time', async () => {
    vi.mocked(timers.startActivity).mockResolvedValue(added)

    await supertest(buildApp())
      .post('/activities/start')
      .send({ activity_type: 'meditation', start_time: '2026-12-06T09:00:00Z' })

    expect(vi.mocked(timers.startActivity).mock.calls[0]?.[1].start_time).toEqual(
      new Date('2026-12-06T09:00:00Z'),
    )
  })

  test('POST /activities/start passes the timer through, and answers 400 for one the type lacks', async () => {
    const timerId = '0b9f3c1e-2a4d-4e5f-8a6b-7c8d9e0f1a2b'
    vi.mocked(timers.startActivity).mockResolvedValue({
      error: `Activity type "meditation" has no timer ${timerId}`,
      success: false,
    })

    const res = await supertest(buildApp())
      .post('/activities/start')
      .send({ activity_type: 'meditation', timer_id: timerId })

    expect(vi.mocked(timers.startActivity).mock.calls[0]?.[1].timer_id).toBe(timerId)
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: `Activity type "meditation" has no timer ${timerId}`, success: false })
  })

  test('POST /activities/start answers 409 activity_deleted for the id of a deleted activity', async () => {
    vi.mocked(timers.startActivity).mockResolvedValue({
      error: 'An activity with this id was deleted',
      error_code: 'activity_deleted',
      success: false,
    })

    const res = await supertest(buildApp())
      .post('/activities/start')
      .send({ activity_type: 'meditation', id: ACTIVITY_ID })

    expect(res.status).toBe(409)
    expect(res.body).toEqual({
      error: 'An activity with this id was deleted',
      error_code: 'activity_deleted',
      success: false,
    })
  })

  test('POST /activities/start answers any other refusal with 400', async () => {
    vi.mocked(timers.startActivity).mockResolvedValue({ error: 'Unknown activity type: "x"', success: false })

    const res = await supertest(buildApp()).post('/activities/start').send({ activity_type: 'x' })

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'Unknown activity type: "x"', success: false })
  })

  test('POST /activities/start rejects an id that is not a uuid', async () => {
    const res = await supertest(buildApp())
      .post('/activities/start')
      .send({ activity_type: 'meditation', id: 'nope' })

    expect(res.status).toBe(400)
    expect(timers.startActivity).not.toHaveBeenCalled()
  })

  test('POST /activities passes the client-chosen id and answers 409 for a deleted one', async () => {
    vi.mocked(mutations.addActivity).mockResolvedValue({
      error: 'An activity with this id was deleted',
      error_code: 'activity_deleted',
      success: false,
    })

    const res = await supertest(buildApp())
      .post('/activities')
      .send({ activity_type: 'meditation', id: ACTIVITY_ID, start_time: '2026-12-06T09:00:00Z' })

    expect(res.status).toBe(409)
    expect(res.body.error_code).toBe('activity_deleted')
    expect(vi.mocked(mutations.addActivity).mock.calls[0]?.[1]).toMatchObject({ id: ACTIVITY_ID })
  })

  test('POST /activities/:id/stop stops the activity and answers it', async () => {
    const activity = {
      activity_type: 'meditation',
      end_time: '2026-12-06T09:20:00.000Z',
      id: ACTIVITY_ID,
      start_time: added.start_time,
    }
    vi.mocked(timers.stopActivity).mockResolvedValue({ activity, success: true })

    const res = await supertest(buildApp())
      .post(`/activities/${ACTIVITY_ID}/stop`)
      .send({ data: { mood: 4 }, end_time: '2026-12-06T09:20:00Z' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ data: activity, success: true })
    expect(timers.stopActivity).toHaveBeenCalledWith(
      'tester',
      ACTIVITY_ID,
      { data: { mood: 4 }, end_time: new Date('2026-12-06T09:20:00Z') },
      undefined,
    )
  })

  test('POST /activities/:id/stop takes an empty body', async () => {
    vi.mocked(timers.stopActivity).mockResolvedValue({
      activity: { activity_type: 'meditation', id: ACTIVITY_ID, start_time: added.start_time },
      success: true,
    })

    const res = await supertest(buildApp()).post(`/activities/${ACTIVITY_ID}/stop`).send({})

    expect(res.status).toBe(200)
    expect(vi.mocked(timers.stopActivity).mock.calls[0]?.[2]).toEqual({
      data: undefined,
      end_time: undefined,
    })
  })

  test('POST /activities/:id/stop answers 404 and 409 as the service says', async () => {
    vi.mocked(timers.stopActivity).mockResolvedValueOnce({
      error: 'Activity not found',
      status: 404,
      success: false,
    })
    const missing = await supertest(buildApp()).post(`/activities/${ACTIVITY_ID}/stop`).send({})
    expect(missing.status).toBe(404)
    expect(missing.body).toEqual({ error: 'Activity not found', success: false })

    vi.mocked(timers.stopActivity).mockResolvedValueOnce({
      error: 'The activity is a point in time, not a running timer',
      error_code: 'not_running',
      status: 409,
      success: false,
    })
    const point = await supertest(buildApp()).post(`/activities/${ACTIVITY_ID}/stop`).send({})
    expect(point.status).toBe(409)
    expect(point.body).toEqual({
      error: 'The activity is a point in time, not a running timer',
      error_code: 'not_running',
      success: false,
    })
  })

  test('POST /activities/:id/stop answers 404 for an id that is not a uuid', async () => {
    const res = await supertest(buildApp()).post('/activities/nope/stop').send({})

    expect(res.status).toBe(404)
    expect(timers.stopActivity).not.toHaveBeenCalled()
  })
})

describe('GET /activities/:id/track', () => {
  beforeEach(() => vi.clearAllMocks())

  test("returns the track of a row a moved override wraps, with that row's id and start, for a merged id too", async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow({ override_target_ids: [TARGET_ID] }))
    vi.mocked(db.getActivityTrack).mockResolvedValue({
      activity_id: TARGET_ID,
      full_resolution: true,
      length_m: 1112,
      point_count: 2,
      points: [
        { alt: 10, lat: 59, lon: 18, t: 0 },
        { alt: 12, lat: 59.01, lon: 18, t: 60 },
      ],
      source: 'garmin',
      start_time: new Date('2026-06-08T09:55:00Z'),
    })

    const res = await supertest(buildApp()).get(`/activities/merged:${ACTIVITY_ID}/track`)

    expect(res.status).toBe(200)
    expect(db.getActivityTrack).toHaveBeenCalledWith('tester', [ACTIVITY_ID, TARGET_ID])
    expect(res.body).toEqual({
      data: {
        activity_id: TARGET_ID,
        full_resolution: true,
        length_m: 1112,
        point_count: 2,
        points: [
          { alt: 10, lat: 59, lon: 18, t: 0 },
          { alt: 12, lat: 59.01, lon: 18, t: 60 },
        ],
        source: 'garmin',
        start_time: '2026-06-08T09:55:00.000Z',
      },
      success: true,
    })
  })

  test('404s when the activity has no track', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow())
    vi.mocked(db.getActivityTrack).mockResolvedValue(null)

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/track`)

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'No track for activity', success: false })
  })

  test('404s when there is no live activity', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(null)

    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/track`)

    expect(res.status).toBe(404)
    expect(db.getActivityTrack).not.toHaveBeenCalled()
  })
})

describe('GET /activities/:id/full', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow())
    vi.mocked(queries.resolveActivityWindow).mockResolvedValue({
      data: {},
      start_time: new Date('2026-06-08T10:00:00Z'),
    } as unknown as Awaited<ReturnType<typeof queries.resolveActivityWindow>>)
    vi.mocked(queries.computeActivityDetailMetrics).mockResolvedValue(
      {} as Awaited<ReturnType<typeof queries.computeActivityDetailMetrics>>,
    )
    vi.mocked(queries.getActivityFullDetail).mockImplementation(
      async (_user, _window, options) =>
        (options.includeGps ? { gps: [{ lat: 59, lon: 18, time: '2026-06-08T10:00:00Z' }] } : {}) as Awaited<
          ReturnType<typeof queries.getActivityFullDetail>
        >,
    )
  })

  test.each([['false'], ['0']])('include_gps=%s leaves the GPS trace out (#1239)', async (flag) => {
    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/full?include_gps=${flag}`)

    expect(res.status).toBe(200)
    expect(res.body.data).not.toHaveProperty('gps')
    expect(vi.mocked(queries.getActivityFullDetail).mock.calls[0][2]).toMatchObject({ includeGps: false })
  })

  test('includes the GPS trace by default', async () => {
    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/full`)

    expect(res.status).toBe(200)
    expect(res.body.data.gps).toHaveLength(1)
  })

  test('400s on an include_gps value that is not a boolean', async () => {
    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/full?include_gps=no`)

    expect(res.status).toBe(400)
    expect(queries.getActivityFullDetail).not.toHaveBeenCalled()
  })
})

describe('POST /activities/:id/resync-detail', () => {
  const GARMIN_SOURCE_ID = '2f1c8a34-1f4e-4a2f-9d7c-6b1e5a0c3d21'

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.getOverlappingActivities).mockResolvedValue([])
  })

  test('passes the activity’s own span when it carries the Garmin id', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(
      activityRow({
        data: { garmin_activity_id: 999 },
        end_time: new Date('2026-06-08T11:00:00Z'),
      }),
    )
    const resync = vi.fn().mockResolvedValue({ points: 42, status: 'synced' })

    const res = await supertest(buildApp(resync)).post(`/activities/${ACTIVITY_ID}/resync-detail`)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ points: 42, success: true })
    expect(resync).toHaveBeenCalledWith(
      'tester',
      ACTIVITY_ID,
      999,
      { end: new Date('2026-06-08T11:00:00Z'), start: new Date('2026-06-08T10:00:00Z') },
      new Date('2026-06-08T10:00:00Z'),
    )
  })

  test('passes the Garmin source’s span, not the merged activity’s', async () => {
    // The merged wrapper spans wider than the Garmin session it contains; GPS
    // precedence must apply to the Garmin row's span, or it would supersede
    // phone points belonging to the other merged sources.
    vi.mocked(db.getActivityById).mockResolvedValue(
      activityRow({ end_time: new Date('2026-06-08T14:00:00Z'), source: 'aurboda' }),
    )
    vi.mocked(db.getOverlappingActivities).mockResolvedValue([
      activityRow({
        data: { garmin_activity_id: 777 },
        end_time: new Date('2026-06-08T11:30:00Z'),
        id: GARMIN_SOURCE_ID,
        start_time: new Date('2026-06-08T11:00:00Z'),
      }),
    ] as unknown as Awaited<ReturnType<typeof db.getOverlappingActivities>>)
    const resync = vi.fn().mockResolvedValue({ points: 7, status: 'synced' })

    const res = await supertest(buildApp(resync)).post(`/activities/${ACTIVITY_ID}/resync-detail`)

    expect(res.status).toBe(200)
    expect(resync).toHaveBeenCalledWith(
      'tester',
      GARMIN_SOURCE_ID,
      777,
      { end: new Date('2026-06-08T11:30:00Z'), start: new Date('2026-06-08T11:00:00Z') },
      new Date('2026-06-08T11:00:00Z'),
    )
  })

  test('takes a merged id to the activity it wraps', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow({ data: { garmin_activity_id: 999 } }))
    const resync = vi.fn().mockResolvedValue({ points: 3, status: 'synced' })

    const res = await supertest(buildApp(resync)).post(`/activities/merged:${ACTIVITY_ID}/resync-detail`)

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ points: 3, success: true })
    expect(db.getActivityById).toHaveBeenCalledWith('tester', ACTIVITY_ID)
  })

  test('404s a malformed id without reading the activity', async () => {
    const resync = vi.fn()

    const res = await supertest(buildApp(resync)).post('/activities/not-a-uuid/resync-detail')

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Activity not found', points: 0, success: false })
    expect(db.getActivityById).not.toHaveBeenCalled()
  })

  test('passes a null span when the activity has no end_time', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(
      activityRow({ data: { garmin_activity_id: 999 }, end_time: undefined }),
    )
    const resync = vi.fn().mockResolvedValue({ points: 0, status: 'synced' })

    await supertest(buildApp(resync)).post(`/activities/${ACTIVITY_ID}/resync-detail`)

    expect(resync).toHaveBeenCalledWith('tester', ACTIVITY_ID, 999, null, new Date('2026-06-08T10:00:00Z'))
  })

  test('400s without touching the resync when no Garmin id can be found', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow({ source: 'aurboda' }))
    const resync = vi.fn()

    const res = await supertest(buildApp(resync)).post(`/activities/${ACTIVITY_ID}/resync-detail`)

    expect(res.status).toBe(400)
    expect(resync).not.toHaveBeenCalled()
  })

  test.each([
    [
      'no_connection',
      409,
      'Re-syncing needs the Garmin Connect login or a Personal API key that Garmin accepts. Connect with Garmin only receives what Garmin sends, so it cannot fetch an activity again.',
    ],
    ['no_file', 404, 'Garmin has no activity file for this activity.'],
    ['failed', 502, 'Garmin did not return the activity. The audit log has the reason.'],
  ])('a %s result answers %i with its reason', async (status, code, error) => {
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow({ data: { garmin_activity_id: 999 } }))
    const resync = vi.fn().mockResolvedValue({ status })

    const res = await supertest(buildApp(resync)).post(`/activities/${ACTIVITY_ID}/resync-detail`)

    expect(res.status).toBe(code)
    expect(res.body).toEqual({ error, points: 0, success: false })
  })
})

describe('GET /activities/:id/neighbors', () => {
  beforeEach(() => vi.clearAllMocks())

  test('passes the id and same_field through', async () => {
    vi.mocked(queries.getActivityNeighbors).mockResolvedValue({
      activity_type: 'yoga',
      next: { id: `merged:${ACTIVITY_ID}`, start_time: '2026-06-09T07:00:00.000Z' },
    })

    const res = await supertest(buildApp()).get(
      `/activities/merged:${ACTIVITY_ID}/neighbors?same_field=session_name`,
    )

    expect(res.status).toBe(200)
    expect(res.body.data.next.id).toBe(`merged:${ACTIVITY_ID}`)
    expect(queries.getActivityNeighbors).toHaveBeenCalledWith(
      'tester',
      `merged:${ACTIVITY_ID}`,
      'session_name',
    )
  })

  test('404s for an unknown activity, 400s for an invalid field name', async () => {
    vi.mocked(queries.getActivityNeighbors).mockResolvedValue(null)
    expect((await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/neighbors`)).status).toBe(404)
    expect(
      (await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/neighbors?same_field=Bad-Name`)).status,
    ).toBe(400)
  })
})

describe('GET /activities/:id/item-history', () => {
  beforeEach(() => vi.clearAllMocks())

  test('passes the id and item path through', async () => {
    vi.mocked(queries.queryActivityItemHistory).mockResolvedValue({
      activity_id: `merged:${ACTIVITY_ID}`,
      field: 'sets.exercise',
      groups: [],
      totals: {},
      trend_half_life_days: 120,
    })

    const res = await supertest(buildApp()).get(
      `/activities/merged:${ACTIVITY_ID}/item-history?field=sets.exercise`,
    )

    expect(res.status).toBe(200)
    expect(res.body.data.field).toBe('sets.exercise')
    expect(queries.queryActivityItemHistory).toHaveBeenCalledWith(
      'tester',
      `merged:${ACTIVITY_ID}`,
      'sets.exercise',
    )
  })

  test('404s for an unknown activity, 400s for a missing or plain field', async () => {
    vi.mocked(queries.queryActivityItemHistory).mockResolvedValue(null)
    const app = buildApp()
    expect(
      (await supertest(app).get(`/activities/${ACTIVITY_ID}/item-history?field=sets.exercise`)).status,
    ).toBe(404)
    expect((await supertest(app).get(`/activities/${ACTIVITY_ID}/item-history`)).status).toBe(400)
    expect((await supertest(app).get(`/activities/${ACTIVITY_ID}/item-history?field=sets`)).status).toBe(400)
  })
})

describe('GET /activities/:id/nearby', () => {
  beforeEach(() => vi.clearAllMocks())

  test('reads hours from the query, 6 by default', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(activityRow())
    vi.mocked(db.getNearbyActivities).mockResolvedValue([])
    const app = buildApp()

    expect((await supertest(app).get(`/activities/${ACTIVITY_ID}/nearby?hours=3`)).status).toBe(200)
    expect((await supertest(app).get(`/activities/${ACTIVITY_ID}/nearby`)).status).toBe(200)

    expect(vi.mocked(db.getNearbyActivities).mock.calls.map((call) => call[5])).toEqual([3, 6])
  })

  test.each(['0', '-1', '169'])('400s on hours=%s, outside (0, 168]', async (hours) => {
    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/nearby?hours=${hours}`)

    expect(res.status).toBe(400)
    expect(vi.mocked(db.getNearbyActivities)).not.toHaveBeenCalled()
  })

  test('400s on hours that are not a number', async () => {
    const res = await supertest(buildApp()).get(`/activities/${ACTIVITY_ID}/nearby?hours=many`)

    expect(res.status).toBe(400)
    expect(res.body).toEqual({
      details: { hours: [expect.any(String)] },
      error: expect.stringMatching(/^Invalid request: hours: /),
      success: false,
    })
    expect(db.getActivityById).not.toHaveBeenCalled()
  })
})

describe('a malformed activity id', () => {
  beforeEach(() => vi.clearAllMocks())

  test.each([
    ['get', '/activities/nope'],
    ['get', '/activities/merged:nope'],
    ['patch', '/activities/nope'],
    ['delete', '/activities/nope'],
    ['delete', `/activities/merged:${ACTIVITY_ID}`],
    ['get', '/activities/nope/full'],
    ['get', '/activities/nope/track'],
    ['get', '/activities/nope/nearby'],
    ['get', '/activities/nope/neighbors'],
    ['get', '/activities/nope/item-history?field=sets.exercise'],
    ['post', '/activities/nope/restore'],
  ] as const)('%s %s answers 404 before reading the database', async (method, path) => {
    const res = await supertest(buildApp())[method](path).send({ title: 'x' })

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Not found', success: false })
    expect(db.getActivityById).not.toHaveBeenCalled()
    expect(queries.getActivityNeighbors).not.toHaveBeenCalled()
    expect(queries.queryActivityItemHistory).not.toHaveBeenCalled()
  })
})

describe('POST /activities/:id/restore', () => {
  beforeEach(() => vi.clearAllMocks())

  test('answers success, and 404 for an activity that is not deleted', async () => {
    const { restoreActivity } = await import('../services/mutations.ts')
    vi.mocked(restoreActivity).mockResolvedValueOnce({ success: true } as Awaited<
      ReturnType<typeof restoreActivity>
    >)
    vi.mocked(restoreActivity).mockResolvedValueOnce({ success: false } as Awaited<
      ReturnType<typeof restoreActivity>
    >)
    const app = buildApp()

    expect((await supertest(app).post(`/activities/${ACTIVITY_ID}/restore`)).body).toEqual({ success: true })
    const missing = await supertest(app).post(`/activities/${ACTIVITY_ID}/restore`)
    expect(missing.status).toBe(404)
    expect(missing.body).toEqual({ error: 'Activity not found or not deleted', success: false })
  })
})
