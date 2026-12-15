import type { RequestHandler } from 'express'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import type { TestRunRecord } from '../db/index.ts'
import type { TestRunDeps } from '../services/test-runs.ts'

import { createTestRunsRouter } from './test-runs-router.ts'

const ID = '11111111-1111-4111-8111-111111111111'
const MISSING = '99999999-9999-4999-8999-999999999999'
const NOW = new Date('2026-12-15T10:10:00Z')
const STARTED = '2026-12-15T10:00:00.000Z'

const auth: RequestHandler = (req, _res, next) => {
  req.user = 'tester'
  next()
}

const trial = { at_ms: 2000, kind: 'response', reaction_ms: 300, wait_ms: 1500 }

const record = (overrides: Partial<TestRunRecord> = {}): TestRunRecord => ({
  created_at: NOW,
  deleted_at: null,
  finished_at: new Date('2026-12-15T10:03:01Z'),
  id: ID,
  input: 'keyboard',
  protocol: 'reaction-v1',
  started_at: new Date(STARTED),
  summary: {
    device: { refresh_hz: 60, user_agent: 'curl/8.0' },
    false_starts: 0,
    lapses: 0,
    median_ms: 300,
    misses: 0,
    responses: 1,
  },
  trials: [trial],
  ...overrides,
})

const body = (overrides: Record<string, unknown> = {}) => ({
  device: { refresh_hz: 60, user_agent: 'curl/8.0' },
  finished_at: '2026-12-15T10:03:01Z',
  id: ID,
  input: 'keyboard',
  protocol: 'reaction-v1',
  started_at: STARTED,
  trials: [trial],
  ...overrides,
})

const spanBody = (overrides: Record<string, unknown> = {}) => ({
  device: { refresh_hz: 60, user_agent: 'curl/8.0' },
  finished_at: '2026-12-15T10:00:30Z',
  id: ID,
  input: 'touch',
  protocol: 'span-v1',
  started_at: STARTED,
  trials: [
    { at_ms: 1500, length: 2, response: [0, 1], response_ms: 900, sequence: [0, 1] },
    { at_ms: 6000, length: 2, response: [2, 3], response_ms: 900, sequence: [3, 2] },
    { at_ms: 11000, length: 3, response: [4, 5, 6], response_ms: 900, sequence: [6, 5, 4] },
    { at_ms: 17000, length: 3, response: [7, 8, 0], response_ms: 900, sequence: [0, 8, 7] },
  ],
  ...overrides,
})

const fakeDeps = (rows: TestRunRecord[] = []) => {
  const store = new Map(rows.map((row) => [row.id, row]))
  const listed: unknown[] = []
  const deps: TestRunDeps = {
    deletePoints: async (_user, points) => points.length,
    findLiveAt: async (_user, protocol, inputs, startedAt) =>
      [...store.values()].find(
        (row) =>
          row.deleted_at === null &&
          row.protocol === protocol &&
          inputs.includes(row.input) &&
          row.started_at.getTime() === startedAt.getTime(),
      )?.id ?? null,
    get: async (_user, id) => store.get(id) ?? null,
    insert: async (_user, input) => {
      const existing = input.id ? store.get(input.id) : undefined
      if (existing) return { created: false, record: existing }
      const row = record({ ...input, id: input.id ?? ID })
      store.set(row.id, row)
      return { created: true, record: row }
    },
    list: async (_user, options) => {
      listed.push(options)
      return [...store.values()]
    },
    now: () => NOW,
    setDeleted: async (_user, id, deleted) => {
      const row = store.get(id)
      if (!row || (row.deleted_at !== null) === deleted) return false
      store.set(id, { ...row, deleted_at: deleted ? NOW : null })
      return true
    },
    writePoints: async (_user, items) => ({ errors: [], inserted: items.length, success: true }),
  }
  return { deps, listed, store }
}

const app = (deps: TestRunDeps) => {
  const server = express()
  server.use(express.json())
  server.use('/test-runs', createTestRunsRouter(auth, deps))
  return supertest(server)
}

