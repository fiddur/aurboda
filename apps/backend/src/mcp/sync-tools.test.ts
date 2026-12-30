import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

vi.mock('../services/sync-states.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof SyncStates>()),
  getVisibleSyncStates: vi.fn(async () => []),
}))

vi.mock('../db/index.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof Db>()),
  ackOutboundSync: vi.fn(),
  getOutboundSyncHistory: vi.fn(),
  getPendingOutboundSync: vi.fn(),
  getWahooHistory: vi.fn(async () => ({ complete: false, next_page: 4 })),
  requeueOutboundSync: vi.fn(),
}))

vi.mock('../services/garmin-resync-detail.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof GarminResync>()),
  resyncGarminActivityDetail: vi.fn(),
}))

vi.mock('../integrations/garmin/sync.ts', () => ({
  garminDetailResync: vi.fn(() => 'resync-fn'),
  hasGarminConnection: vi.fn(),
  syncAllGarminData: vi.fn(),
}))

import type * as Db from '../db/index.ts'
import type * as GarminResync from '../services/garmin-resync-detail.ts'
import type * as SyncStates from '../services/sync-states.ts'

import {
  ackOutboundSync,
  getOutboundSyncHistory,
  getPendingOutboundSync,
  requeueOutboundSync,
} from '../db/index.ts'
import { garminDetailResync } from '../integrations/garmin/sync.ts'
import { resyncGarminActivityDetail } from '../services/garmin-resync-detail.ts'
import { registerSyncTools, type SyncToolDeps } from './sync-tools.ts'

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const buildFakeServer = (): { server: McpServer; tools: Map<string, ToolHandler> } => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  return { server, tools }
}

describe('MCP run_source_task tool', () => {
  const run = async (deps: SyncToolDeps, params: Record<string, unknown>) => {
    const { server, tools } = buildFakeServer()
    registerSyncTools(server, 'alice', deps)
    const { content } = await tools.get('run_source_task')!(params)
    return content[0]!.text
  }
  const withings = (connected: boolean) => ({
    isConnected: vi.fn(async () => connected),
    subscribePush: vi.fn(async () => ({ status: 'active' })),
  })

  test('queues the pushes since the given time and answers the count', async () => {
    const reprocessGarminPushes = vi.fn(async () => 12)
    const params = { since: '2026-11-10T00:00:00Z', task: 'reprocess_garmin_pushes' }
    expect(JSON.parse(await run({ reprocessGarminPushes }, params))).toEqual({ queued: 12, success: true })
    expect(reprocessGarminPushes).toHaveBeenCalledWith('alice', new Date('2026-11-10T00:00:00Z'))
  })

  test('leaves the default start to the service', async () => {
    const reprocessGarminPushes = vi.fn(async () => 0)
    await run({ reprocessGarminPushes }, { task: 'reprocess_garmin_pushes' })
    expect(reprocessGarminPushes).toHaveBeenCalledWith('alice', undefined)
  })

  test('subscribes to the Withings push again and answers its status', async () => {
    const client = withings(true)
    const reprocessGarminPushes = vi.fn(async () => 0)
    const deps = { reprocessGarminPushes, withings: client as never }
    expect(JSON.parse(await run(deps, { task: 'subscribe_withings_push' }))).toEqual({
      push: { status: 'active' },
      success: true,
    })
    expect(client.subscribePush).toHaveBeenCalledWith('alice')
    expect(reprocessGarminPushes).not.toHaveBeenCalled()
  })

  test('says so when the source is not there or not connected', async () => {
    expect(await run({}, { task: 'reprocess_garmin_pushes' })).toBe(
      'Garmin push processing is not available.',
    )
    expect(await run({}, { task: 'subscribe_withings_push' })).toBe(
      'Withings integration is not available on this server.',
    )
    const client = withings(false)
    expect(await run({ withings: client as never }, { task: 'subscribe_withings_push' })).toContain(
      'Withings is not connected',
    )
    expect(client.subscribePush).not.toHaveBeenCalled()
  })

  test('refuses since for the Withings push', async () => {
    const client = withings(true)
    const params = { since: '2026-11-10T00:00:00Z', task: 'subscribe_withings_push' }
    expect(await run({ withings: client as never }, params)).toBe(
      'task "subscribe_withings_push" does not take since.',
    )
    expect(client.subscribePush).not.toHaveBeenCalled()
  })
})

describe('MCP resync_garmin_activity_detail tool', () => {
  beforeEach(() => vi.clearAllMocks())

  const register = (garmin?: object) => {
    const { server, tools } = buildFakeServer()
    registerSyncTools(server, 'alice', { garmin: garmin as never })
    return tools.get('resync_garmin_activity_detail')!
  }

  test('re-syncs through the shared service and answers the points', async () => {
    vi.mocked(resyncGarminActivityDetail).mockResolvedValue({ points: 42, status: 'synced' })
    const garmin = {}

    const result = await register(garmin)({ id: 'merged:a1' })

    expect(garminDetailResync).toHaveBeenCalledWith(garmin, expect.any(Object))
    expect(resyncGarminActivityDetail).toHaveBeenCalledWith('alice', 'a1', 'resync-fn')
    expect(JSON.parse(result.content[0]!.text)).toEqual({ points: 42, success: true })
  })

  test('answers why it could not, as the REST route does', async () => {
    vi.mocked(resyncGarminActivityDetail).mockResolvedValue({ status: 'no_file' })

    const result = (await register({})({ id: 'a1' })) as {
      content: Array<{ text: string }>
      isError?: boolean
    }

    expect(result.isError).toBe(true)
    expect(result.content[0]!.text).toBe('Garmin has no activity file for this activity.')
  })

  test('passes no re-sync without a Garmin client', async () => {
    vi.mocked(resyncGarminActivityDetail).mockResolvedValue({ status: 'not_configured' })

    await register()({ id: 'a1' })

    expect(resyncGarminActivityDetail).toHaveBeenCalledWith('alice', 'a1', undefined)
  })
})

