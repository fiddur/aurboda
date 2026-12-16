import { describe, expect, test } from 'vitest'

import type { TestRunRecord } from '../db/index.ts'
import type { TestRunDeps } from '../services/test-runs.ts'
import type { McpServer } from './helpers.ts'

import { registerTestRunTools } from './test-run-tools.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>

const ID = '11111111-1111-4111-8111-111111111111'
const NOW = new Date('2026-12-15T10:10:00Z')

const record = (overrides: Partial<TestRunRecord> = {}): TestRunRecord => ({
  created_at: NOW,
  deleted_at: null,
  finished_at: new Date('2026-12-15T10:03:01Z'),
  id: ID,
  input: 'touch',
  protocol: 'reaction-v1',
  started_at: new Date('2026-12-15T10:00:00Z'),
  summary: {
    device: { refresh_hz: 60, user_agent: 'curl/8.0' },
    false_starts: 1,
    lapses: 2,
    median_ms: 310,
    misses: 0,
    responses: 50,
  },
  trials: null,
  ...overrides,
})

const setup = (rows: TestRunRecord[] = [record()]) => {
  const store = new Map(rows.map((row) => [row.id, row]))
  const listed: unknown[] = []
  const deps: TestRunDeps = {
    deletePoints: async (_user, points) => points.length,
    get: async (_user, id) => store.get(id) ?? null,
    findLiveAt: async (_user, protocol, inputs, startedAt) =>
      [...store.values()].find(
        (row) =>
          row.deleted_at === null &&
          row.protocol === protocol &&
          inputs.includes(row.input) &&
          row.started_at.getTime() === startedAt.getTime(),
      )?.id ?? null,
    insert: async () => {
      throw new Error('not used')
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
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerTestRunTools(server, 'alice', deps)
  const call = async (name: string, params: Record<string, unknown> = {}) => tools.get(name)!(params)
  return { call, listed, tools }
}

describe('test run MCP tools', () => {
  test('registers the three tools', () => {
    expect([...setup().tools.keys()].sort()).toEqual([
      'delete_test_run',
      'query_test_runs',
      'restore_test_run',
    ])
  })

  test('query_test_runs passes its filters and lists the metrics', async () => {
    const { call, listed } = setup()
    const result = await call('query_test_runs', { deleted: false, from: '2026-12-01T00:00:00Z' })
    const answer = JSON.parse(result.content[0]!.text)
    expect(answer.test_runs[0].metrics).toEqual([
      { metric: 'reaction_time_median_ms_touch', value: 310 },
      { metric: 'reaction_time_lapses_touch', value: 2 },
      { metric: 'reaction_time_false_starts_touch', value: 1 },
    ])
    expect(listed).toEqual([
      { deleted: false, from: new Date('2026-12-01T00:00:00Z'), includeTrials: false, limit: 50 },
    ])
  })

  test('delete and restore a run', async () => {
    const { call } = setup()
    expect(JSON.parse((await call('delete_test_run', { id: ID })).content[0]!.text).test_run.deleted_at).toBe(
      NOW.toISOString(),
    )
    expect(
      JSON.parse((await call('restore_test_run', { id: ID })).content[0]!.text).test_run.deleted_at,
    ).toBeNull()
  })

  test('restore answers an error when another live run started at the same time', async () => {
    const { call } = setup([
      record({ deleted_at: NOW }),
      record({ id: '22222222-2222-4222-8222-222222222222' }),
    ])
    const result = await call('restore_test_run', { id: ID })
    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toContain('Another run of this test started at the same time')
  })

  test('delete and restore answer an error for a missing id', async () => {
    const { call } = setup([])
    expect((await call('delete_test_run', { id: ID })).isError).toBe(true)
    expect((await call('restore_test_run', { id: ID })).isError).toBe(true)
  })
})
