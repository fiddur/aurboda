import type { ChallengeSpec } from '@aurboda/api-spec'
import type { RequestHandler } from 'express'
import type { AddressInfo } from 'node:net'

import express from 'express'
import supertest from 'supertest'
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { query } from '../db/connection.ts'
import { _setDbForUser, insertActivity, insertTimeSeries, listEnabledChallengeUpdates } from '../db/index.ts'
import { createRolePool, type UserDb } from '../db/pool.ts'
import { createThreadDeps } from '../services/challenge-thread-remote.ts'
import { createChallengeUpdatesDeps, postChallengeUpdates } from '../services/challenge-updates.ts'
import {
  cleanTestDb,
  createTestDatabase,
  getTestUser,
  startTestDb,
  stopTestDb,
  type TestDatabase,
} from '../test/db-test-helper.ts'
import { createChallengesRouter } from './challenges-router.ts'

const CONTAINER_TIMEOUT = 120_000
const WEB_HOST = 'https://qs.example'
const MEMBER = 'updatesmember'
const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE

const auth: RequestHandler = (req, _res, next) => {
  req.user = req.header('x-test-user') ?? getTestUser()
  next()
}

const startApp = () => {
  const app = express()
  app.use(express.json())
  app.use(
    '/challenges',
    createChallengesRouter(auth, WEB_HOST, `${WEB_HOST}/api`, async () => ({
      challenges: [],
      peers_unreachable: 0,
    })),
  )
  const server = app.listen(0)
  const close = () =>
    new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })
  return { close, request: supertest(`http://127.0.0.1:${(server.address() as AddressInfo).port}`) }
}

const vo2Max: ChallengeSpec = {
  aggregation: 'pct_change',
  bucket_size: 'auto',
  pattern: 'vo2_max',
  source_type: 'metric',
  unit: '%',
}
const pushUps: ChallengeSpec = {
  aggregation: 'pct_change',
  bucket_size: 'auto',
  filter_field: 'sets.exercise',
  filter_value: 'Push-up',
  measure: 'max_reps',
  pattern: 'strength_training',
  source_type: 'activity_type',
  unit: '%',
}
const strength: ChallengeSpec = { ...vo2Max, pattern: 'strength_score' }
const card: ChallengeSpec = {
  aggregation: 'change',
  bucket_size: 'auto',
  pattern: 'scorecard',
  scorecard: {
    areas: [
      {
        id: 'all',
        name: 'All',
        rows: [
          {
            better: 'higher',
            id: 'vo2',
            name: 'VO2 max',
            reference: { value: 50 },
            source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
            window_months: 12,
          },
          {
            better: 'higher',
            id: 'push',
            name: 'Push-ups',
            reference: { value: 40 },
            source: { exercise_key: 'push_up', measure: 'max_reps', type: 'record' },
            window_months: 12,
          },
        ],
      },
    ],
    name: 'Card',
  },
  source_type: 'scorecard',
  unit: 'points',
}

const body = (spec: ChallengeSpec, extra: Record<string, unknown> = {}) => ({
  end_ts: new Date(Date.now() + 20 * DAY).toISOString(),
  name: 'Get better',
  spec,
  start_ts: new Date(Date.now() - 10 * DAY).toISOString(),
  timezone: 'UTC',
  ...extra,
})

const measure = (user: string, value: number, time: Date, metric = 'vo2_max') =>
  insertTimeSeries(user, [{ metric: metric as 'vo2_max', source: 'manual', time, value }])

const trainPushUps = (user: string, reps: number, start: Date) =>
  insertActivity(user, {
    activity_type: 'strength_training',
    data: { sets: [{ exercise: 'Push-up', reps, set_type: 'NORMAL' }] },
    end_time: new Date(start.getTime() + 10 * MINUTE),
    source: 'manual',
    start_time: start,
    title: 'Push-ups',
  })