describe('MCP get_sync_status tool', () => {
  const statusOf = async (provider: string) => {
    const { server, tools } = buildFakeServer()
    registerSyncTools(server, 'alice')
    const response = await tools.get('get_sync_status')!({ provider })
    return JSON.parse(response.content[0].text)
  }

  test('tells how far the Wahoo history has been listed', async () => {
    expect(await statusOf('wahoo')).toEqual({
      states: { wahoo: [] },
      success: true,
      wahoo_history: { history_complete: false, history_next_page: 4 },
    })
  })

  test('leaves the Wahoo history out for another provider', async () => {
    expect(await statusOf('oura')).toEqual({ states: { oura: [] }, success: true })
  })
})

describe('MCP get_outbound_sync tool', () => {
  beforeEach(() => vi.clearAllMocks())

  const entry = {
    created_at: new Date('2026-11-10T10:00:00Z'),
    entity_id: 'a1',
    entity_type: 'activity',
    fail_count: 0,
    hc_record_type: 'ExerciseSessionRecord',
    id: 'q1',
    operation: 'insert' as const,
    payload: {},
    status: 'pending' as const,
  }

  const outbound = async (params: Record<string, unknown>) => {
    const { server, tools } = buildFakeServer()
    registerSyncTools(server, 'alice')
    const response = await tools.get('get_outbound_sync')!({ tz: 'UTC', ...params })
    return JSON.parse(response.content[0]!.text)
  }

  test.each([{}, { view: 'pending' }])('answers what is pending, with the total, for %j', async (params) => {
    vi.mocked(getPendingOutboundSync).mockResolvedValue({ entries: [entry], total_pending: 7 })
    expect(await outbound({ ...params, limit: 1 })).toMatchObject({
      count: 1,
      data: [{ id: 'q1' }],
      success: true,
      total_pending: 7,
    })
    expect(getPendingOutboundSync).toHaveBeenCalledWith('alice', 1)
    expect(getOutboundSyncHistory).not.toHaveBeenCalled()
  })

  test('answers the history, each view with a default limit of its own', async () => {
    const failed = { ...entry, fail_count: 2, fail_reason: 'denied', status: 'failed' as const }
    vi.mocked(getOutboundSyncHistory).mockResolvedValue([failed])
    const answer = await outbound({ view: 'history' })
    expect(answer).toMatchObject({
      count: 1,
      data: [{ fail_reason: 'denied', status: 'failed' }],
      success: true,
    })
    expect(answer).not.toHaveProperty('total_pending')
    expect(getOutboundSyncHistory).toHaveBeenCalledWith('alice', undefined)
    expect(getPendingOutboundSync).not.toHaveBeenCalled()
  })
})

describe('MCP update_outbound_sync tool', () => {
  beforeEach(() => vi.clearAllMocks())

  const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'
  const OTHER = '2b4e28ba-2fa1-41d2-883f-0016d3cca427'

  const update = async (params: Record<string, unknown>) => {
    const { server, tools } = buildFakeServer()
    registerSyncTools(server, 'alice')
    return (await tools.get('update_outbound_sync')!(params)).content[0]!.text
  }

  test('ack acknowledges the entries and counts those that were there', async () => {
    vi.mocked(ackOutboundSync).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const entries = [{ hc_record_id: 'hc', id: ID }, { id: OTHER }]
    expect(JSON.parse(await update({ action: 'ack', entries }))).toEqual({ acknowledged: 1, success: true })
    expect(vi.mocked(ackOutboundSync).mock.calls).toEqual([
      ['alice', ID, 'hc'],
      ['alice', OTHER, undefined],
    ])
    expect(requeueOutboundSync).not.toHaveBeenCalled()
  })

  test('requeue queues the entry again', async () => {
    vi.mocked(requeueOutboundSync).mockResolvedValue(true)
    expect(JSON.parse(await update({ action: 'requeue', id: ID }))).toEqual({ requeued: true, success: true })
    expect(requeueOutboundSync).toHaveBeenCalledWith('alice', ID)
    expect(ackOutboundSync).not.toHaveBeenCalled()
  })

  test.each([
    [{ action: 'ack' }, 'action "ack" needs entries.'],
    [{ action: 'requeue' }, 'action "requeue" needs id.'],
    [{ action: 'ack', entries: [{ id: ID }], id: ID }, 'action "ack" does not take id.'],
    [{ action: 'requeue', entries: [{ id: ID }], id: ID }, 'action "requeue" does not take entries.'],
  ])('refuses %j, and changes nothing', async (params, error) => {
    expect(await update(params)).toBe(error)
    expect(ackOutboundSync).not.toHaveBeenCalled()
    expect(requeueOutboundSync).not.toHaveBeenCalled()
  })
})