describe('GET /test-runs', () => {
  test('lists runs with the query read from the string', async () => {
    const { deps, listed } = fakeDeps([record()])
    const res = await app(deps).get('/test-runs?protocol=reaction-v1&limit=5&include_trials=true')
    expect(res.status).toBe(200)
    expect(res.body.test_runs).toHaveLength(1)
    expect(res.body.test_runs[0]).toMatchObject({ id: ID, summary: { device: { browser: 'Browser' } } })
    expect(res.body.test_runs[0].trials).toEqual([trial])
    expect(listed).toEqual([{ deleted: false, includeTrials: true, limit: 5, protocol: 'reaction-v1' }])
  })

  test('answers 400 for an invalid query', async () => {
    const { deps } = fakeDeps()
    expect((await app(deps).get('/test-runs?limit=0')).status).toBe(400)
  })
})

describe('POST /test-runs', () => {
  test('saves a run', async () => {
    const { deps } = fakeDeps()
    const res = await app(deps).post('/test-runs').send(body())
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({
      metric_errors: [],
      success: true,
      test_run: {
        id: ID,
        metrics: [
          { metric: 'reaction_time_median_ms_keyboard', value: 300 },
          { metric: 'reaction_time_lapses_keyboard', value: 0 },
          { metric: 'reaction_time_false_starts_keyboard', value: 0 },
        ],
      },
    })
  })

  test('answers 400 for a body the schema refuses', async () => {
    const { deps } = fakeDeps()
    expect(
      (
        await app(deps)
          .post('/test-runs')
          .send(body({ input: 'mouse' }))
      ).status,
    ).toBe(400)
  })

  test('answers 400 for trials the service refuses', async () => {
    const { deps } = fakeDeps()
    const res = await app(deps)
      .post('/test-runs')
      .send(body({ finished_at: '2026-12-15T10:01:00Z' }))
    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'A run must last between 170 seconds and 10 minutes', success: false })
  })

  test('saves a memory span run', async () => {
    const { deps } = fakeDeps()
    const res = await app(deps).post('/test-runs').send(spanBody())
    expect(res.status).toBe(200)
    expect(res.body.test_run).toMatchObject({
      input: 'touch',
      metrics: [{ metric: 'memory_span', value: 2 }],
      protocol: 'span-v1',
      summary: { correct_tries: 1, span: 2, tries: 4 },
    })
  })

  test('answers 400 for keyboard input to a memory span run', async () => {
    const { deps } = fakeDeps()
    expect(
      (
        await app(deps)
          .post('/test-runs')
          .send(spanBody({ input: 'keyboard' }))
      ).status,
    ).toBe(400)
  })

  test('answers 409 when a deleted run has the id', async () => {
    const { deps } = fakeDeps([record({ deleted_at: NOW })])
    expect((await app(deps).post('/test-runs').send(body())).status).toBe(409)
  })
})

describe('DELETE /test-runs/:id', () => {
  test('deletes a run', async () => {
    const { deps } = fakeDeps([record()])
    const res = await app(deps).delete(`/test-runs/${ID}`)
    expect(res.status).toBe(200)
    expect(res.body.test_run.deleted_at).toBe(NOW.toISOString())
  })

  test('answers 404 for a missing run', async () => {
    const { deps } = fakeDeps([record()])
    expect((await app(deps).delete(`/test-runs/${MISSING}`)).status).toBe(404)
  })
})

describe('POST /test-runs/:id/restore', () => {
  test('restores a deleted run', async () => {
    const { deps } = fakeDeps([record({ deleted_at: NOW })])
    const res = await app(deps).post(`/test-runs/${ID}/restore`)
    expect(res.status).toBe(200)
    expect(res.body.test_run.deleted_at).toBeNull()
  })

  test('answers 409 when another live run of the same test and input started then', async () => {
    const { deps } = fakeDeps([record({ deleted_at: NOW }), record({ id: MISSING })])
    const res = await app(deps).post(`/test-runs/${ID}/restore`)
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ error: 'Another run of this test started at the same time', success: false })
  })

  test('answers 404 for a live run', async () => {
    const { deps } = fakeDeps([record()])
    const res = await app(deps).post(`/test-runs/${ID}/restore`)
    expect(res.status).toBe(404)
    expect(res.body.error).toBe('No deleted test run with that ID')
  })
})