describe('challenge updates over REST and in the thread (integration)', () => {
  let app: ReturnType<typeof startApp>
  let memberDb: TestDatabase
  let memberPool: UserDb

  beforeAll(async () => {
    await startTestDb()
    memberDb = await createTestDatabase()
    memberPool = createRolePool({ connectionString: memberDb.uri, max: 2 })
    _setDbForUser(MEMBER, memberPool)
    app = startApp()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await app.close()
    await memberPool.end()
    await memberDb.drop()
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
    await memberPool.query(
      'TRUNCATE challenge_participations, challenge_updates, feed_posts, notifications, time_series, activities CASCADE',
    )
  })

  const as = (user: string) => ({
    delete: (path: string) => app.request.delete(path).set('x-test-user', user),
    get: (path: string) => app.request.get(path).set('x-test-user', user),
    patch: (path: string, sent: object) => app.request.patch(path).set('x-test-user', user).send(sent),
    post: (path: string, sent: object) => app.request.post(path).set('x-test-user', user).send(sent),
    put: (path: string, sent: object) => app.request.put(path).set('x-test-user', user).send(sent),
  })
  const enabled = async (user: string) =>
    (await listEnabledChallengeUpdates(user)).map(({ challenge_url }) => challenge_url)
  const host = async (sent: object) => {
    const res = await as(getTestUser()).post('/challenges', sent)
    expect(res.body).toMatchObject({ success: true })
    return res.body.challenge
  }
  const join = async (challenge_url: string, extra: object = {}) =>
    (await as(MEMBER).post('/challenges/join', { challenge_url, ...extra })).body.participation

  test('the host chooses at creation and can change it, until the challenge is gone', async () => {
    const me = as(getTestUser())
    const silent = await host(body(vo2Max))
    expect(silent.announce_updates).toBe(false)
    const created = await host(body(vo2Max, { announce_updates: true }))
    expect(created.announce_updates).toBe(true)
    expect(await enabled(getTestUser())).toEqual([created.share_url])
    const list = (await me.get('/challenges')).body.challenges as { announce_updates: boolean; id: string }[]
    expect(list.filter((c) => c.announce_updates).map(({ id }) => id)).toEqual([created.id])

    const path = `/challenges/${created.id}`
    expect((await me.put(path, { name: 'Other name' })).body.challenge.announce_updates).toBe(true)
    expect((await me.put(path, { announce_updates: false })).body.challenge.announce_updates).toBe(false)
    expect((await me.put(path, { announce_updates: true })).body.challenge.announce_updates).toBe(true)
    expect((await me.delete(path)).status).toBe(200)
    expect(await enabled(getTestUser())).toEqual([])
  })

  test('a member chooses when joining and can change it, until they leave', async () => {
    const { share_url } = await host(body(vo2Max))
    const joined = await join(share_url, { announce_updates: true })
    expect(joined.announce_updates).toBe(true)
    expect(await enabled(MEMBER)).toEqual([share_url])
    expect(await enabled(getTestUser())).toEqual([])

    const path = `/challenges/participations/${joined.id}`
    const off = await as(MEMBER).patch(path, { announce_updates: false })
    expect(off.body.participation).toMatchObject({ announce_updates: false, id: joined.id })
    expect((await as(MEMBER).patch(path, {})).status).toBe(400)
    const none = '/challenges/participations/00000000-0000-4000-8000-000000000000'
    expect((await as(MEMBER).patch(none, { announce_updates: true })).status).toBe(404)
    await as(MEMBER).patch(path, { announce_updates: true })
    const [listed] = (await as(MEMBER).get('/challenges/participations/mine')).body.participations
    expect(listed.announce_updates).toBe(true)

    expect((await as(MEMBER).delete(path)).status).toBe(200)
    expect(await enabled(MEMBER)).toEqual([])
  })

  test('a challenge scored by a total has no updates to switch on', async () => {
    const steps: ChallengeSpec = { ...vo2Max, aggregation: 'sum', pattern: 'steps', unit: 'steps' }
    const { announce_updates, share_url } = await host(body(steps, { announce_updates: true }))
    expect(announce_updates).toBe(false)
    expect((await join(share_url, { announce_updates: true })).announce_updates).toBe(false)
    expect([...(await enabled(MEMBER)), ...(await enabled(getTestUser()))]).toEqual([])
  })

  describe('posting', () => {
    let clock = new Date()

    const run = async (user: string, passed = 0) => {
      clock = new Date(clock.getTime() + passed)
      const thread = createThreadDeps({ webHost: WEB_HOST })
      const deps = createChallengeUpdatesDeps(thread)
      await postChallengeUpdates({ ...deps, now: () => clock }, user)
    }
    const threadOf = async (user: string, challenge_url: string) => {
      const res = await as(user).get('/challenges/thread').query({ challenge_url })
      return (res.body.entries as { audience: string; content: string }[]).map(({ audience, content }) => ({
        audience,
        content,
      }))
    }
    const recently = (minutes = 0) => new Date(Date.now() + minutes * MINUTE)
    const old = () => new Date(Date.now() - 30 * DAY)

    beforeEach(() => {
      clock = new Date(Date.now() + MINUTE)
    })

    test('a session in an assessment is one post for the participants, and tells the host', async () => {
      const { share_url } = await host(body(card))
      await measure(MEMBER, 40, old())
      await trainPushUps(MEMBER, 20, old())
      await join(share_url, { announce_updates: true })
      await run(MEMBER)

      await measure(MEMBER, 45, recently(1))
      await trainPushUps(MEMBER, 24, recently(1))
      await run(MEMBER, MINUTE)
      expect(await threadOf(MEMBER, share_url)).toEqual([])
      await run(MEMBER, 21 * MINUTE)
      await run(MEMBER, 5 * MINUTE)

      const posts = await threadOf(getTestUser(), share_url)
      expect(posts).toEqual([{ audience: 'participants', content: expect.any(String) }])
      expect(posts[0].content).toContain(
        'Improved VO2 max from 80 to 90 points (+10) and Push-ups from 50 to 60 points (+10). +10 points in total since the start.',
      )
      await vi.waitFor(async () => {
        const raised = await query<{ type: string }>(getTestUser(), 'SELECT type FROM notifications')
        expect(raised.rows.map(({ type }) => type)).toContain('challenge_comment')
      })
    })

    test('an exercise record of the host is posted in their own challenge', async () => {
      const me = getTestUser()
      await trainPushUps(me, 12, old())
      const { share_url } = await host(body(pushUps, { announce_updates: true }))
      await run(me)
      await trainPushUps(me, 18, recently(1))
      await run(me, MINUTE)
      await run(me, 21 * MINUTE)
      expect((await threadOf(me, share_url))[0].content).toContain(
        'Improved Push-up from 12 to 18 reps (+50% since the start).',
      )
    })

    test('the overall strength score names the muscle groups', async () => {
      const me = getTestUser()
      const [before, after] = [old(), recently(1)]
      await measure(me, 60, before, 'strength_score_chest')
      await measure(me, 50, before, 'strength_score_back')
      const { share_url } = await host(body(strength, { announce_updates: true }))
      await run(me)
      await measure(me, 62.5, after, 'strength_score_chest')
      await measure(me, 50.4, after, 'strength_score_back')
      await run(me, MINUTE)
      await run(me, 21 * MINUTE)
      const [{ content }] = await threadOf(me, share_url)
      expect(content).toContain('Improved Chest from 60 to 62.5 points (+2.5). ')
      expect(content).toContain('% in total since the start.')
    })

    test('nothing is posted for a member who did not ask for it, or who left', async () => {
      const { share_url } = await host(body(vo2Max))
      await measure(MEMBER, 40, old())
      const { id } = await join(share_url)
      await measure(MEMBER, 45, recently(1))
      await run(MEMBER)
      await run(MEMBER, 21 * MINUTE)
      expect(await threadOf(getTestUser(), share_url)).toEqual([])

      await as(MEMBER).patch(`/challenges/participations/${id}`, { announce_updates: true })
      await run(MEMBER)
      await measure(MEMBER, 50, recently(30))
      await run(MEMBER, 10 * MINUTE)
      await as(MEMBER).delete(`/challenges/participations/${id}`)
      await run(MEMBER, 21 * MINUTE)
      expect(await threadOf(getTestUser(), share_url)).toEqual([])
    })
  })
})
