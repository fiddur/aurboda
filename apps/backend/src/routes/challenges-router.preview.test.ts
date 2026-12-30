import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type * as DbModule from '../db/index.ts'
import type { ChallengeRecord } from '../db/index.ts'

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof DbModule>()),
  createChallenge: vi.fn(),
  getChallengeBySlug: vi.fn(),
  getParticipationByUrl: vi.fn(async () => null),
  listChallengeParticipations: vi.fn(async () => []),
  listEnabledChallengeUpdates: vi.fn(async () => []),
}))

const db = await import('../db/index.ts')
const { createChallengesRouter } = await import('./challenges-router.ts')

const buildApp = () => {
  const app = express()
  app.use(express.json())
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

describe('GET /challenges/preview', () => {
  test('answers with what joining the link would join', async () => {
    vi.mocked(db.getChallengeBySlug).mockResolvedValue({
      end_ts: new Date('2026-11-01T00:00:00Z'),
      is_public: true,
      name: 'October steps',
      spec: {
        activity_type_id: null,
        aggregation: 'sum',
        bucket_size: '1d',
        filter_field: null,
        filter_value: null,
        measure: null,
        pattern: 'steps',
        source_type: 'metric',
        unit: 'steps',
      },
      start_ts: new Date('2026-10-01T00:00:00Z'),
      timezone: 'UTC',
    } as ChallengeRecord)
    const res = await supertest(buildApp())
      .get('/challenges/preview')
      .query({ challenge_url: 'https://aurboda.net/u/alice/oct' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      challenge: {
        end_ts: '2026-11-01T00:00:00.000Z',
        host_handle: '@alice@aurboda.net',
        host_identity: 'https://aurboda.net/u/alice',
        name: 'October steps',
        share_url: 'https://aurboda.net/u/alice/oct',
        spec: {
          aggregation: 'sum',
          bucket_size: '1d',
          pattern: 'steps',
          source_type: 'metric',
          unit: 'steps',
        },
        start_ts: '2026-10-01T00:00:00.000Z',
        timezone: 'UTC',
        visibility: 'public',
      },
      success: true,
    })
    expect(db.getChallengeBySlug).toHaveBeenCalledWith('alice', 'oct')
  })

  test('404 for a challenge this instance does not have', async () => {
    vi.mocked(db.getChallengeBySlug).mockResolvedValue(null)
    const res = await supertest(buildApp())
      .get('/challenges/preview')
      .query({ challenge_url: 'https://aurboda.net/u/alice/gone' })
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'Challenge not found', success: false })
  })

  test('400 for a link that is not a challenge, or none', async () => {
    const notChallenge = await supertest(buildApp())
      .get('/challenges/preview')
      .query({ challenge_url: 'https://aurboda.net/settings' })
    expect(notChallenge.status).toBe(400)
    expect(notChallenge.body.error).toBe('Not a valid challenge URL')
    expect((await supertest(buildApp()).get('/challenges/preview')).status).toBe(400)
  })
})

describe('GET /challenges/own-tests', () => {
  const ownTests = (challenge_url: string) =>
    supertest(buildApp()).get('/challenges/own-tests').query({ challenge_url })

  test('is not an id, and answers only for a challenge the caller hosts or has joined', async () => {
    const res = await ownTests('https://aurboda.net/u/alice/oct')
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('You neither host nor have joined that challenge')
  })

  test('refuses a challenge without a scorecard', async () => {
    const challenge = { spec: { pattern: 'steps', scorecard: null }, timezone: 'UTC' }
    vi.mocked(db.getChallengeBySlug).mockResolvedValue(challenge as ChallengeRecord)
    expect((await ownTests('https://aurboda.net/u/tester/oct')).status).toBe(400)
  })
})

describe('an assessment challenge', () => {
  test('is refused with a test other servers do not have, naming it', async () => {
    const row = (id: string, source: object) => ({ id, name: `Test ${id}`, reference: { value: 1 }, source })
    const rows = [
      row('a', { metric: 'vo2_max', type: 'metric' }),
      row('b', { metric: 'my_own_metric', type: 'metric' }),
      row('c', { exercise_name: 'My lift', measure: 'max_reps', type: 'record' }),
    ]
    const body = {
      end_ts: '2026-11-01T00:00:00Z',
      name: 'Card',
      spec: {
        aggregation: 'change',
        pattern: 'scorecard',
        scorecard: { areas: [{ id: 'a', name: 'A', rows }], name: 'Card' },
        source_type: 'scorecard',
        unit: 'points',
      },
      start_ts: '2026-10-01T00:00:00Z',
      timezone: 'UTC',
    }
    for (const send of [
      supertest(buildApp()).post('/challenges').send(body),
      supertest(buildApp()).put('/challenges/x').send({ spec: body.spec }),
    ]) {
      const res = await send
      expect(res.status).toBe(400)
      expect(res.body.error).toContain('Test b, Test c')
    }
    expect(db.createChallenge).not.toHaveBeenCalled()
  })
})
