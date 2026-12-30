import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as DbModule from '../db/index.ts'
import type { ChallengeMemberRecord, ChallengeRecord } from '../db/index.ts'

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  getChallengeById: vi.fn(),
  listChallengeMembers: vi.fn(),
}))

vi.mock('../services/challenge-standings.ts', () => ({ getChallengeStandings: vi.fn(async () => []) }))

const db = await import('../db/index.ts')
const { getChallengeStandings } = await import('../services/challenge-standings.ts')
const { createChallengesRouter } = await import('./challenges-router.ts')

const record: ChallengeRecord = {
  announce_winner: false,
  banner_updated_at: null,
  created_at: new Date('2026-09-01T00:00:00Z'),
  end_ts: new Date('2026-11-01T00:00:00Z'),
  id: 'c1',
  is_public: true,
  join_token: 'jt',
  name: 'October steps',
  result_published_at: null,
  slug: 'oct',
  spec: {
    activity_type_id: null,
    aggregation: 'sum',
    bucket_size: 'auto',
    filter_field: null,
    filter_value: null,
    measure: null,
    pattern: 'steps',
    scorecard: null,
    source_type: 'metric',
    unit: 'steps',
  },
  start_ts: new Date('2026-10-01T00:00:00Z'),
  timezone: 'UTC',
  updated_at: new Date('2026-09-01T00:00:00Z'),
}

const member: ChallengeMemberRecord = {
  actor: null,
  actor_verified_at: null,
  cache_stamp: null,
  cached_baseline: null,
  cached_breakdown: null,
  cached_buckets: null,
  cached_current: null,
  cached_total: null,
  challenge_id: 'c1',
  data_endpoint_url: null,
  data_last_updated: null,
  display_name: 'tester',
  id: '7f1c2d3e-4b5a-4c6d-8e9f-0a1b2c3d4e5f',
  identity_base_url: 'https://aurboda.net/u/tester',
  joined_at: new Date('2026-09-01T00:00:00Z'),
  kind: 'local',
  last_error: null,
  last_fetched_at: null,
  local_user: 'tester',
  status: 'active',
}

const buildApp = () => {
  const app = express()
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use(
    '/challenges',
    createChallengesRouter(auth, 'https://aurboda.net', 'https://aurboda.net/api', async () => ({
      challenges: [],
      peers_unreachable: 0,
    })) as unknown as express.RequestHandler,
  )
  return app
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('GET /challenges/:id/members', () => {
  test('lists the members of a hosted challenge', async () => {
    vi.mocked(db.getChallengeById).mockResolvedValue(record)
    vi.mocked(db.listChallengeMembers).mockResolvedValue([member])

    const res = await supertest(buildApp()).get('/challenges/c1/members')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      members: [
        {
          display_name: 'tester',
          id: member.id,
          identity_base_url: 'https://aurboda.net/u/tester',
          status: 'active',
        },
      ],
      success: true,
    })
  })

  test('is a 404 for a challenge the user does not host', async () => {
    vi.mocked(db.getChallengeById).mockResolvedValue(null)

    const res = await supertest(buildApp()).get('/challenges/c1/members')

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Challenge not found', success: false })
    expect(db.listChallengeMembers).not.toHaveBeenCalled()
  })
})

describe('GET /challenges/:id/standings', () => {
  test('answers the standings with the bucket size the series were aggregated with', async () => {
    vi.mocked(db.getChallengeById).mockResolvedValue(record)

    const res = await supertest(buildApp()).get('/challenges/c1/standings')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ effective_bucket_size: '1d', members: [], success: true })
    expect(getChallengeStandings).toHaveBeenCalledWith('tester', record, { refresh: undefined })
  })

  test.each([
    ['1', true],
    ['true', true],
    ['0', false],
    ['false', false],
  ])('refresh=%s refreshes: %s', async (refresh, expected) => {
    vi.mocked(db.getChallengeById).mockResolvedValue(record)

    const res = await supertest(buildApp()).get('/challenges/c1/standings').query({ refresh })

    expect(res.status).toBe(200)
    expect(getChallengeStandings).toHaveBeenCalledWith('tester', record, { refresh: expected })
  })

  test('is a 400 for a refresh that is not a boolean', async () => {
    const res = await supertest(buildApp()).get('/challenges/c1/standings').query({ refresh: 'yes' })

    expect(res.status).toBe(400)
    expect(res.body.success).toBe(false)
    expect(db.getChallengeById).not.toHaveBeenCalled()
  })

  test('is a 404 for a challenge the user does not host', async () => {
    vi.mocked(db.getChallengeById).mockResolvedValue(null)

    const res = await supertest(buildApp()).get('/challenges/c1/standings')

    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Challenge not found', success: false })
  })
})
